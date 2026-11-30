import test from "node:test";
import assert from "node:assert/strict";
import { JobQueue } from "../electron/mcp/jobs.js";

test("queued cancellation is immediately terminal and wakes polls before unrelated work finishes", async () => {
  const q = new JobQueue();
  let release;
  let ran = false;
  const running = q.submit({ kind: "render", projectId: "A" }, () => new Promise(resolve => { release = resolve; }));
  await Promise.resolve();
  const queued = q.submit({ kind: "prepare", projectId: "B" }, () => { ran = true; });
  const waiting = q.wait(queued.jobId, 10000);
  assert.equal(q.cancel(queued.jobId).state, "cancelled");
  const done = await waiting;
  assert.equal(done.state, "cancelled");
  assert.equal(q.get(running.jobId).state, "running");
  assert.equal(q.list().some(j => j.projectId === "B" && ["queued", "running"].includes(j.state)), false);
  const finishedAt = done.finishedAt;
  release("done");
  await q.tail;
  assert.equal(ran, false);
  assert.equal(q.get(queued.jobId).finishedAt, finishedAt, "cancelled work is not finished a second time later");
});

test("a failing diagnostics logger cannot stall jobs or suppress completion", async () => {
  const q = new JobQueue({ log: () => { throw new Error("log storage unavailable"); } });
  const a = q.submit({ kind: "prepare" }, async () => ({ projectId: "A" }));
  const b = q.submit({ kind: "render" }, async () => ({ file: "/out/video.mp4" }));
  await q.tail;
  assert.equal(q.get(a.jobId).state, "succeeded");
  assert.equal(q.get(b.jobId).state, "succeeded");
  assert.equal(q.busy(), false);
});

test("jobs serialize heavy work, report progress/output and recover after failure", async () => {
  let seq = 0;
  const q = new JobQueue({ newId: () => `job-${++seq}` });
  let release;
  const first = q.submit({ kind: "render", projectId: "p" }, async ctx => {
    ctx.progress("frames", 0.5, "Half rendered");
    ctx.log("Frame 30");
    await new Promise(resolve => { release = resolve; });
    throw Object.assign(new Error("FFmpeg failed"), { details: { code: 3 } });
  });
  let secondStarted = false;
  const second = q.submit({ kind: "render" }, async () => { secondStarted = true; return { file: "/out/movie.mp4", bytes: 42 }; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(q.get(first.jobId).progress, 0.5);
  assert.equal(q.get(second.jobId).state, "queued");
  assert.equal(secondStarted, false);
  const waiting = q.wait(first.jobId, 1000);
  release();
  const failed = await waiting;
  assert.equal(failed.state, "failed");
  assert.deepEqual(failed.error, { message: "FFmpeg failed", details: { code: 3 } });
  assert.deepEqual(failed.log, ["Frame 30"]);
  const done = await q.wait(second.jobId, 1000);
  assert.equal(done.state, "succeeded");
  assert.equal(done.result.file, "/out/movie.mp4");
  assert.equal(done.progress, 1);
  assert.equal(q.busy(), false);
});

test("queued cancellation skips work, running cancellation signals work, unknown jobs stay absent", async () => {
  const q = new JobQueue();
  const first = q.submit({ kind: "prepare" }, ({ signal }) => new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new DOMException("cancelled", "AbortError")), { once: true });
  }));
  let called = false;
  const second = q.submit({ kind: "render" }, () => { called = true; });
  await new Promise(resolve => setImmediate(resolve));
  q.cancel(second.jobId);
  q.cancel(first.jobId);
  await q.tail;
  assert.equal(q.get(first.jobId).state, "cancelled");
  assert.equal(q.get(second.jobId).state, "cancelled");
  assert.equal(called, false);
  assert.equal(q.cancel("missing"), null);
  assert.equal(await q.wait("missing", 1), null);
});

test("job history pruning retains active jobs and bounds completed history", async () => {
  const q = new JobQueue({ keep: 2 });
  for (let i = 0; i < 5; i++) {
    q.submit({ kind: "prepare" }, () => i);
    await q.tail;
  }
  assert.equal(q.list().length, 2);
  assert(q.list().every(job => job.state === "succeeded"));
});

test("long poll timeout removes its waiter while work continues", async () => {
  const q = new JobQueue();
  let release;
  const job = q.submit({ kind: "render" }, () => new Promise(resolve => { release = resolve; }));
  const running = await q.wait(job.jobId, 5);
  assert.equal(running.state, "running");
  assert.equal(q.waiters.get(job.jobId)?.size || 0, 0);
  release({ file: "/out/video.mp4" });
  await q.tail;
  assert.equal(q.get(job.jobId).state, "succeeded");
});
