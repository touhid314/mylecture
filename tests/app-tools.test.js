import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { createAppTools } from "../electron/app-tools.js";
import { startAppToolServer } from "../electron/mcp/app-server.js";
import { McpServer } from "../electron/mcp/protocol.js";

function fixture() {
  let settings = { voiceEngine: "kokoro", voice: "heart", voiceSpeed: 1, lgTheme: "default", secret: "must-not-leak" };
  const themes = new Map([["default", { id: "default", name: "Default", instructions: "Theme" }]]);
  const changes = [];
  let inspected = 0;
  const actions = createAppTools({
    catalog: () => ({ themes: [...themes.values()], teachingStyles: [{ id: "auto" }] }),
    getTheme: id => themes.get(id),
    saveTheme: theme => { const saved = { ...theme, id: theme.id || "new" }; themes.set(saved.id, saved); return saved; },
    deleteTheme: id => themes.delete(id),
    listVoices: () => ({ kokoro: [["heart", "Heart"], ["michael", "Michael"]], omnivoice: [["maruf", "Maruf"]], system: ["System voice"] }),
    getSettings: () => settings,
    saveSettings: patch => { settings = { ...settings, ...patch }; },
    inspectReference: async input => { inspected++; return { content: [{ type: "text", text: JSON.stringify(input) }] }; },
    changeProjectVoice: async a => a,
    onChanged: kind => changes.push(kind),
  });
  return { actions, changes, settings: () => settings, inspected: () => inspected };
}

test("GUI and MCP use the same settings and theme operations, with validation before writes", async () => {
  const f = fixture();
  const server = new McpServer({ name: "app", version: "test", tools: f.actions.tools });
  await f.actions.call("configure_video", { voice: "michael", speed: 1.2, aspect: "9:16", length: 90 });
  const read = await server.callTool("get_video_settings", {});
  assert.equal(read.structuredContent.speed, 1.2);
  assert.equal(read.structuredContent.voice, "michael");
  assert.equal(read.structuredContent.aspect, "9:16");
  assert.equal(read.structuredContent.length, 90);
  assert.equal(JSON.stringify(read).includes("must-not-leak"), false);
  const before = { ...f.settings() };
  await assert.rejects(f.actions.call("configure_video", { voice: "missing", speed: 1.1 }), /Unknown/);
  await assert.rejects(f.actions.call("configure_video", { speed: 10 }), /<= 2/);
  await assert.rejects(f.actions.call("configure_video", { secret: "changed" }), /not a known argument/);
  assert.deepEqual(f.settings(), before);
  const saved = await server.callTool("save_theme", { name: "New", instructions: "Bright" });
  assert.equal(saved.structuredContent.id, "new");
  assert.equal((await f.actions.call("get_theme", { id: "new" })).instructions, "Bright");
  assert.deepEqual(f.changes, ["settings", "themes"]);
});

test("video defaults retain supported speeds and normalize fractional target seconds", async () => {
  const f = fixture();
  const result = await f.actions.call("configure_video", { speed: 1.83, length: 119.9 });
  assert.equal(result.speed, 1.83);
  assert.equal(result.length, 120);
  assert.equal(f.settings().videoLength, 120);
});

test("reference inspection supplies evidence to the caller without launching an AI", async () => {
  const f = fixture();
  await f.actions.call("inspect_theme_reference", { links: ["https://example.com/reel/1"], request: "Use navy" });
  assert.equal(f.inspected(), 1);
  await assert.rejects(f.actions.call("inspect_theme_reference", { links: ["file:///secret"] }), /invalid format/);
  assert.equal(f.inspected(), 1);
});

test("the private MCP bridge reaches the app from a long profile path", { timeout: 10000 }, async t => {
  const f = fixture();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-app-tools-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const directory = path.join(dir, "a".repeat(90));
  const host = await startAppToolServer({ actions: f.actions, directory, version: "test" });
  t.after(() => host.close());
  const { endpoint } = JSON.parse(fs.readFileSync(path.join(directory, "app-tools.json")));
  const socket = net.createConnection(endpoint);
  t.after(() => socket.destroy());
  try {
    await new Promise((resolve, reject) => { socket.once("connect", resolve); socket.once("error", reject); });
    const response = new Promise(resolve => { let text = ""; socket.on("data", d => { text += d; if (text.includes("\n")) resolve(JSON.parse(text.split("\n")[0])); }); });
    socket.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "configure_video", arguments: { voiceEngine: "omnivoice", voice: "maruf", speed: 0.9 } } }) + "\n");
    const result = await response;
    assert.equal(result.result.isError, undefined);
    assert.equal(f.settings().omnivoiceVoice, "maruf");
    assert.equal(f.settings().voiceSpeed, 0.9);
  } finally { socket.destroy(); }
});
