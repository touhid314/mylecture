// Runs the MyLecture MCP server inside the Electron main process
// (`MyLecture --mcp`, or `electron . --mcp` from source). The process has no
// window: scene validation, frame capture and MP4 export use the same
// offscreen windows the app's exporter uses, and narration uses the app's
// voice workers. It shares the user's MyLecture profile (projects, themes,
// voices, videos) with the app, but never reads or returns credentials.
import { BrowserWindow } from "electron";
import { McpServer, serveStdio, connectIpc } from "./protocol.js";
import { createTools, createResources, SERVER_INSTRUCTIONS } from "./tools.js";
import { Studio } from "./studio.js";
import { JobQueue } from "./jobs.js";

const SIZES = { "16:9": [1920, 1080], "9:16": [1080, 1920], "1:1": [1080, 1080] };

// One frame of a hydrated lecture at time t, drawn by the app's stage exactly
// as the MP4 exporter draws it. -> PNG buffer.
export async function captureFrame(lec, t, { width = 960 } = {}) {
  const [W, H] = SIZES[lec.aspect] || SIZES["16:9"];
  const win = new BrowserWindow({
    show: false, width: W, height: H, useContentSize: true, enableLargerThanScreen: true,
    webPreferences: { offscreen: true, backgroundThrottling: false, sandbox: true, contextIsolation: true },
  });
  win.setContentSize(W, H);
  win.webContents.setAudioMuted(true);
  try {
    await win.loadURL("mylecture://app/stage/stage.html?export=1");
    await win.webContents.executeJavaScript(`window.__ML.load(${JSON.stringify({ aspect: lec.aspect, theme: lec.theme, scenes: lec.scenes })}, {captions: false}); window.__ML.fonts && window.__ML.fonts()`);
    await win.webContents.executeJavaScript(`window.__ML.seek(${Number(t) || 0}).then(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))`);
    let img = await win.webContents.capturePage();
    const size = img.getSize();
    if (width && size.width !== width) img = img.resize({ width, height: Math.round((size.height * width) / size.width), quality: "good" });
    return img.toPNG();
  } finally {
    win.destroy();
  }
}

export async function startMcpServer({ version, lectures, newId, tts, paths, hydrate, exporters, appDir, log, onExit, appTools }) {
  const jobs = new JobQueue({ newId, log });
  const studio = new Studio({ library: lectures, newId, tts, jobs, exporters, hydrate, captureFrame, exportsDir: paths.exports, appDir, log });
  const server = new McpServer({
    name: "mylecture",
    version,
    instructions: SERVER_INSTRUCTIONS,
    tools: [...createTools(studio).filter(t => !appTools?.tools.some(a => a.name === t.name)), ...(appTools?.tools || [])],
    resources: createResources(studio),
    log,
  });
  log("info", "mcp.start", { version });
  const cancelAll = () => {
    for (const j of jobs.list()) if (j.state === "queued" || j.state === "running") jobs.cancel(j.jobId);
  };
  // The launcher (scripts/mcp.mjs) owns stdio and relays it over a private
  // socket; without it (e.g. a POSIX terminal) stdio is used directly.
  const socket = process.env.MYLECTURE_MCP_SOCKET ? await connectIpc(process.env.MYLECTURE_MCP_SOCKET) : null;
  socket?.on("error", (e) => log("warn", "mcp.socketError", { error: String(e?.message || e) }));
  try {
    await serveStdio(server, {
      ...(socket ? { input: socket, output: socket } : {}),
      // EOF means the client is done: stop outstanding jobs now so in-flight
      // get_job waits return promptly, then answer what is still pending.
      onInputEnd: () => {
        log("info", "mcp.inputEnded", { pendingJobs: jobs.busy() });
        cancelAll();
      },
    });
  } finally {
    log("info", "mcp.stop", { pendingJobs: jobs.busy() });
    // Flush our last responses and send EOF; the launcher waits for us to exit.
    if (socket && !socket.destroyed) socket.end();
    cancelAll();
    // Give cancelled exports a moment to remove their partial output.
    await bounded(jobs.tail, 5000);
    if (socket && !socket.destroyed) {
      await bounded(new Promise((r) => socket.once("close", r)), 2000);
      socket.destroy();
    }
  }
  onExit?.();
}

function bounded(promise, ms) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).catch(() => {}),
    new Promise((r) => { timer = setTimeout(r, ms); }),
  ]).finally(() => clearTimeout(timer));
}
