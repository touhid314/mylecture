// MyLecture for agents: the operations behind the MCP tools.
//
// An outside agent authors the video itself (scene HTML under the HTML video
// contract); MyLecture does what it does for its own Create tab:
//   validate   the original contract validator (lecturegen validateHtmlInBrowser)
//   prepare    narration with MyLecture's voices (resolveBeats), scene timing
//   render     the same exporters as the app (MP4 frame capture + ffmpeg,
//              captions)
//   preview    a frame of the prepared video, drawn by the app's stage
//
// Projects are ordinary Create projects (library/<id>/, format lecturegen-1),
// so anything an agent makes opens in the app, and vice versa. Everything
// Electron-specific (stores, TTS, exporters, frame capture) is injected, so
// this module also runs under plain Node in tests.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { ToolError } from "./protocol.js";
import { lecturegen as loadLecturegen, resolveBeats as defaultResolveBeats, resolveStyleResource, lecturegenCatalog } from "../lecturegen/run.js";
import { indexFiles, sceneTitle, sceneRequirements, contractText, stageSize, MEDIA_RULES, bundledAssets } from "../lecturegen/agent-run.js";
import { getTheme, saveTheme, deleteTheme, themeInstructions } from "../lecturegen/themes.js";
import { writePlaybackSnapshot, isPlayableScene } from "../scene-readiness.js";
import "../../app/shared/timeline.js";

const TL = globalThis.MLTimeline;
export const ASPECTS = ["16:9", "9:16", "1:1"];
export const RENDER_FORMATS = ["mp4", "srt", "vtt"];
export const MAX_SCENES = 60;
const INDEX_RE = /^index(\d+)\.html$/i;
const ASSET_NAME = /^[\w][\w .()-]{0,100}\.[a-z0-9]{1,8}$/i;

export class Studio {
  constructor({
    library, newId, tts, jobs, exporters = {}, hydrate = (l) => l, captureFrame = null,
    exportsDir, appDir, lecturegen = loadLecturegen, resolveBeats = defaultResolveBeats, log = () => {},
  }) {
    Object.assign(this, { library, newId, tts, jobs, exporters, hydrate, captureFrame, exportsDir, appDir, lecturegen, resolveBeats, log });
  }

  // ---------- authoring knowledge ----------
  guide({ aspect = "16:9", theme = "", teachingStyle = "" } = {}) {
    checkAspect(aspect);
    const lines = [
      "# MyLecture authoring guide for agents",
      "",
      "MyLecture turns scene HTML that you write into a narrated video: it validates each scene against its HTML video contract, records the narration with its own voice, times the scenes to the audio, and renders MP4 (or other formats). You write the content and the visuals; MyLecture does narration, timing, playback and export. MyLecture does not write the video for you through these tools.",
      "",
      "## Workflow",
      "1. create_project (title, aspect, theme) -> projectId and its workspace folder.",
      "2. Write one complete HTML document per scene: write_scene (scene 1, 2, …), or write index1.html, index2.html, … straight into the workspace folder. Keep scenes numbered 1..N without gaps. Put images, video clips and music in media/ (import_asset copies a local file there) and reference them with relative paths.",
      "3. validate_project: fix every reported problem, then validate again.",
      "4. prepare_project (a job): narration is recorded and every scene is timed. Poll get_job until it finishes.",
      "5. preview_frame: look at the video at chosen moments; fix and prepare again as needed.",
      "6. render_video (a job): poll get_job; the result has the output file path.",
      "Unchanged scenes keep their narration, so preparing again after a small change is quick.",
      "",
      "## Settings",
      `- Aspect ratio: ${aspect} (stage ${stageSize(aspect)}). Allowed: ${ASPECTS.join(", ")}.`,
      "- Narration speed is about 150 spoken words per minute; one scene usually carries 1–4 narration cues.",
      "",
      ...sceneRequirements(aspect),
      "",
      ...MEDIA_RULES.slice(1).filter((l) => !/^- You have full tool access/.test(l)),
      "- Metadata: the project's metadata.json holds {\"title\", \"description\", \"music\"}; update_project edits it.",
    ];
    if (teachingStyle && !/^auto$/i.test(teachingStyle)) lines.push("", "## Teaching style", resolveStyleResource(teachingStyle, "teaching-styles"));
    if (theme && !/^auto$/i.test(theme)) {
      const text = themeInstructions(theme);
      if (!text) throw new ToolError(`Unknown theme "${theme}". Call list_themes for the available ids.`);
      lines.push("", `## Visual theme: ${theme}`, text);
    }
    lines.push("", "## HTML video contract", contractText());
    return lines.join("\n");
  }

  catalog() {
    const { themes, teachingStyles } = lecturegenCatalog();
    return { themes, teachingStyles, aspects: ASPECTS, renderFormats: RENDER_FORMATS };
  }

  theme(id) {
    const t = getTheme(id);
    if (!t) throw new ToolError(`Unknown theme "${id}". Call list_themes for the available ids.`);
    return { ...t, authoringInstructions: themeInstructions(t.id) };
  }

  saveTheme(input) {
    try {
      return saveTheme(input);
    } catch (e) {
      throw new ToolError(e.message);
    }
  }

  deleteTheme(id) {
    const t = getTheme(id);
    if (!t) throw new ToolError(`Unknown theme "${id}".`);
    if (t.builtin && !t.edited) throw new ToolError(`"${id}" is a built-in theme without edits; there is nothing to delete or reset.`);
    const r = deleteTheme(t.id);
    return r.restored ? { id: t.id, reset: true, theme: r.restored } : { id: t.id, deleted: true };
  }

  // ---------- projects ----------
  listProjects() {
    return this.library
      .list()
      .map((l) => this.library.get(l.id))
      .filter((l) => l && l.format === "lecturegen-1" && l.source === "ide")
      .map((l) => ({ id: l.id, title: l.title, aspect: l.aspect, theme: l.theme, status: l.status, scenes: (l.scenes || []).length, duration: round(l.duration), createdBy: l.createdBy || "app", updatedAt: l.updatedAt }));
  }

  async createProject({ title, description = "", aspect = "16:9", theme = "default", teachingStyle = "auto", scenes = [] }) {
    title = String(title || "").trim();
    if (!title) throw new ToolError("Give the project a title.");
    checkAspect(aspect);
    theme = canonicalTheme(theme);
    if (scenes.length > MAX_SCENES) throw new ToolError(`At most ${MAX_SCENES} scenes per project.`);
    const lec = {
      id: this.newId("lec-"),
      format: "lecturegen-1",
      title,
      question: title,
      mode: "video",
      aspect,
      theme,
      teachingStyle,
      length: null,
      source: "ide",
      createdBy: "mcp",
      status: "draft",
      createdAt: new Date().toISOString(),
      scenes: [],
    };
    const ws = this.library.dir(lec.id);
    fs.mkdirSync(path.join(ws, "media"), { recursive: true });
    writeJson(path.join(ws, "metadata.json"), { title, description: String(description || "") });
    scenes.forEach((html, i) => fs.writeFileSync(path.join(ws, `index${i + 1}.html`), checkHtml(html), "utf8"));
    this.library.save(lec);
    let assets = "";
    try {
      assets = bundledAssets(await this.lecturegen(), ws, (m) => this.log("warn", "mcp.assets", { message: m }));
    } catch {}
    return { ...this.project(lec.id), bundledAssets: assets || undefined, next: scenes.length ? "validate_project" : "write_scene" };
  }

  mustGet(id) {
    let lec;
    try {
      lec = this.library.get(id);
    } catch {
      lec = null;
    }
    if (!lec || lec.format !== "lecturegen-1") throw new ToolError(`Project "${id}" not found. Call list_projects for the available ids.`);
    return lec;
  }

  project(id) {
    const lec = this.mustGet(id);
    const ws = this.library.dir(id);
    const prepared = new Map((lec.scenes || []).map((s) => [s.file, s]));
    const tl = TL.build(lec.scenes || []);
    const files = indexFiles(ws);
    const meta = readJson(path.join(ws, "metadata.json")) || {};
    return {
      id: lec.id,
      title: meta.title || lec.title,
      description: meta.description || "",
      music: meta.music || null,
      aspect: lec.aspect,
      stage: stageSize(lec.aspect),
      theme: lec.theme,
      status: lec.status,
      workspace: ws,
      duration: round(lec.duration),
      scenes: files.map((file, i) => {
        const sc = prepared.get(file);
        const current = sc && isCurrent(ws, sc);
        const at = sc ? (lec.scenes || []).indexOf(sc) : -1;
        return {
          scene: i + 1,
          file,
          prepared: !!current,
          ...(sc ? { title: sc.title, start: round(tl.scenes[at]?.start), duration: round(tl.scenes[at]?.dur), cues: sc.beats.length } : {}),
          ...(sc && !current ? { note: "Changed since it was last prepared." } : {}),
        };
      }),
      media: listDir(path.join(ws, "media")),
      renders: (lec.renders || []).filter((f) => fs.existsSync(f)),
      readyToRender: files.length > 0 && files.every((f) => prepared.has(f) && isCurrent(ws, prepared.get(f))) && lec.status === "ready",
    };
  }

  updateProject(id, { title, description, theme, music }) {
    this.assertEditable(id);
    const lec = this.mustGet(id);
    const ws = this.library.dir(id);
    const metaFile = path.join(ws, "metadata.json");
    const meta = readJson(metaFile) || {};
    if (title !== undefined) {
      if (!String(title).trim()) throw new ToolError("The title cannot be empty.");
      meta.title = lec.title = String(title).trim();
    }
    if (description !== undefined) meta.description = String(description);
    if (theme !== undefined) {
      lec.theme = canonicalTheme(theme);
    }
    if (music !== undefined) {
      if (music === "" || music === null) delete meta.music;
      else {
        const rel = String(music).replace(/\\/g, "/");
        const abs = insideWorkspace(ws, rel);
        if (!abs || !fs.existsSync(abs)) throw new ToolError(`Music file "${music}" was not found in the project folder. Import it first with import_asset.`);
        meta.music = rel;
      }
    }
    writeJson(metaFile, meta);
    this.library.save(lec);
    return this.project(id);
  }

  readScene(id, scene) {
    this.mustGet(id);
    const file = path.join(this.library.dir(id), `index${scene}.html`);
    if (!fs.existsSync(file)) throw new ToolError(`Scene ${scene} does not exist.`);
    return fs.readFileSync(file, "utf8");
  }

  writeScene(id, scene, html) {
    this.assertEditable(id);
    const lec = this.mustGet(id);
    const ws = this.library.dir(id);
    const count = indexFiles(ws).length;
    if (scene > count + 1) throw new ToolError(`Scene numbers must not leave gaps: this project has ${count} scene(s), so write scene ${count + 1} next.`);
    if (scene > MAX_SCENES) throw new ToolError(`At most ${MAX_SCENES} scenes per project.`);
    fs.writeFileSync(path.join(ws, `index${scene}.html`), checkHtml(html), "utf8");
    if (lec.status === "ready") {
      lec.status = "draft";
      this.library.save(lec);
    }
    return { projectId: id, scene, file: `index${scene}.html`, path: path.join(ws, `index${scene}.html`), scenes: indexFiles(ws).length, next: "validate_project" };
  }

  // Removes a scene and renumbers the ones after it, keeping 1..N.
  deleteScene(id, scene) {
    this.assertEditable(id);
    const lec = this.mustGet(id);
    const ws = this.library.dir(id);
    const files = indexFiles(ws);
    if (scene < 1 || scene > files.length) throw new ToolError(`Scene ${scene} does not exist.`);
    fs.rmSync(path.join(ws, `index${scene}.html`));
    for (let n = scene + 1; n <= files.length; n++) fs.renameSync(path.join(ws, `index${n}.html`), path.join(ws, `index${n - 1}.html`));
    // Scene records follow their files; prepare re-checks them by content.
    lec.scenes = (lec.scenes || [])
      .filter((s) => s.file !== `index${scene}.html`)
      .map((s) => {
        const n = Number(String(s.file).match(INDEX_RE)?.[1]);
        return n > scene ? { ...s, id: `sc${n - 1}`, file: `index${n - 1}.html` } : s;
      });
    lec.status = "draft";
    this.library.save(lec);
    return { projectId: id, deleted: scene, scenes: indexFiles(ws).length };
  }

  importAsset(id, { source, name }) {
    this.assertEditable(id);
    this.mustGet(id);
    const src = path.resolve(String(source || ""));
    let st;
    try {
      st = fs.statSync(src);
    } catch {
      throw new ToolError(`Source file not found: ${source}`);
    }
    if (!st.isFile()) throw new ToolError(`Source is not a file: ${source}`);
    if (st.size > 500 * 1024 * 1024) throw new ToolError("The file is larger than 500 MB.");
    const base = String(name || path.basename(src)).trim();
    if (!ASSET_NAME.test(base) || base.includes("..")) throw new ToolError(`"${base}" is not a usable file name: use letters, digits, spaces, dots, dashes or underscores, with an extension.`);
    const dir = path.join(this.library.dir(id), "media");
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(src, path.join(dir, base));
    return { projectId: id, path: `media/${base}`, bytes: st.size, use: `Reference it from scene HTML as "media/${base}".` };
  }

  // ---------- validation (original contract validator) ----------
  assertEditable(id) {
    const busy = this.jobs.list().find((j) => j.projectId === id && ["queued", "running"].includes(j.state));
    if (busy) throw new ToolError(`Project has an unfinished ${busy.kind} job (${busy.jobId}). Wait for it to finish before editing.`);
  }

  async validate(id, { scenes } = {}) {
    const lec = this.mustGet(id);
    const ws = this.library.dir(id);
    const files = indexFiles(ws);
    if (!files.length) throw new ToolError("This project has no scenes yet. Write scene 1 with write_scene.");
    const wanted = scenes?.length ? scenes.map((n) => `index${n}.html`) : files;
    for (const f of wanted) if (!files.includes(f)) throw new ToolError(`Scene ${f.match(INDEX_RE)[1]} does not exist.`);
    const lg = await this.lecturegen();
    const viewport = lg.viewportForAspectRatio(lec.aspect || "16:9");
    const browser = await lg.chromium.launch();
    const results = [];
    try {
      for (const file of wanted) results.push({ scene: Number(file.match(INDEX_RE)[1]), file, ...(await validateFile(lg, browser, ws, file, viewport)) });
    } finally {
      await browser.close();
    }
    const failed = results.filter((r) => !r.ok).length;
    return { projectId: id, ok: failed === 0, passed: results.length - failed, failed, results, next: failed ? "Fix the reported problems, then validate again." : "prepare_project" };
  }

  // ---------- prepare: validate + narrate every scene (a job) ----------
  async sync(id, { voiceEngine, voice, speed } = {}, ctx = {}) {
    const { signal, progress = () => {}, log = () => {} } = ctx;
    // Cache against effective settings, so changing the app's default voice
    // invalidates narration just like passing different explicit options.
    const settings = this.tts.getSettings?.() || {};
    voiceEngine ||= this.tts.activeEngine?.();
    voice ||= voiceEngine === "system" ? settings.systemVoice : voiceEngine === "omnivoice" ? settings.omnivoiceVoice : settings.voice;
    speed ||= settings.voiceSpeed || 1;
    const lec = this.mustGet(id);
    const ws = this.library.dir(id);
    const files = indexFiles(ws);
    if (!files.length) throw new ToolError("This project has no scenes yet. Write scene 1 with write_scene.");
    const lg = await this.lecturegen();
    const viewport = lg.viewportForAspectRatio(lec.aspect || "16:9");
    const voiceKey = JSON.stringify({ voiceEngine: voiceEngine || null, voice: voice || null, speed: speed || null });
    const sameVoice = (lec.mcpVoice || JSON.stringify({ voiceEngine: null, voice: null, speed: null })) === voiceKey;
    const prior = new Map((lec.scenes || []).map((s) => [s.file, s]));
    const scenes = [];
    const failures = [];
    let reused = 0;
    const browser = await lg.chromium.launch();
    try {
      for (const [i, file] of files.entries()) {
        signal?.throwIfAborted();
        const n = Number(file.match(INDEX_RE)[1]);
        const html = fs.readFileSync(path.join(ws, file), "utf8");
        const old = prior.get(file);
        if (sameVoice && old && isCurrent(ws, old) && this.playable(old)) {
          scenes.push(old);
          reused++;
          continue;
        }
        progress("validate", i / files.length, `Checking scene ${n}…`);
        const check = await validateFile(lg, browser, ws, file, viewport, html);
        if (!check.ok) {
          failures.push({ scene: n, file, stage: "validation", report: check.report });
          log(check.report);
          continue;
        }
        progress("narration", (i + 0.5) / files.length, `Recording narration for scene ${n}…`);
        try {
          const playbackFile = writePlaybackSnapshot(ws, file, html);
          const beats = await this.resolveBeats({ lg, browser, workspaceDir: ws, file: playbackFile, sourceFile: file, viewport, tts: this.tts, voiceEngine, voice, speed });
          scenes.push({ id: `sc${n}`, kind: "html", file, playbackFile, title: sceneTitle(html, n), beats, version: (old?.version || 0) + 1 });
          log(`Scene ${n}: ${beats.length} cue(s) narrated.`);
        } catch (e) {
          if (e?.aborted || signal?.aborted) throw e;
          failures.push({ scene: n, file, stage: "narration", report: String(e?.message || e) });
          log(`Scene ${n} narration failed: ${e?.message || e}`);
        }
      }
    } finally {
      await browser.close();
    }
    signal?.throwIfAborted();
    const fresh = this.mustGet(id);
    const meta = readJson(path.join(ws, "metadata.json")) || {};
    fresh.scenes = scenes;
    fresh.title = meta.title || fresh.title;
    fresh.duration = TL.build(scenes).total;
    fresh.status = failures.length ? (scenes.length ? "partial" : "failed") : "ready";
    fresh.mcpVoice = voiceKey;
    this.library.save(fresh);
    const tl = TL.build(scenes);
    return {
      projectId: id,
      status: fresh.status,
      duration: round(fresh.duration),
      scenes: scenes.map((s, i) => ({ scene: Number(s.file.match(INDEX_RE)[1]), title: s.title, start: round(tl.scenes[i].start), duration: round(tl.scenes[i].dur), cues: s.beats.length })),
      reusedScenes: reused,
      failures,
    };
  }

  playable(scene) {
    return isPlayableScene(scene, (key) => fs.existsSync(this.tts.fileFor(key)));
  }

  prepare(id, opts = {}) {
    this.mustGet(id);
    return this.jobs.submit({ kind: "prepare", projectId: id, params: opts }, async (ctx) => {
      const r = await this.sync(id, opts, ctx);
      if (!r.scenes.length) throw new ToolError("No scene could be prepared. Fix the failures and prepare again.", { failures: r.failures });
      return { ...r, next: r.failures.length ? "Fix the failed scenes, then prepare_project again." : "preview_frame or render_video" };
    });
  }

  // ---------- render (a job) ----------
  render(id, { format = "mp4", fps = 30, height, captions = false, watermark = true, outro = true, outputDir, allowPartial = false, voiceEngine, voice, speed } = {}) {
    this.mustGet(id);
    if (!RENDER_FORMATS.includes(format)) throw new ToolError(`format must be one of ${RENDER_FORMATS.join(", ")}.`);
    let outDir = this.exportsDir;
    if (outputDir) {
      if (!path.isAbsolute(outputDir)) throw new ToolError("outputDir must be an absolute path.");
      outDir = path.resolve(outputDir);
    }
    return this.jobs.submit({ kind: "render", projectId: id, params: { format, fps, height, captions, watermark, outro, outputDir: outDir } }, async (ctx) => {
      const { signal, progress } = ctx;
      const prep = await this.sync(id, { voiceEngine, voice, speed }, ctx);
      if (!prep.scenes.length) throw new ToolError("No scene passed validation and narration, so there is nothing to render.", { failures: prep.failures });
      if (prep.failures.length && !allowPartial) {
        throw new ToolError(`${prep.failures.length} scene(s) failed and the video would be incomplete. Fix them, or render with allowPartial: true to skip them.`, { failures: prep.failures });
      }
      signal.throwIfAborted();
      const lec = this.hydrate(this.mustGet(id));
      if (lec.narrationPending) throw new ToolError("Some narration audio is missing. Run prepare_project again.");
      fs.mkdirSync(outDir, { recursive: true });
      const ttsFile = (key) => this.tts.fileFor(key);
      const projectDir = this.library.dir(id);
      let file;
      progress("render", 0, `Rendering ${format}…`);
      if (format === "mp4") {
        file = await this.exporters.mp4(lec, {
          ttsFile, outDir, projectDir, fps, captionsOn: !!captions, watermark: !!watermark, outro: !!outro, height, signal,
          onProgress: (p) => progress(p.phase === "done" ? "finishing" : "frames", p.progress, p.frames ? `Frame ${p.frame} of ${p.frames}` : undefined),
        });
      } else {
        file = uniquePath(outDir, this.exporters.safeName(lec.title), "." + format);
        fs.writeFileSync(file, this.exporters.captions(lec, format));
      }
      if (signal.aborted) {
        // Cancellation may arrive while the encoder finishes its final frames.
        // Do not keep an output that the job will report as cancelled.
        if (file) fs.rmSync(file, { force: true });
        signal.throwIfAborted();
      }
      if (format === "mp4") {
        const saved = this.mustGet(id);
        saved.renders = [...(saved.renders || []), file];
        this.library.save(saved);
      }
      const st = fs.statSync(file);
      return {
        projectId: id, format, file, bytes: st.isFile() ? st.size : undefined, directory: st.isDirectory() || undefined,
        duration: prep.duration, scenes: prep.scenes.length, skippedScenes: prep.failures,
      };
    });
  }

  // ---------- preview: one frame of the prepared video ----------
  async previewFrame(id, { time, scene, sceneTime = 0, width = 960, outputFile } = {}) {
    if (outputFile && !path.isAbsolute(outputFile)) throw new ToolError("outputFile must be an absolute path.");
    if (!this.captureFrame) throw new ToolError("Frame preview is not available in this process.");
    const raw = this.mustGet(id);
    const lec = this.hydrate(raw);
    if (!lec.scenes?.length || lec.narrationPending) throw new ToolError("Prepare the project first (prepare_project); previews show the prepared video.");
    const tl = TL.build(lec.scenes);
    let t = time ?? 0;
    if (scene != null) {
      const at = lec.scenes.findIndex((s) => s.file === `index${scene}.html`);
      if (at < 0) throw new ToolError(`Scene ${scene} is not prepared. Prepared scenes: ${lec.scenes.map((s) => s.file.match(INDEX_RE)[1]).join(", ")}.`);
      t = tl.scenes[at].start + Math.min(sceneTime, Math.max(0, tl.scenes[at].dur - 0.01));
    }
    t = Math.max(0, Math.min(t, Math.max(0, tl.total - 0.01)));
    const png = await this.captureFrame(lec, t, { width });
    const stale = indexFiles(this.library.dir(id)).filter((f) => {
      const sc = raw.scenes.find((s) => s.file === f);
      return !sc || !isCurrent(this.library.dir(id), sc);
    });
    const info = { projectId: id, time: round(t), duration: round(tl.total), ...(stale.length ? { note: `Not prepared yet (shows the last prepared version or nothing): ${stale.join(", ")}` } : {}) };
    if (outputFile) {
      if (!path.isAbsolute(outputFile)) throw new ToolError("outputFile must be an absolute path.");
      fs.mkdirSync(path.dirname(outputFile), { recursive: true });
      fs.writeFileSync(outputFile, png);
      info.file = outputFile;
    }
    return { content: [{ type: "image", data: png.toString("base64"), mimeType: "image/png" }, { type: "text", text: JSON.stringify(info, null, 2) }] };
  }
}

function canonicalTheme(value) {
  const id = String(value).trim();
  if (/^auto$/i.test(id)) return "auto";
  const theme = getTheme(id);
  if (!theme) throw new ToolError(`Unknown theme "${value}". Call list_themes for the available ids.`);
  return theme.id;
}

// ---------- helpers ----------
async function validateFile(lg, browser, ws, file, viewport, html = fs.readFileSync(path.join(ws, file), "utf8")) {
  if (!html.trim() || !/<\/html>\s*$/i.test(html.trim())) return { ok: false, report: `HTML contract validation failed for ${file}:\n - The file is incomplete (no closing </html>).` };
  const snapshot = writePlaybackSnapshot(ws, file, html);
  const report = String(await lg.validateHtmlInBrowser(snapshot, ws, browser, viewport)).replaceAll(snapshot, file);
  return { ok: report.includes("validation passed"), report };
}

// A prepared scene is current while its file still has the prepared content.
function isCurrent(ws, scene) {
  try {
    const html = fs.readFileSync(path.join(ws, scene.file), "utf8");
    return !!scene.playbackFile && writePlaybackSnapshotName(scene.file, html) === scene.playbackFile;
  } catch {
    return false;
  }
}
function writePlaybackSnapshotName(file, html) {
  return `.playback-${file.slice(0, -5)}-${createHash("sha256").update(html).digest("hex").slice(0, 24)}.html`;
}

function checkHtml(html) {
  if (typeof html !== "string" || !html.trim()) throw new ToolError("Scene HTML is empty.");
  if (html.length > 2_000_000) throw new ToolError("Scene HTML is larger than 2 MB; move media into media/ files.");
  if (!/<\/html>\s*$/i.test(html.trim())) throw new ToolError("Scene HTML must be a complete document ending with </html>.");
  return html;
}

function checkAspect(aspect) {
  if (!ASPECTS.includes(aspect)) throw new ToolError(`aspect must be one of ${ASPECTS.join(", ")}.`);
}

function insideWorkspace(ws, rel) {
  const root = path.resolve(ws);
  const abs = path.resolve(root, rel);
  return abs.startsWith(root + path.sep) ? abs : null;
}

function listDir(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => !f.startsWith(".")).map((f) => `media/${f}`);
  } catch {
    return [];
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
function writeJson(file, data) {
  fs.writeFileSync(file + ".tmp", JSON.stringify(data, null, 2) + "\n", "utf8");
  fs.renameSync(file + ".tmp", file);
}

function uniquePath(dir, base, ext) {
  let p = path.join(dir, base + ext);
  for (let i = 2; fs.existsSync(p); i++) p = path.join(dir, `${base} (${i})${ext}`);
  return p;
}

function round(v) {
  return Number.isFinite(v) ? Math.round(v * 100) / 100 : 0;
}
