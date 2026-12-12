import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { cloneThemeFromVideos, parseThemeReply, narrationStats, validateCloneFiles, buildClonePrompt } from "../electron/theme-clone.js";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static");

function makeVideo(dir, name, { seconds = 6, audio = "sine" } = {}) {
  const file = path.join(dir, name);
  const a = audio === "sine" ? ["-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`] : audio === "silent" ? ["-f", "lavfi", "-i", `anullsrc=r=16000:cl=mono`, "-t", String(seconds)] : [];
  const r = spawnSync(ffmpeg, ["-hide_banner", "-y", "-f", "lavfi", "-i", `testsrc=size=640x360:rate=10:duration=${seconds}`, ...a, "-shortest", "-pix_fmt", "yuv420p", file], { windowsHide: true });
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}

test("a theme reply is parsed and sanitized; junk is refused", () => {
  const t = parseThemeReply('```json\n{"name":"  Neon   chalk talk that is far too long for a name ok","description":"Dark, neon","look":{"background":"#0A0A0A","text":"#fff","muted":"#9ca3af","accents":["#22d3ee","bad","#f472b6"],"font":"Poppins<script>"},"instructions":"# Theme\\r\\nNeon."}\n```');
  assert.equal(t.name.length <= 40, true);
  assert.equal(t.look.background, "#0a0a0a");
  assert.equal(t.look.text, "#f4f4f5"); // 3-digit hex is not accepted
  assert.deepEqual(t.look.accents, ["#22d3ee", "#facc15", "#f472b6"]);
  assert.equal(t.look.font, "Poppinsscript");
  assert.equal(t.instructions, "# Theme\nNeon.");
  assert.throws(() => parseThemeReply("Sorry, I can't."), /didn't return a theme/);
  assert.throws(() => parseThemeReply('{"name":"x","instructions":""}'), /didn't describe/);
});

test("narration pacing is measured from the transcript", () => {
  assert.deepEqual(narrationStats("One two three. Four five six!", 3), { words: 6, wpm: 120, wordsPerSentence: 3 });
  assert.equal(narrationStats("", 10).wpm, 0);
  assert.match(buildClonePrompt([{ duration: 30, transcript: "", audioSeconds: 30, stats: narrationStats("", 30) }]), /none detected/);
});

test("only one or two real video files are accepted", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-clone-v-"));
  const txt = path.join(dir, "notes.txt"); fs.writeFileSync(txt, "x");
  const v = path.join(dir, "a.mp4"); fs.writeFileSync(v, "x");
  assert.throws(() => validateCloneFiles([]), /Choose a video/);
  assert.throws(() => validateCloneFiles([txt]), /isn't a video/);
  assert.throws(() => validateCloneFiles([v, v + "2.mp4", v + "3.mp4"]), /one or two/);
  assert.throws(() => validateCloneFiles([path.join(dir, "missing.mp4")]), /can't be opened/);
  assert.deepEqual(validateCloneFiles([v, v]), [v]);
});

test("cloning looks at contact sheets and transcript chunks, then drafts a theme", { timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-clone-"));
  const one = makeVideo(dir, "one.mp4", { seconds: 40 });
  const two = makeVideo(dir, "two.mov", { seconds: 5, audio: "silent" });
  const chunks = [], progress = [];
  let call;
  const workDir = path.join(dir, "work");
  const draft = await cloneThemeFromVideos({
    files: [one, two], ffmpeg, workDir,
    transcribe: async (pcm) => { chunks.push(pcm.length / 16000); return "Here is the idea. Watch closely."; },
    generate: async (o) => {
      call = { ...o, sheets: o.images.map((i) => ({ exists: fs.existsSync(i.path), size: fs.statSync(i.path).size, mime: i.mime })) };
      o.onDelta('{"name":"Test pattern","description":"Bright bars","look":{"background":"#101010","text":"#ffffff","muted":"#999999","accents":["#ff0000","#00ff00","#0000ff"],"font":"Inter"},"instructions":"# Theme\\nBars.\\n# Narration style\\nShort."}');
      return { ok: true };
    },
    onProgress: (p) => progress.push(p.step),
  });
  assert.equal(draft.name, "Test pattern");
  assert.equal(draft.look.font, "Inter");
  assert.deepEqual(draft.sources.map((s) => [s.seconds, s.narration]), [[40, true], [5, false]]);
  // 40 s of narration in ~28 s pieces; the silent video skips the speech model.
  assert.deepEqual(chunks.map(Math.round), [28, 12]);
  assert.equal(call.sheets.length, 2);
  assert.ok(call.sheets.every((s) => s.exists && s.size > 5000 && s.mime === "image/jpeg"));
  assert.match(call.user, /VIDEO 1 of 2: 40 seconds/);
  assert.match(call.user, /words per minute/);
  assert.match(call.user, /VIDEO 2 of 2[\s\S]*none detected/);
  assert.match(call.system, /Never copy logos/);
  assert.deepEqual([...new Set(progress)], ["frames", "narration", "writing"]);
  assert.equal(fs.existsSync(workDir), false, "temporary frames are removed");
});

test("cloning can be cancelled and reports unreadable videos", { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-clone-c-"));
  const bad = path.join(dir, "broken.mp4"); fs.writeFileSync(bad, "not a video");
  await assert.rejects(cloneThemeFromVideos({ files: [bad], ffmpeg, workDir: path.join(dir, "w1"), transcribe: async () => "", generate: async () => ({}) }), /isn't a readable video/);
  const ok = makeVideo(dir, "ok.mp4", { seconds: 4 });
  const abort = new AbortController();
  await assert.rejects(cloneThemeFromVideos({ files: [ok], ffmpeg, workDir: path.join(dir, "w2"), signal: abort.signal, transcribe: async () => "", generate: async () => { abort.abort(); return {}; } }), { name: "AbortError" });
});

test("without speech recognition the theme is still drafted from the pictures", { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-clone-s-"));
  const v = makeVideo(dir, "v.mp4", { seconds: 5 });
  let prompt = "";
  const draft = await cloneThemeFromVideos({ files: [v], ffmpeg, workDir: path.join(dir, "w"),
    transcribe: async () => { throw new Error("Speech recognition couldn't load: fetch failed"); },
    generate: async (o) => { prompt = o.user; o.onDelta('{"name":"P","look":{},"instructions":"# Theme\nx"}'); return {}; } });
  assert.match(prompt, /speech recognition isn't available/);
  assert.equal(draft.sources[0].unheard, true);
});
