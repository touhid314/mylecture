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
  const endpoint = process.platform === "win32" ? `\\\\.\\pipe\\mylecture-tools-${key}` : path.join(directory, `tools-${key}.sock`);
  const sockets = new Set();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const mcp = new McpServer({ name: "mylecture", version, instructions: APP_TOOL_NOTE, tools: actions.tools });
    void serveStdio(mcp, { input: socket, output: socket }).catch(() => socket.destroy());
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(endpoint, resolve); });
  if (process.platform !== "win32") fs.chmodSync(endpoint, 0o600);
  const descriptor = path.join(directory, "app-tools.json");
  fs.writeFileSync(descriptor, JSON.stringify({ endpoint }), { mode: 0o600 });
  config = { command: executable, args: [fileURLToPath(new URL("./app-bridge.js", import.meta.url)), descriptor], env: { ELECTRON_RUN_AS_NODE: "1" } };
  return { close() { config = null; for (const socket of sockets) socket.destroy(); server.close(); try { fs.unlinkSync(descriptor); } catch {} } };
}
