import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Studio } from "../electron/mcp/studio.js";
import { JobQueue } from "../electron/mcp/jobs.js";
import { setUserThemesDir } from "../electron/lecturegen/themes.js";
import { resolveBeats } from "../electron/lecturegen/run.js";

const scene = title => `<!doctype html><html><head><title>${title}</title></head><body>${title}</body></html>`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-mcp-unit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const records = new Map();
  const calls = { validate: [], resolve: [], export: [], close: 0 };
  let seq = 0;
  const library = {
    dir: id => path.join(root, id),
    get: id => records.get(id),
    save: lec => records.set(lec.id, lec),
    list: () => [...records.values()],
  };
  const browser = { close: async () => { calls.close++; } };
  const lg = {
    viewportForAspectRatio: aspect => ({ aspect }),
    chromium: { launch: async () => browser },
    validateHtmlInBrowser: async (file, ws, actualBrowser, viewport) => {
      calls.validate.push({ file, ws, actualBrowser, viewport });
      return fs.readFileSync(path.join(ws, file), "utf8").includes("INVALID") ? "validation failed: bad contract" : "validation passed";
    },
  };
  const jobs = new JobQueue();
  const studio = new Studio({
    library, jobs, newId: prefix => prefix + ++seq,
    tts: { fileFor: key => path.join(root, key + ".wav") },
    exportsDir: path.join(root, "out"), appDir: root,
    lecturegen: async () => lg,
    resolveBeats: async args => {
      calls.resolve.push(args);
      fs.writeFileSync(path.join(root, "audio1.wav"), Buffer.alloc(100));
      return [{ text: "hello", audio: "audio1", dur: 2 }];
    },
    exporters: {
      mp4: async (lec, opts) => {
        calls.export.push({ lec, opts });
        const output = path.join(opts.outDir, "video.mp4");
        fs.writeFileSync(output, "exported video");
        return output;
      },
      safeName: title => title.replace(/[^a-z0-9]/gi, "_"),
      captions: (_lec, format) => `captions:${format}`,
    },
    captureFrame: async (_lec, time, opts) => { calls.capture = { time, opts }; return Buffer.from("png"); },
  });
  return { studio, calls, root, jobs, library, lg };
}

test("cancelling a queued preparation releases its project while another project's render continues", async t => {
  const { studio, jobs } = fixture(t);
  const a = await studio.createProject({ title: "A", scenes: [scene("A")] });
  const b = await studio.createProject({ title: "B", scenes: [scene("B")] });
  let release;
  jobs.submit({ kind: "render", projectId: a.id }, () => new Promise(resolve => { release = resolve; }));
  await Promise.resolve();
  const queued = studio.prepare(b.id);
  assert.throws(() => studio.writeScene(b.id, 1, scene("Edited")), /unfinished/);
  jobs.cancel(queued.jobId);
  assert.doesNotThrow(() => studio.writeScene(b.id, 1, scene("Edited")));
  release();
  await jobs.tail;
});

test("late render cancellation removes the completed file before publishing it to the library", async t => {
  const { studio, jobs, library } = fixture(t);
  const project = await studio.createProject({ title: "Cancelled export", scenes: [scene("One")] });
  let output;
  studio.exporters.mp4 = async (_lec, opts) => {
    output = path.join(opts.outDir, "late.mp4");
    fs.writeFileSync(output, "finished encoder output");
    jobs.cancel(jobs.list().find(j => j.projectId === project.id && j.kind === "render").jobId);
    return output;
  };
  const job = studio.render(project.id);
  const result = await jobs.wait(job.jobId, 1000);
  assert.equal(result.state, "cancelled");
  assert.equal(fs.existsSync(output), false);
  assert.deepEqual(library.get(project.id).renders || [], []);
});

test("project theme IDs are stored canonically for stage rendering", async t => {
  const { studio, library } = fixture(t);
  const project = await studio.createProject({ title: "Themes", theme: "Default" });
  assert.equal(project.theme, "default");
  studio.updateProject(project.id, { theme: "THIN-LINE" });
  assert.equal(library.get(project.id).theme, "thin-line");
  studio.updateProject(project.id, { theme: "AUTO" });
  assert.equal(library.get(project.id).theme, "auto");
});

test("studio reuses contract validation, immutable scene snapshots, narration and MP4 exporter", async t => {
  const { studio, calls, jobs, library } = fixture(t);
  const project = await studio.createProject({ title: "Example", scenes: [scene("One")] });
  assert.equal(project.status, "draft");
  assert.equal(project.readyToRender, false);
  assert.equal(studio.listProjects()[0].createdBy, "mcp");
  const checked = await studio.validate(project.id);
  assert.equal(checked.ok, true);
  assert.match(calls.validate[0].file, /^\.playback-index1-[a-f0-9]+\.html$/);
  assert.deepEqual(calls.validate[0].viewport, { aspect: "16:9" });
  const prepared = studio.prepare(project.id, { voiceEngine: "system", speed: 1.2 });
  const result = await jobs.wait(prepared.jobId, 1000);
  assert.equal(result.state, "succeeded");
  assert.equal(result.result.duration, 2);
  assert.equal(calls.resolve[0].voiceEngine, "system");
  assert.equal(calls.resolve[0].speed, 1.2);
  assert.equal(calls.resolve[0].sourceFile, "index1.html");
  assert.match(calls.resolve[0].file, /^\.playback-/);
  assert.equal(studio.project(project.id).readyToRender, true);
  const rendered = studio.render(project.id, { voiceEngine: "system", speed: 1.2, fps: 24, captions: true, height: 720 });
  const done = await jobs.wait(rendered.jobId, 1000);
  assert.equal(done.state, "succeeded");
  assert.equal(done.result.bytes, 14);
  assert.equal(done.result.file, library.get(project.id).renders[0]);
  assert.equal(calls.resolve.length, 1, "unchanged scenes reuse narration");
  assert.equal(calls.export[0].opts.fps, 24);
  assert.equal(calls.export[0].opts.captionsOn, true);
  assert.equal(calls.export[0].opts.projectDir, project.workspace);
  assert.equal(calls.close, 3);
  studio.writeScene(project.id, 1, scene("Edited"));
  assert.equal(studio.project(project.id).readyToRender, false);
  const previous = studio.previewFrame(project.id, { time: 999 });
  const frame = await previous;
  assert.match(frame.content[1].text, /Not prepared yet/);
  assert.equal(calls.capture.time, 1.99);
});

test("validation failures block incomplete exports unless partial output is explicitly selected", async t => {
  const { studio, jobs, calls } = fixture(t);
  const project = await studio.createProject({ title: "Partial", scenes: [scene("Valid"), scene("INVALID")] });
  const validation = await studio.validate(project.id);
  assert.equal(validation.failed, 1);
  const render = studio.render(project.id);
  const failed = await jobs.wait(render.jobId, 1000);
  assert.equal(failed.state, "failed");
  assert.equal(failed.error.details.failures[0].scene, 2);
  assert.equal(calls.export.length, 0);
  const partial = studio.render(project.id, { allowPartial: true });
  const done = await jobs.wait(partial.jobId, 1000);
  assert.equal(done.state, "succeeded");
  assert.equal(done.result.scenes, 1);
  assert.equal(done.result.skippedScenes[0].scene, 2);
  assert.equal(calls.export.length, 1);
});

test("empty preparation and missing exporter output become failed jobs with actionable errors", async t => {
  const { studio, jobs } = fixture(t);
  const project = await studio.createProject({ title: "Bad", scenes: [scene("INVALID")] });
  const prepare = studio.prepare(project.id);
  const failed = await jobs.wait(prepare.jobId, 1000);
  assert.equal(failed.state, "failed");
  assert.equal(failed.error.details.failures[0].stage, "validation");
  studio.writeScene(project.id, 1, scene("Fixed"));
  studio.exporters.mp4 = async () => path.join(project.workspace, "missing.mp4");
  const render = studio.render(project.id);
  const missing = await jobs.wait(render.jobId, 1000);
  assert.equal(missing.state, "failed");
  assert.match(missing.error.message, /ENOENT/);
});

test("project editing rejects gaps and traversal; assets and caption outputs use project paths", async t => {
  const { studio, root, jobs } = fixture(t);
  const project = await studio.createProject({ title: "Files", scenes: [scene("One"), scene("Two")] });
  assert.throws(() => studio.writeScene(project.id, 4, scene("Gap")), /gaps/);
  assert.throws(() => studio.writeScene(project.id, 1, "<html>incomplete"), /complete document/);
  const asset = path.join(root, "pic.png");
  fs.writeFileSync(asset, "image");
  assert.throws(() => studio.importAsset(project.id, { source: asset, name: "../escape.png" }), /usable file name/);
  assert.equal(studio.importAsset(project.id, { source: asset }).path, "media/pic.png");
  assert.throws(() => studio.updateProject(project.id, { music: "../../outside.mp3" }), /not found/);
  assert.throws(() => studio.render(project.id, { outputDir: "relative" }), /absolute/);
  assert.throws(() => studio.render(project.id, { format: "html" }), /format must be/);
  assert.throws(() => studio.render(project.id, { format: "contract" }), /format must be/);
  assert.equal(jobs.list().length, 0, "unsupported exports never start pipeline work");
  studio.deleteScene(project.id, 1);
  assert.match(studio.readScene(project.id, 1), /Two/);
  const captions = studio.render(project.id, { format: "srt" });
  const done = await jobs.wait(captions.jobId, 1000);
  assert.equal(done.state, "succeeded");
  assert.equal(fs.readFileSync(done.result.file, "utf8"), "captions:srt");
});

test("agent themes share the app store and built-in edits reset to their original", t => {
  const { studio, root } = fixture(t);
  setUserThemesDir(path.join(root, "themes"));
  t.after(() => setUserThemesDir(null));
  const saved = studio.saveTheme({ name: "Agent theme", instructions: "Use diagrams and large labels.", look: { background: "#123456" } });
  assert.equal(studio.theme(saved.id).look.background, "#123456");
  assert.match(studio.guide({ theme: saved.id }), /Use diagrams and large labels/);
  assert.equal(studio.deleteTheme(saved.id).deleted, true);
  assert.throws(() => studio.theme(saved.id), /Unknown theme/);
  const original = studio.theme("default");
  studio.saveTheme({ id: "default", name: "Edited default", instructions: "Agent override" });
  assert.match(studio.theme("default").authoringInstructions, /Agent override/);
  assert.equal(studio.deleteTheme("default").reset, true);
  assert.equal(studio.theme("default").authoringInstructions, original.authoringInstructions);
});

test("project edits are blocked while its own prepare or render job is unfinished", async t => {
  const { studio, jobs, root } = fixture(t);
  const project = await studio.createProject({ title: "Busy", scenes: [scene("One")] });
  let release;
  jobs.submit({ kind: "render", projectId: project.id }, () => new Promise(resolve => { release = resolve; }));
  const asset = path.join(root, "pic.png");
  fs.writeFileSync(asset, "image");
  assert.throws(() => studio.writeScene(project.id, 1, scene("Changed")), /unfinished render job/);
  assert.throws(() => studio.deleteScene(project.id, 1), /unfinished render job/);
  assert.throws(() => studio.updateProject(project.id, { title: "Changed" }), /unfinished render job/);
  assert.throws(() => studio.importAsset(project.id, { source: asset }), /unfinished render job/);
  await new Promise(resolve => setImmediate(resolve));
  assert.throws(() => studio.writeScene(project.id, 1, scene("Changed")), /unfinished render job/);
  const other = await studio.createProject({ title: "Other" });
  assert.doesNotThrow(() => studio.writeScene(other.id, 1, scene("Allowed")));
  release();
  await jobs.tail;
  assert.doesNotThrow(() => studio.writeScene(project.id, 1, scene("Now allowed")));
});

test("shared narration resolver passes the selected system voice to the TTS service", async t => {
  const { root } = fixture(t);
  const synthCalls = [];
  let pageClosed = false;
  const page = {
    addInitScript: async () => {},
    goto: async () => {},
    evaluate: async () => [{ id: "cue1", kind: "narration+visual", text: "A rectangle has four sides." }],
    close: async () => { pageClosed = true; },
  };
  const beats = await resolveBeats({
    lg: { normalizeTtsText: text => text },
    browser: { newPage: async () => page },
    workspaceDir: root, file: "index1.html", viewport: { width: 1920, height: 1080 },
    voiceEngine: "system", voice: "Microsoft David Desktop", speed: 1.1,
    tts: { synth: async (text, opts) => { synthCalls.push({ text, opts }); return { key: "selected-voice", dur: 2 }; } },
  });
  assert.equal(synthCalls.length, 1);
  assert.equal(synthCalls[0].opts.systemVoice, "Microsoft David Desktop");
  assert.equal(synthCalls[0].opts.engine, "system");
  assert.equal(synthCalls[0].opts.speed, 1.1);
  assert.equal(beats[0].audio, "selected-voice");
  assert.equal(pageClosed, true);
});

test("narration reuse tracks the effective app voice and speed defaults", async t => {
  const { studio, calls } = fixture(t);
  const settings = { voice: "af_heart", voiceSpeed: 1 };
  studio.tts.getSettings = () => settings;
  studio.tts.activeEngine = () => "kokoro";
  const project = await studio.createProject({ title: "Voice defaults", scenes: [scene("One")] });
  await studio.sync(project.id);
  assert.equal(calls.resolve[0].voice, "af_heart");
  assert.equal(calls.resolve[0].voiceEngine, "kokoro");
  const reused = await studio.sync(project.id);
  assert.equal(reused.reusedScenes, 1);
  assert.equal(calls.resolve.length, 1);
  settings.voice = "am_michael";
  const voiceChanged = await studio.sync(project.id);
  assert.equal(voiceChanged.reusedScenes, 0);
  assert.equal(calls.resolve[1].voice, "am_michael");
  settings.voiceSpeed = 1.2;
  await studio.sync(project.id);
  assert.equal(calls.resolve[2].speed, 1.2);
  assert.equal(calls.resolve.length, 3);
});
