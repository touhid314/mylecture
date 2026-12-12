import { createServer } from "node:net";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer, serveStdio } from "./protocol.js";
import { APP_TOOL_NOTE } from "../app-tools.js";

let config = null;
export const appToolServer = () => config;

export async function startAppToolServer({ actions, directory, version, executable = process.execPath }) {
  fs.mkdirSync(directory, { recursive: true });
  const key = crypto.randomUUID();
  // Darwin's Unix socket paths must fit in sun_path. Application Support and
  // macOS's default temporary directory can both exceed that limit.
  const socketDirectory = process.platform === "win32" ? null : fs.mkdtempSync("/tmp/mylecture-tools-");
  const endpoint = socketDirectory ? path.join(socketDirectory, "app.sock") : `\\\\.\\pipe\\mylecture-tools-${key}`;
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const mcp = new McpServer({ name: "mylecture", version, instructions: APP_TOOL_NOTE, tools: actions.tools });
    void serveStdio(mcp, { input: socket, output: socket }).catch(() => socket.destroy());
  });
  const descriptor = path.join(directory, "app-tools.json");
  const stop = () => {
    for (const socket of sockets) socket.destroy();
    server.close(() => {
      if (socketDirectory) {
        try { fs.rmdirSync(socketDirectory); } catch {}
      }
    });
  };
  try {
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(endpoint, resolve); });
    if (socketDirectory) fs.chmodSync(endpoint, 0o600);
    fs.writeFileSync(descriptor, JSON.stringify({ endpoint }), { mode: 0o600 });
  } catch (error) {
    stop();
    throw error;
  }
  config = { command: executable, args: [fileURLToPath(new URL("./app-bridge.js", import.meta.url)), descriptor], env: { ELECTRON_RUN_AS_NODE: "1" } };
  return { close() { config = null; stop(); try { fs.unlinkSync(descriptor); } catch {} } };
}
