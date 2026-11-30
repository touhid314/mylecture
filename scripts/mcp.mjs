#!/usr/bin/env node
// Node owns MCP stdio. Electron connects over a private local socket because
// Windows GUI executables do not reliably inherit a readable stdin.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let executable;
try { executable = createRequire(import.meta.url)("electron"); } catch {}
const packaged = process.env.MYLECTURE_EXECUTABLE;
if (!packaged && typeof executable !== "string") {
  process.stderr.write("MyLecture MCP: Electron is missing. Run npm ci in the MyLecture folder.\n");
  process.exit(1);
}
// After a signal or launcher failure Electron gets this long to cancel exports
// and quit (it waits up to 5 s for them to clean up) before it is killed.
const graceMs = Number(process.env.MYLECTURE_MCP_SHUTDOWN_GRACE_MS) || 15000;
// After the client's own EOF Electron first answers requests still in flight.
const eofGraceMs = Number(process.env.MYLECTURE_MCP_EOF_GRACE_MS) || 120000;
// Tests point MYLECTURE_EXECUTABLE at node and this at a fake server script.
const entry = process.env.MYLECTURE_MCP_ENTRY || (packaged ? null : root);
const socketDir = process.platform === "win32" ? null : fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-mcp-"));
const endpoint = process.platform === "win32" ? `\\\\.\\pipe\\mylecture-mcp-${randomUUID()}` : path.join(socketDir, "server.sock");
let child, childGone = false, socket, stopping = false, finished = false, requested = 0, killTimer;
const server = createServer((connection) => {
  if (socket || stopping) return connection.destroy();
  socket = connection;
  clearTimeout(startup);
  server.close();
  // Not end: true. Windows named pipes cannot half-close, so the end of the
  // client's input is sent in-band (INPUT_END_LINE in electron/mcp/protocol.js).
  process.stdin.pipe(socket, { end: false });
  socket.pipe(process.stdout, { end: false });
  socket.on("error", (e) => stop(1, e.message));
});
const INPUT_END = "\n\u0004\n";
const cleanup = () => { if (socketDir) fs.rmSync(socketDir, { recursive: true, force: true }); };
const say = (message) => process.stderr.write(`MyLecture MCP: ${message}\n`);

// Kill Electron if it has not exited within ms.
const deadline = (ms) => {
  clearTimeout(killTimer);
  killTimer = setTimeout(() => {
    say(`Electron did not exit within ${Math.round(ms / 1000)} seconds; stopping it.`);
    child?.kill();
    // If even that produces no exit event, do not hang.
    killTimer = setTimeout(() => finish(1), 3000);
  }, ms);
};

// Shut down because of a signal or a launcher-side failure. Electron cancels
// running exports when its socket reaches EOF and then quits; it is killed
// only if it does not exit in time.
const stop = (code, message) => {
  if (message) say(message);
  if (stopping) return;
  stopping = true;
  requested = code;
  clearTimeout(startup);
  server.close();
  process.stdin.unpipe();
  process.stdin.destroy();
  if (socket && !socket.destroyed) {
    // The client is going or gone: discard any further responses.
    socket.unpipe(process.stdout);
    socket.resume();
    socket.end(INPUT_END);
  }
  if (!child || childGone) return finish(0);
  if (!socket || socket.destroyed) child.kill();
  deadline(socket ? graceMs : 3000);
};

// Exit with the first failure: the launcher's own, else Electron's.
const finish = (childCode) => {
  if (finished) return;
  finished = true;
  stopping = true;
  clearTimeout(startup);
  clearTimeout(killTimer);
  server.close();
  cleanup();
  process.exitCode = requested || childCode || 0;
  process.stdin.destroy();
  // Let the last responses flush; the socket closes once Electron is gone.
  if (socket && !socket.destroyed) socket.end();
  // Exit naturally once stdio has drained, but never linger.
  setTimeout(() => process.exit(), 3000).unref();
};

const startup = setTimeout(() => stop(1, "Electron did not connect within 30 seconds."), 30000);
server.on("error", (e) => stop(1, e.message));
process.stdin.on("error", (e) => stop(1, e.message));
process.stdout.on("error", () => stop(0));
process.stdin.on("end", () => {
  if (!socket) return stop(0);
  if (stopping) return;
  // Electron answers what is still in flight, cancels jobs and exits; the
  // deadline only guards against it hanging.
  if (!socket.destroyed) socket.write(INPUT_END);
  deadline(eofGraceMs);
});
server.listen(endpoint, () => {
  if (stopping) return finish(0);
  const env = { ...process.env, MYLECTURE_MCP_SOCKET: endpoint };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(packaged || executable, [...(entry ? [entry] : []), "--mcp", "--force-device-scale-factor=1", ...process.argv.slice(2)], {
    env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"],
  });
  child.stderr.pipe(process.stderr, { end: false });
  child.on("error", (e) => {
    if (child.pid !== undefined) return stop(1, e.message);
    // Failed to start: there is no process to wait for.
    childGone = true;
    if (!stopping) return stop(1, e.message);
    say(e.message);
    requested ||= 1;
    finish(1);
  });
  child.on("exit", (code, signal) => {
    childGone = true;
    finish(code ?? (signal ? 1 : 0));
  });
});
// A second signal while shutting down kills Electron at once.
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => {
  if (!stopping) return stop(0);
  if (!finished) {
    child?.kill();
    deadline(3000);
  }
});
process.on("exit", cleanup);
