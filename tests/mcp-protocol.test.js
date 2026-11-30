import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { McpServer, serveStdio, connectIpc, INPUT_END_LINE, ToolError } from "../electron/mcp/protocol.js";
import { createTools, createResources } from "../electron/mcp/tools.js";

const request = (method, params = {}, id = 1) => ({ jsonrpc: "2.0", id, method, params });

test("MCP negotiates versions and exposes real tool schemas and authoring resources", async () => {
  const studio = { guide: () => "guide\n## HTML video contract\ncontract text" };
  const server = new McpServer({ name: "mylecture", version: "test", tools: createTools(studio), resources: createResources(studio) });
  for (const version of ["2024-11-05", "2025-03-26", "2025-06-18"]) {
    assert.equal((await server.handle(request("initialize", { protocolVersion: version }))).result.protocolVersion, version);
  }
  const tools = (await server.handle(request("tools/list"))).result.tools;
  assert.equal(tools.length, 20);
  assert(tools.some(t => t.name === "render_video" && t.inputSchema.properties.format.enum.includes("mp4")));
  assert.deepEqual(tools.find(t => t.name === "render_video").inputSchema.properties.format.enum, ["mp4", "srt", "vtt"]);
  assert(tools.every(t => !Object.hasOwn(t, "handler")));
  const resources = (await server.handle(request("resources/list"))).result.resources;
  assert.deepEqual(resources.map(r => r.uri), ["mylecture://guide", "mylecture://contract"]);
  const read = await server.handle(request("resources/read", { uri: "mylecture://contract" }));
  assert.equal(read.result.contents[0].text, "contract text");
  assert.equal((await server.handle(request("resources/read", { uri: "file:///secret" }))).error.code, -32602);
});

test("real tool schemas reject malformed arguments before invoking the pipeline", async () => {
  let invoked = false;
  const studio = new Proxy({}, { get: () => () => { invoked = true; } });
  const server = new McpServer({ name: "test", version: "test", tools: createTools(studio) });
  const invalid = [
    ["write_scene", { projectId: "../outside", scene: 0, html: "" }],
    ["render_video", { projectId: "lec-1", format: "gif", fps: 100, secret: "bad" }],
    ["render_video", { projectId: "lec-1", format: "html" }],
    ["render_video", { projectId: "lec-1", format: "contract" }],
    ["save_theme", { name: "Theme", instructions: "Rules", look: { background: "red" } }],
    ["get_job", { jobId: "j", waitSeconds: 61 }],
    ["create_project", { title: "t", scenes: [12] }],
    ["create_project", null],
  ];
  for (const [name, args] of invalid) {
    const result = await server.callTool(name, args);
    assert.equal(result.isError, true, name);
    assert.match(result.content[0].text, /Invalid arguments/);
  }
  assert.equal(invoked, false);
});

test("tool failures preserve actionable details and old clients receive text results", async () => {
  const server = new McpServer({ name: "test", version: "test", tools: [
    { name: "fail", inputSchema: { type: "object" }, handler: () => { throw new ToolError("Narration unavailable", { scene: 2 }); } },
    { name: "ok", inputSchema: { type: "object" }, handler: () => ({ file: "/tmp/video.mp4" }) },
  ] });
  const failure = await server.handle(request("tools/call", { name: "fail" }));
  assert.equal(failure.result.isError, true);
  assert.match(failure.result.content[0].text, /Narration unavailable[\s\S]*"scene": 2/);
  assert.equal((await server.handle(request("tools/call", { name: "unknown" }))).error.code, -32602);
  assert.equal((await server.handle(request("unknown"))).error.code, -32601);
  assert.equal((await server.handle({})).error.code, -32600);
  assert.equal(await server.handle({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
  await server.handle(request("initialize", { protocolVersion: "2024-11-05" }));
  const old = await server.callTool("ok", {});
  assert.equal(old.structuredContent, undefined);
  assert.equal(JSON.parse(old.content[0].text).file, "/tmp/video.mp4");
});

test("stdio handles split messages, CRLF, malformed input, and concurrent responses", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let wire = "";
  output.on("data", chunk => { wire += chunk; });
  let release;
  const server = new McpServer({ name: "test", version: "test", tools: [{ name: "slow", inputSchema: { type: "object" }, handler: () => new Promise(resolve => { release = resolve; }) }] });
  const serving = serveStdio(server, { input, output });
  input.write('{bad}\n{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"slow"}}\r\n');
  input.write('{"jsonrpc":"2.0","id":2,"method":"pi');
  input.write('ng"}\n');
  await new Promise(resolve => setImmediate(resolve));
  assert(wire.includes('"id":2'));
  assert(!wire.includes('"id":1'));
  release({ done: true });
  input.end(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }));
  await serving;
  const messages = wire.trim().split("\n").map(JSON.parse);
  assert.equal(messages.length, 3);
  assert.equal(messages[0].error.code, -32700);
  assert.equal(messages[2].result.structuredContent.done, true);
});

function endpoint(t) {
  if (process.platform === "win32") return `\\\\.\\pipe\\mylecture-mcp-test-${randomUUID()}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-mcp-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "s.sock");
}

// A listener like the launcher's (default allowHalfOpen: false) and the host
// side connected over a real named pipe / Unix socket.
async function pipePair(t, onConnection) {
  const where = endpoint(t);
  const listener = createServer(onConnection);
  await new Promise(resolve => listener.listen(where, resolve));
  t.after(() => listener.close());
  return connectIpc(where);
}

const slowServer = (ms, log = () => {}) => new McpServer({ name: "test", version: "test", log, tools: [
  { name: "slow", inputSchema: { type: "object" }, handler: () => new Promise(resolve => setTimeout(() => resolve({ done: true }), ms)) },
] });

// What the launcher sends on the client's EOF (Windows pipes cannot half-close).
for (const how of ["end marker", ...(process.platform === "win32" ? [] : ["half-close"])]) {
  test(`responses to in-flight requests survive the client's EOF over a real socket (${how})`, async t => {
    let received = "";
    let clientEnded;
    const ended = new Promise(resolve => { clientEnded = resolve; });
    const socket = await pipePair(t, connection => {
      connection.setEncoding("utf8");
      connection.on("data", chunk => { received += chunk; });
      connection.on("end", clientEnded);
      const requests = JSON.stringify(request("tools/call", { name: "slow" }, 1)) + "\n" + JSON.stringify(request("ping", {}, 2)) + "\n";
      if (how === "half-close") connection.end(requests);
      else connection.write(requests + INPUT_END_LINE + "\n" + JSON.stringify(request("ping", {}, 3)) + "\n");
    });
    let inputEnded = false;
    await serveStdio(slowServer(200), { input: socket, output: socket, onInputEnd: () => { inputEnded = true; } });
    assert.equal(inputEnded, true);
    socket.end();
    await ended;
    const messages = received.trim().split("\n").map(JSON.parse);
    assert.deepEqual(messages.map(m => m.id).sort(), [1, 2], "answers in-flight requests, ignores input after the end");
    assert.equal(messages.find(m => m.id === 1).result.structuredContent.done, true);
  });
}

test("an abrupt disconnect settles while a tool is still running", async t => {
  const socket = await pipePair(t, connection => {
    connection.write(JSON.stringify(request("tools/call", { name: "slow" }, 1)) + "\n");
    setTimeout(() => connection.destroy(), 50);
  });
  const started = Date.now();
  await serveStdio(slowServer(400), { input: socket, output: socket, drainMs: 1000 }).catch(() => {});
  // A vanished peer arrives as plain EOF (Windows pipes, and Unix sockets with
  // allowHalfOpen), indistinguishable from a half-close, so it drains: bounded, never hung.
  assert(Date.now() - started < 1000 + 300, "settled within the drain bound");
  await new Promise(resolve => setTimeout(resolve, 450)); // the late response must not throw
  socket.destroy();
});

test("draining after EOF is bounded and output failures after EOF are not server failures", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const logs = [];
  const server = new McpServer({ name: "test", version: "test", log: (level, event) => logs.push(event), tools: [
    { name: "never", inputSchema: { type: "object" }, handler: () => new Promise(() => {}) },
  ] });
  const serving = serveStdio(server, { input, output, drainMs: 50 });
  input.end(JSON.stringify(request("tools/call", { name: "never" })) + "\n");
  await serving;
  assert(logs.includes("mcp.drainTimeout"));

  const input2 = new PassThrough();
  const output2 = new PassThrough();
  const serving2 = serveStdio(slowServer(100), { input: input2, output: output2 });
  input2.end(JSON.stringify(request("tools/call", { name: "slow" })) + "\n");
  await new Promise(resolve => setImmediate(resolve));
  output2.destroy(new Error("EPIPE"));
  await serving2; // resolves: the client hung up after saying goodbye

  const input3 = new PassThrough();
  const serving3 = serveStdio(slowServer(10), { input: input3, output: new PassThrough() });
  input3.destroy(new Error("ECONNRESET"));
  await assert.rejects(serving3, /ECONNRESET/);
});
