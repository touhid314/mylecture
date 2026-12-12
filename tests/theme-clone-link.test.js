import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { cloneTheme, parseThemeReply } from "../electron/theme-clone.js";
import { videoLinks, ensureYtDlp, siteName } from "../electron/video-link.js";

const ffmpeg = createRequire(import.meta.url)("ffmpeg-static");
const THEME = '{"name":"Linked","description":"d","look":{"background":"#000000","text":"#ffffff","muted":"#888888","accents":["#ff0000","#00ff00","#0000ff"],"font":"Inter"},"instructions":"# Theme\\nx"}';
const video = (file) => {
  const r = spawnSync(ffmpeg, ["-hide_banner", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=10:duration=4", "-f", "lavfi", "-i", "sine=frequency=440:duration=4", "-shortest", "-pix_fmt", "yuv420p", file], { windowsHide: true });
  assert.equal(r.status, 0);
  return file;
};

test("links are found in the prompt, cleaned and limited to two", () => {
  assert.deepEqual(videoLinks("Clone https://www.instagram.com/reel/AbC123/?igsh=x, and make it lighter."), ["https://www.instagram.com/reel/AbC123/?igsh=x"]);
  assert.deepEqual(videoLinks("a https://youtu.be/1 b https://youtu.be/1 c https://vm.tiktok.com/Z/ d https://x.com/v"), ["https://youtu.be/1", "https://vm.tiktok.com/Z/"]);
  assert.deepEqual(videoLinks("no links here, ftp://x.y/z or javascript:alert(1)"), []);
  assert.equal(siteName("https://www.instagram.com/reel/1"), "instagram.com");
});

test("the video downloader is fetched once from yt-dlp's official release and reused", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-ytdlp-"));
  const urls = [];
  const download = async (url, file) => { urls.push(url); fs.writeFileSync(file, Buffer.alloc(2e6)); };
  const first = await ensureYtDlp({ toolsDir: dir, platform: "win32", download, find: () => null });
  const again = await ensureYtDlp({ toolsDir: dir, platform: "win32", download, find: () => null });
  assert.equal(first, again);
  assert.deepEqual(urls, ["https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"]);
  assert.equal(await ensureYtDlp({ toolsDir: fs.mkdtempSync(path.join(os.tmpdir(), "ml-ytdlp2-")), download, find: () => "C:/bin/yt-dlp.exe" }), "C:/bin/yt-dlp.exe");
});

test("a pasted link is downloaded, studied by the agent in its working folder, with the user's request", { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-clink-"));
  let call, downloaded;
  const draft = await cloneTheme({
    links: ["https://www.instagram.com/reel/AbC/"], request: "but with a white background", ffmpeg, agent: true, workDir: path.join(dir, "w"),
    getYtDlp: async () => "yt-dlp", transcribe: async () => "Short line. Another.",
    download: async ({ url, dir: d, index }) => { downloaded = url; return { file: video(path.join(d, `link-${index}.mp4`)), info: { title: "Why the sky is blue", uploader: "SomeCreator", description: "physics" } }; },
    generate: async (o) => { call = { ...o, inWorkspace: fs.readdirSync(o.workspace) }; o.onActivity?.({ type: "step", text: "ran ffmpeg" }); o.onDelta("I'll look closer at the frames first. {not json}\n" + THEME); return {}; },
  });
  assert.equal(downloaded, "https://www.instagram.com/reel/AbC/");
  assert.equal(draft.name, "Linked");
  assert.equal(draft.sources[0].link, "https://www.instagram.com/reel/AbC/");
  assert.ok(call.workspace, "agents get a working folder");
  assert.ok(call.inWorkspace.includes("link-1.mp4") && call.inWorkspace.includes("sheet-1.jpg") && call.inWorkspace.includes("transcript-1.txt"));
  assert.match(call.user, /THE USER'S REQUEST: but with a white background/);
  assert.match(call.user, /SOURCE: https:\/\/www\.instagram\.com\/reel\/AbC\//);
  assert.match(call.user, /never use this name/);
  assert.match(call.user, /WORKING AS AN AGENT/);
});

test("a link that can't be downloaded: agents try themselves; a plain API reply can't, so it fails clearly", { timeout: 60000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-clink2-"));
  const fail = async () => { throw new Error("instagram.com didn't let MyLecture download that video (it may be private or need you to sign in)."); };
  let prompt;
  const draft = await cloneTheme({ links: ["https://www.instagram.com/reel/Private/"], ffmpeg, agent: true, workDir: path.join(dir, "a"), getYtDlp: async () => "yt-dlp", download: fail,
    transcribe: async () => "", generate: async (o) => { prompt = o.user; o.onDelta(THEME); return {}; } });
  assert.match(prompt, /LINK THE APP COULDN'T DOWNLOAD/);
  assert.match(prompt, /Use your own tools/);
  assert.ok(draft.sources[0].failed);
  await assert.rejects(cloneTheme({ links: ["https://www.instagram.com/reel/Private/"], ffmpeg, agent: false, workDir: path.join(dir, "b"), getYtDlp: async () => "yt-dlp", download: fail,
    transcribe: async () => "", generate: async () => ({}) }), /private or need you to sign in/);
  await assert.rejects(cloneTheme({ ffmpeg, workDir: path.join(dir, "c"), generate: async () => ({}) }), /Paste a video link or attach a video/);
});

test("the theme JSON is found after an agent's running commentary", () => {
  assert.equal(parseThemeReply('Checking frames {"step": 1}... Done.\n' + THEME).name, "Linked");
});
