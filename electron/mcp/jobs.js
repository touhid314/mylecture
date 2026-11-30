// Long-running MCP work (narration, rendering) runs as jobs, one at a time in
// submission order: rendering and the voice model are heavy, and two jobs
// writing the same project would race. Callers poll (or long-poll) a job.
//
// job states: queued -> running -> succeeded | failed | cancelled
export class JobQueue {
  constructor({ newId = defaultId, now = () => Date.now(), keep = 50, log = () => {} } = {}) {
    this.newId = newId;
    this.now = now;
    this.keep = keep;
    // Diagnostics must never prevent work or poison the serial queue.
    this.log = (...args) => { try { log(...args); } catch {} };
    this.jobs = new Map();
    this.tail = Promise.resolve();
    this.waiters = new Map(); // id -> Set(resolve)
  }

  // run({ signal, progress(phase, fraction, message), log(line) }) -> result
  submit({ kind, projectId = null, params = {} }, run) {
    const id = this.newId("job-");
    const abort = new AbortController();
    const job = {
      id, kind, projectId, params,
      state: "queued", phase: "queued", progress: 0, message: "Waiting for earlier jobs to finish.",
      log: [], result: null, error: null,
      createdAt: new Date(this.now()).toISOString(), startedAt: null, finishedAt: null,
      abort,
    };
    this.jobs.set(id, job);
    this.prune();
    const ctx = {
      signal: abort.signal,
      progress: (phase, fraction, message) => {
        job.phase = phase || job.phase;
        if (Number.isFinite(fraction)) job.progress = Math.max(0, Math.min(1, fraction));
        if (message) job.message = message;
      },
      log: (line) => {
        job.log.push(String(line));
        if (job.log.length > 200) job.log.splice(0, job.log.length - 200);
      },
    };
    this.tail = this.tail.then(async () => {
      if (isDone(job)) return;
      if (abort.signal.aborted) return this.finish(job, "cancelled", { message: "Cancelled before it started." });
      job.state = "running";
      job.phase = "starting";
      job.message = "";
      job.startedAt = new Date(this.now()).toISOString();
      this.log("info", "mcp.job.start", { jobId: id, kind, projectId });
      try {
        const result = await run(ctx);
        if (abort.signal.aborted) return this.finish(job, "cancelled", { message: "Cancelled." });
        this.finish(job, "succeeded", { result });
      } catch (e) {
        if (abort.signal.aborted || e?.aborted || e?.name === "AbortError") this.finish(job, "cancelled", { message: "Cancelled." });
        else this.finish(job, "failed", { error: errorInfo(e) });
      }
    });
    return this.view(job);
  }

  finish(job, state, { result = null, error = null, message } = {}) {
    if (isDone(job)) return;
    job.state = state;
    job.result = result;
    job.error = error;
    job.phase = state;
    if (state === "succeeded") job.progress = 1;
    job.message = message || (error ? error.message : "Done.");
    job.finishedAt = new Date(this.now()).toISOString();
    this.log(state === "failed" ? "error" : "info", "mcp.job." + state, { jobId: job.id, kind: job.kind, projectId: job.projectId, error: error?.message });
    for (const wake of this.waiters.get(job.id) || []) wake();
    this.waiters.delete(job.id);
    this.prune();
  }

  get(id) {
    const job = this.jobs.get(id);
    return job ? this.view(job) : null;
  }

  list() {
    return [...this.jobs.values()].reverse().map((j) => this.view(j, { brief: true }));
  }

  // Resolves with the job once it is finished or after waitMs.
  async wait(id, waitMs = 0) {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (waitMs > 0 && !isDone(job)) {
      await new Promise((resolve) => {
        const timer = setTimeout(done, waitMs);
        function done() {
          clearTimeout(timer);
          const callbacks = queue.waiters.get(id);
          callbacks?.delete(done);
          if (!callbacks?.size) queue.waiters.delete(id);
          resolve();
        }
        const queue = this;
        if (!this.waiters.has(id)) this.waiters.set(id, new Set());
        this.waiters.get(id).add(done);
      });
    }
    return this.view(job);
  }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    if (!isDone(job)) {
      job.abort.abort();
      if (job.state === "queued") this.finish(job, "cancelled", { message: "Cancelled before it started." });
    }
    return this.view(job);
  }

  busy() {
    return [...this.jobs.values()].some((j) => !isDone(j));
  }

  prune() {
    const done = [...this.jobs.values()].filter(isDone);
    while (this.jobs.size > this.keep && done.length) this.jobs.delete(done.shift().id);
  }

  view(job, { brief = false } = {}) {
    const out = {
      jobId: job.id, kind: job.kind, projectId: job.projectId, state: job.state, phase: job.phase,
      progress: Math.round(job.progress * 1000) / 1000, message: job.message,
      createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt,
    };
    if (brief) return out;
    return { ...out, result: job.result, error: job.error, log: job.log.slice(-30) };
  }
}

export function isDone(job) {
  return job.state === "succeeded" || job.state === "failed" || job.state === "cancelled";
}

function errorInfo(e) {
  return { message: String(e?.message || e), ...(e?.details !== undefined ? { details: e.details } : {}) };
}

let seq = 0;
function defaultId(prefix) {
  return `${prefix}${Date.now().toString(36)}-${(++seq).toString(36)}`;
}
