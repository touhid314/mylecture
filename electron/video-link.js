// Video links (Instagram, TikTok, YouTube, Facebook, X, direct .mp4…) for
// "clone a theme": yt-dlp, the standard open-source downloader, is fetched from
// its official GitHub release the first time it's needed (one file, ~20 MB)
// and kept in MyLecture's tools folder.
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { findExecutable } from "./engines/cli-util.js";
import { killTree } from "./engines/cli-util.js";
import { downloadFile } from "./components.js";

const RELEASE = "https://github.com/yt-dlp/yt-dlp/releases/latest/download/";
const ASSET = { win32: "yt-dlp.exe", darwin: "yt-dlp_macos", linux: "yt-dlp_linux" };
const MAX_LINKS = 2;

// -> the links in text (http/https only), at most two.
export function videoLinks(text) {
  const out = [];
  for (const m of String(text || "").matchAll(/https?:\/\/[^\s<>"'()]+/gi)) {
    const raw = m[0].replace(/[.,;:!?]+$/, "");
    try {
      const u = new URL(raw);
      if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) continue;
      if (!out.includes(u.href)) out.push(u.href);
    } catch {}
  }
  return out.slice(0, MAX_LINKS);
}

export const siteName = (url) => { try { return new URL(url).hostname.replace(/^www\.|^m\./, ""); } catch { return "the link"; } };

// The yt-dlp program: one already installed, else ours, downloaded on first use.
export async function ensureYtDlp({ toolsDir, platform = process.platform, signal, onProgress = () => {}, download = downloadFile, find = findExecutable }) {
  const own = path.join(toolsDir, "yt-dlp", platform === "win32" ? "yt-dlp.exe" : "yt-dlp");
  if (fs.existsSync(own) && fs.statSync(own).size > 1e6) return own;
  const system = find(["yt-dlp"]);
  if (system) return system;
  const asset = ASSET[platform];
  if (!asset) throw new Error("Downloading from links isn't supported on this system. Save the video and attach it instead.");
  fs.mkdirSync(path.dirname(own), { recursive: true });
  const part = own + ".part";
  onProgress({ step: "setup", message: "Getting the video downloader (one time, about 20 MB)…" });
  await download(RELEASE + asset, part, { signal, onProgress: (got, total) => total && onProgress({ step: "setup", message: `Getting the video downloader… ${Math.round((100 * got) / total)}%` }) });
  if (platform !== "win32") fs.chmodSync(part, 0o755);
  fs.renameSync(part, own);
  return own;
}

const friendlyError = (url, stderr) => {
  const site = siteName(url);
  if (/login|log in|sign in|cookies|private|registered users|age/i.test(stderr)) return `${site} didn't let MyLecture download that video (it may be private or need you to sign in). Save the video to your computer and attach it instead.`;
  if (/Unsupported URL|no video|is not a valid URL/i.test(stderr)) return `There's no video MyLecture can download at that ${site} link.`;
  if (/larger than max-filesize|File is larger/i.test(stderr)) return `That video is too large (over 400 MB). Try a shorter one.`;
  return `Couldn't download the video from ${site}. Check the link, or save the video and attach it instead.`;
};

// Downloads one link's video (720p at most) into dir. -> { file, info: { title, description, uploader, duration } }
export function downloadLinkVideo({ url, dir, ytdlp, ffmpeg, index = 1, signal }) {
  fs.mkdirSync(dir, { recursive: true });
  const base = path.join(dir, `link-${index}`);
  const record = base + ".final.jsonl";
  const args = [
    "--no-playlist", "--no-progress", "--no-warnings", "--restrict-filenames", "--no-mtime",
    "--max-filesize", "400M", "-f", "bv*[height<=720]+ba/b[height<=720]/bv*+ba/b", "--merge-output-format", "mp4",
    ...(ffmpeg ? ["--ffmpeg-location", ffmpeg] : []),
    "--write-info-json", "--print-to-file", "after_move:%(filepath)j", record,
    "-o", `${base.replace(/%/g, "%%")}.%(ext)s`, "--", url,
  ];
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    const p = spawn(ytdlp, args, { windowsHide: true });
    let err = "";
    p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    p.stdout.on("data", () => {});
    const stop = () => killTree(p);
    signal?.addEventListener("abort", stop, { once: true });
    const timer = setTimeout(stop, 10 * 60000);
    p.on("error", (e) => { clearTimeout(timer); reject(new Error(`Couldn't run the video downloader (${e.message}).`)); });
    p.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return reject(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
      let file;
      try {
        const lines = fs.readFileSync(record, "utf8").trim().split(/\r?\n/);
        if (lines.length === 1) file = JSON.parse(lines[0]);
        const relative = typeof file === "string" && path.relative(path.resolve(dir), path.resolve(file));
        if (!relative || relative.startsWith("..") || path.isAbsolute(relative) || !/\.(mp4|webm|mkv|mov|m4v)$/i.test(file) || !fs.statSync(file).size) file = null;
      } catch { file = null; }
      if (code !== 0 || !file) return reject(new Error(friendlyError(url, err)));
      let info = {};
      try {
        const j = JSON.parse(fs.readFileSync(`${base}.info.json`, "utf8"));
        info = { title: String(j.title || "").slice(0, 200), description: String(j.description || "").slice(0, 1500), uploader: String(j.uploader || j.channel || "").slice(0, 100), duration: Number(j.duration) || 0 };
      } catch {}
      resolve({ file, info });
    });
  });
}
