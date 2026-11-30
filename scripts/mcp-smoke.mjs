#!/usr/bin/env node
// End-to-end check of MyLecture's MCP server, acting as an MCP client:
// create a project, write a scene, validate, prepare (narrate), preview a
// frame and render an MP4, all over stdio.
//
//   node scripts/mcp-smoke.mjs [--voice-engine system|kokoro|omnivoice] [--profile <dir>] [--keep] [--format mp4]
//
// By default it uses a fresh temporary profile (so your projects and settings
// are untouched) and the Windows system voice (offline); on macOS or Linux
// use --voice-engine kokoro (downloads the Kokoro model on first use).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const voiceEngine = arg("--voice-engine", process.platform === "win32" ? "system" : "kokoro");
const format = arg("--format", "mp4");
const keep = process.argv.includes("--keep");
const profile = path.resolve(arg("--profile", fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-mcp-smoke-"))));
const outDir = path.join(profile, "out");

const SAMPLE_SCENE = `<!doctype html>
<html><head><meta charset="utf-8"><style>
html,body{margin:0;width:1920px;height:1080px;overflow:hidden;background:#121212;color:#f4f4f5;font-family:Lato,Arial,sans-serif}
#title{position:absolute;left:160px;top:200px;font-size:96px;font-weight:700}
#bar{position:absolute;left:160px;top:420px;height:24px;width:0;background:#38bdf8;border-radius:12px}
#note{position:absolute;left:160px;top:520px;font-size:48px;color:#facc15}
</style></head><body>
<div id="title">Area of a rectangle</div><div id="bar"></div><div id="note">width × height</div>
<script>
window.__VIDEO_METADATA__ = { contractVersion: "0.2", title: "Area of a rectangle", aspectRatio: "16:9" };
const VIDEO_PLAN = [
  { id: "i1", kind: "narration+visual", audio: "audio/i1.wav", text: "The area of a rectangle tells us how much space it covers." },
  { id: "i2", kind: "narration+visual", audio: "audio/i2.wav", text: "Multiply the width by the height." }
];
window.__VIDEO_PLAN__ = VIDEO_PLAN;
function renderSection(segment, localTime, globalTime) {
  const k = Math.max(0, Math.min(1, localTime / 1.2));
  document.getElementById("title").style.opacity = segment.id === "i1" ? String(k) : "1";
  document.getElementById("bar").style.width = (segment.id === "i1" ? 1200 * k : 1200) + "px";
  document.getElementById("note").style.opacity = segment.id === "i2" ? String(k) : "0";
}
window.__RENDER_SECTION__ = renderSection;
renderSection(VIDEO_PLAN[0], 0, 0);
</script></body></html>`;

function client() {
  const env = { ...process.env, MYLECTURE_PROFILE: profile };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(process.execPath, [path.join(root, "scripts", "mcp.mjs")], { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] });
  let buf = "";
  let seq = 0;
  const waiting = new Map();
  let stderr = "";
  let ended = false;
  let failure;
  const fail = (error) => {
    failure = error;
    for (const pending of waiting.values()) pending.reject(error);
    waiting.clear();
  };
  child.on("error", fail);
  child.on("exit", (code) => {
    ended = true;
    fail(new Error(`Server exited (${code}). stderr:\n${stderr}`));
  });
  child.stdin.on("error", fail);
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-4000)));
  child.stdout.on("data", (d) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl);
      buf = buf.slice(nl + 1);
      if (!line.trim()) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        fail(new Error(`Server wrote a non-JSON line to stdout: ${line.slice(0, 200)}`));
        child.kill();
        return;
      }
      waiting.get(msg.id)?.resolve(msg);
      waiting.delete(msg.id);
    }
  });
  const request = (method, params) =>
    new Promise((resolve, reject) => {
      if (failure) return reject(failure);
      const id = ++seq;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`${method} timed out. stderr:\n${stderr}`));
      }, 300000);
      waiting.set(id, {
        reject: (error) => { clearTimeout(timer); reject(error); },
        resolve: (msg) => {
          clearTimeout(timer);
          msg.error ? reject(new Error(`${method}: ${msg.error.message}`)) : resolve(msg.result);
        },
      });
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  const notify = (method, params) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  const call = async (name, args = {}) => {
    const r = await request("tools/call", { name, arguments: args });
    const text = r.content.find((c) => c.type === "text")?.text ?? "";
    if (r.isError) throw new Error(`${name} failed: ${text}`);
    return { result: r, data: r.structuredContent ?? safeJson(text) };
  };
  const close = () =>
    new Promise((resolve) => {
      if (ended) return resolve(child.exitCode);
      const timer = setTimeout(() => child.kill(), 10000);
      child.once("exit", (code) => { clearTimeout(timer); resolve(code); });
      child.stdin.end();
    });
  return { request, notify, call, close, child };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

async function waitJob(c, jobId) {
  for (;;) {
    const { data } = await c.call("get_job", { jobId, waitSeconds: 30 });
    process.stderr.write(`  ${data.kind} ${data.state} ${data.phase} ${Math.round(data.progress * 100)}% ${data.message || ""}\n`);
    if (["succeeded", "failed", "cancelled"].includes(data.state)) return data;
  }
}

async function main() {
  const c = client();
  const step = (m) => process.stderr.write(`• ${m}\n`);
  try {
    const init = await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mylecture-smoke", version: "1" } });
    c.notify("notifications/initialized");
    step(`connected to ${init.serverInfo.name} ${init.serverInfo.version} (protocol ${init.protocolVersion})`);
    const { tools } = await c.request("tools/list", {});
    step(`${tools.length} tools: ${tools.map((t) => t.name).join(", ")}`);
    const guide = (await c.call("get_authoring_guide", { theme: "default" })).data;
    if (!String(guide).includes("HTML Input Contract")) throw new Error("guide is missing the contract");
    const themes = (await c.call("list_themes")).data;
    step(`${themes.themes.length} themes`);
    const project = (await c.call("create_project", { title: "MCP smoke test", aspect: "16:9", theme: "default" })).data;
    step(`project ${project.id} at ${project.workspace}`);
    await c.call("write_scene", { projectId: project.id, scene: 1, html: SAMPLE_SCENE });
    const broken = SAMPLE_SCENE.replace("window.__RENDER_SECTION__ = renderSection;", "");
    await c.call("write_scene", { projectId: project.id, scene: 2, html: broken });
    let v = (await c.call("validate_project", { projectId: project.id })).data;
    step(`validation: ${v.passed} passed, ${v.failed} failed`);
    if (v.failed !== 1 || v.results[0].ok !== true) throw new Error("expected scene 2 to fail validation: " + JSON.stringify(v, null, 2));
    process.stderr.write(v.results[1].report.split("\n").map((l) => `    ${l}`).join("\n") + "\n");
    await c.call("delete_scene", { projectId: project.id, scene: 2 });
    v = (await c.call("validate_project", { projectId: project.id })).data;
    if (!v.ok) throw new Error("scene 1 should pass: " + JSON.stringify(v));
    const prep = await waitJob(c, (await c.call("prepare_project", { projectId: project.id, voiceEngine })).data.jobId);
    if (prep.state !== "succeeded") throw new Error("prepare failed: " + JSON.stringify(prep.error || prep, null, 2));
    step(`prepared: ${prep.result.duration}s, scenes ${JSON.stringify(prep.result.scenes)}`);
    const frameFile = path.join(outDir, "frame.png");
    const frame = await c.call("preview_frame", { projectId: project.id, scene: 1, sceneTime: 2, width: 640, outputFile: frameFile });
    const img = frame.result.content.find((x) => x.type === "image");
    if (!img || Buffer.from(img.data, "base64").subarray(1, 4).toString() !== "PNG") throw new Error("preview_frame returned no PNG");
    step(`frame saved to ${frameFile}`);
    const render = await waitJob(c, (await c.call("render_video", { projectId: project.id, format, height: 720, outputDir: outDir, voiceEngine })).data.jobId);
    if (render.state !== "succeeded") throw new Error("render failed: " + JSON.stringify(render.error || render, null, 2));
    step(`rendered ${render.result.file} (${render.result.bytes} bytes, ${render.result.duration}s)`);
    const final = (await c.call("get_project", { projectId: project.id })).data;
    if (!final.readyToRender) throw new Error("project should be ready: " + JSON.stringify(final));
    process.stdout.write(`MCP_SMOKE_OK ${render.result.file}\n`);
  } finally {
    const code = await c.close();
    process.stderr.write(`server exited with code ${code}\n`);
    if (!keep && !process.argv.includes("--profile")) fs.rmSync(profile, { recursive: true, force: true });
  }
}

main().catch((e) => {
  process.stderr.write(`MCP_SMOKE_FAILED ${e.stack || e}\n`);
  process.exit(1);
});
