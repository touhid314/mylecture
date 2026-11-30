import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

async function failsPromptly(t, script, args = []) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-mcp-failure-"));
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const child = spawn(process.execPath, [path.join(root, "scripts", script), ...args], {
    cwd: root, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    env: { ...process.env, MYLECTURE_EXECUTABLE: path.join(profile, "does-not-exist.exe"), MYLECTURE_PROFILE: profile },
  });
  let stdout = "", stderr = "";
  child.stdout.on("data", data => { stdout += data; });
  child.stderr.on("data", data => { stderr += data; });
  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${script} failed to stop promptly; stderr: ${stderr}`)); }, 8000);
    child.once("error", error => { clearTimeout(timer); reject(error); });
    child.once("exit", (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
  assert.equal(result.code, 1, stderr);
  assert.equal(result.signal, null);
  assert.equal(stdout, "", "protocol stdout remains clean on startup failure");
  assert.match(stderr, /ENOENT/);
  return stderr;
}

test("production launcher reports a missing Electron executable and exits", async t => {
  await failsPromptly(t, "mcp.mjs");
});

test("smoke client rejects pending requests and closes after server startup failure", async t => {
  const stderr = await failsPromptly(t, "mcp-smoke.mjs");
  assert.match(stderr, /MCP_SMOKE_FAILED/);
});

// A stand-in for Electron: the real protocol module over the launcher's socket.
const FAKE_SERVER = `
import { McpServer, serveStdio, connectIpc } from ${JSON.stringify(new URL("../electron/mcp/protocol.js", import.meta.url).href)};
const report = (s) => process.stderr.write("FAKE_" + s + "\\n");
report("PID " + process.pid);
const socket = await connectIpc(process.env.MYLECTURE_MCP_SOCKET);
if (process.env.FAKE_MODE === "hang") {
  socket.on("data", (d) => { if (String(d).includes("\\u0004")) report("EOF"); });
  socket.on("error", () => {});
  setInterval(() => {}, 1000);
} else {
  const server = new McpServer({ name: "fake", version: "0", tools: [
    { name: "slow", inputSchema: { type: "object" }, handler: () => new Promise((r) => setTimeout(() => r({ done: true }), 300)) },
  ] });
  await serveStdio(server, { input: socket, output: socket, onInputEnd: () => report("EOF") });
  socket.end();
  report("CLEAN_EXIT");
  process.exitCode = Number(process.env.FAKE_EXIT_CODE || 0);
}
`;

function launch(t, env = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-mcp-launcher-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fake = path.join(dir, "fake-server.mjs");
  fs.writeFileSync(fake, FAKE_SERVER);
  const child = spawn(process.execPath, [path.join(root, "scripts", "mcp.mjs")], {
    cwd: root, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
    env: { ...process.env, MYLECTURE_EXECUTABLE: process.execPath, MYLECTURE_MCP_ENTRY: fake, ...env },
  });
  const run = { child, stdout: "", stderr: "" };
  child.stdout.on("data", d => { run.stdout += d; });
  child.stderr.on("data", d => { run.stderr += d; });
  child.stdout.on("error", () => {});
  child.stdin.on("error", () => {});
  run.exited = new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`launcher did not exit; stderr: ${run.stderr}`)); }, 10000);
    child.once("exit", (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
  });
  run.until = (pattern) => new Promise((resolve, reject) => {
    const check = () => { if (pattern.test(run.stderr)) { child.stderr.off("data", check); resolve(); } };
    child.stderr.on("data", check);
    check();
    run.exited.then(() => pattern.test(run.stderr) ? resolve() : reject(new Error(`exited before ${pattern}; stderr: ${run.stderr}`)), reject);
  });
  return run;
}

const fakeAlive = (stderr) => {
  const pid = Number(/FAKE_PID (\d+)/.exec(stderr)?.[1]);
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const call = (id, name) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } }) + "\n";

test("client EOF still delivers in-flight responses and propagates Electron's exit code", async t => {
  const run = launch(t, { FAKE_EXIT_CODE: "3" });
  await run.until(/FAKE_PID/);
  run.child.stdin.end(call(1, "slow") + JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }) + "\n");
  const { code } = await run.exited;
  assert.equal(code, 3, run.stderr);
  const messages = run.stdout.trim().split("\n").map(JSON.parse);
  assert.deepEqual(messages.map(m => m.id).sort(), [1, 2]);
  assert.equal(messages.find(m => m.id === 1).result.structuredContent.done, true);
  assert.match(run.stderr, /FAKE_EOF[\s\S]*FAKE_CLEAN_EXIT/);
});

for (const childCode of [0, 4]) {
  test(`stdout failure lets Electron shut down through EOF (exit ${childCode})`, async t => {
    const run = launch(t, { FAKE_EXIT_CODE: String(childCode) });
    await run.until(/FAKE_PID/);
    run.child.stdout.destroy(); // the client stops reading
    run.child.stdin.write(call(1, "slow")); // its answer hits the broken pipe; stdin stays open
    const { code } = await run.exited;
    assert.match(run.stderr, /FAKE_EOF[\s\S]*FAKE_CLEAN_EXIT/, "Electron cleaned up instead of being killed");
    assert.doesNotMatch(run.stderr, /did not exit/);
    assert.equal(code, childCode, run.stderr);
    run.child.stdin.destroy();
  });
}

test("an Electron that ignores EOF is killed after the grace period", async t => {
  const run = launch(t, { FAKE_MODE: "hang", MYLECTURE_MCP_SHUTDOWN_GRACE_MS: "500", MYLECTURE_MCP_EOF_GRACE_MS: "500" });
  await run.until(/FAKE_PID/);
  // Windows cannot deliver SIGTERM to Node, so there the client's EOF starts the deadline.
  if (process.platform === "win32") run.child.stdin.end();
  else run.child.kill("SIGTERM");
  const { code } = await run.exited;
  assert.match(run.stderr, /FAKE_EOF/);
  assert.match(run.stderr, /did not exit within/);
  assert.equal(code, 1);
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(fakeAlive(run.stderr), false, "no Electron process is left behind");
});

test("SIGTERM shuts Electron down through EOF", { skip: process.platform === "win32" && "Windows cannot deliver SIGTERM to a Node process" }, async t => {
  const run = launch(t);
  await run.until(/FAKE_PID/);
  run.child.kill("SIGTERM");
  const { code } = await run.exited;
  assert.equal(code, 0, run.stderr);
  assert.match(run.stderr, /FAKE_EOF[\s\S]*FAKE_CLEAN_EXIT/);
  assert.doesNotMatch(run.stderr, /did not exit/);
});
