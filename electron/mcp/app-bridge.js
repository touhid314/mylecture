// MCP stdio bridge to the *running* app. No second profile/store or AI starts.
import { createConnection } from "node:net";
import fs from "node:fs";
const { endpoint } = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const socket = createConnection(endpoint);
socket.on("connect", () => process.stdin.pipe(socket));
socket.pipe(process.stdout);
socket.on("error", error => { process.stderr.write(`MyLecture tools: ${error.message}\n`); process.exitCode = 1; });
socket.on("close", () => process.exit(process.exitCode || 0));
process.stdout.on("error", () => socket.destroy());
