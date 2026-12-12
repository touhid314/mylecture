// MIT watch skill, pinned under vendor/watch. Uses its local evidence tools;
// the selected MyLecture engine remains the only AI involved.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import os from "node:os";
import { findExecutable, killTree } from "./engines/cli-util.js";
import { downloadLinkVideo } from "./video-link.js";

const bundled = fileURLToPath(new URL("./vendor/watch/", import.meta.url));

export function prepareWatchSkill(workDir) {
  const dir = path.join(workDir, "watch-skill");
  fs.cpSync(bundled, dir, { recursive: true });
  return dir;
}

export function watchPython(toolsDir) {
  const python = path.join(toolsDir, "hermes", "env", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  if (fs.existsSync(python)) return python;
  try {
    const root = path.join(toolsDir, "python");
    for (const name of fs.readdirSync(root).filter(n => n.startsWith("cpython-3.")).sort().reverse()) {
      const candidate = path.join(root, name, process.platform === "win32" ? "python.exe" : "bin/python3");
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch {}
  const root = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Programs", "Python");
  let common = [];
  try { common = fs.readdirSync(root).filter(n => /^Python3\d+$/.test(n)).sort().reverse().map(n => path.join(root, n)); } catch {}
  for (const dir of common) {
    const candidate = path.join(dir, "python.exe");
    if (fs.existsSync(candidate)) return candidate;
  }
  const system = findExecutable(["python", "python3"], common);
  // Windows Store aliases are launchers, not an installed interpreter.
  return system && !/WindowsApps[\\/]/i.test(system) ? system : null;
}

// Skill's captions-first downloader. No extra model, API keys, or setup wizard:
// MyLecture already supplies speech recognition and a selected AI account.
export async function downloadWithWatch(opts) {
  const { python, skillDir, signal, ytdlp, ffmpeg, dir, index = 1 } = opts;
  if (!python) return downloadLinkVideo(opts);
  const script = [
    "import sys,json",
    "from pathlib import Path",
    "sys.path.insert(0,sys.argv[1])",
    "from download import fetch_captions,download_url",
    "import download as watch_download",
    "original_common=watch_download._common",
    "watch_download._common=lambda directory,auth: original_common(directory,auth)+['--max-filesize','400M','--no-progress','--no-warnings','--ffmpeg-location',sys.argv[4]]",
    "from transcribe import parse_vtt,format_transcript",
    "work=Path(sys.argv[3])",
    "context=fetch_captions(sys.argv[2],work)",
    "result=download_url(sys.argv[2],work,context=context)",
    "captions=format_transcript(parse_vtt(result['subtitle_path'])) if result.get('subtitle_path') else ''",
    "print(json.dumps({'file':result['video_path'],'info':result['info'],'captions':captions,'captionTrack':result.get('caption_track')}))",
  ].join("\n");
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
    const child = spawn(python, ["-c", script, path.join(skillDir, "scripts"), opts.url, path.join(dir, `watch-${index}`), ffmpeg], {
      windowsHide: true,
      env: { ...process.env, PYTHONIOENCODING: "utf-8", PYTHONDONTWRITEBYTECODE: "1", PATH: [path.dirname(ytdlp), path.dirname(ffmpeg), process.env.PATH || ""].join(path.delimiter) },
    });
    let out = "", err = "";
    child.stdout.on("data", d => { out += d; });
    child.stderr.on("data", d => { err = (err + d).slice(-4000); });
    const stop = () => killTree(child);
    signal?.addEventListener("abort", stop, { once: true });
    child.on("error", reject);
    child.on("close", code => {
      signal?.removeEventListener("abort", stop);
      if (signal?.aborted) return reject(Object.assign(new Error("Cancelled"), { name: "AbortError" }));
      if (code !== 0) return reject(new Error(err.trim() || "The watch skill couldn't download this video. Attach the saved video instead."));
      try { resolve(JSON.parse(out)); } catch { reject(new Error("The watch skill didn't return readable video evidence.")); }
    });
  });
}
