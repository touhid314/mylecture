// A small Model Context Protocol server: JSON-RPC 2.0 over stdio, one JSON
// message per line (the MCP stdio transport). It implements the parts of MCP
// MyLecture needs: initialize, ping, tools/list, tools/call, resources/list
// and resources/read. No SDK dependency, so it runs in the packaged app as is.
//
// Tools are { name, title, description, inputSchema, handler(args, extra) }.
// A handler returns any JSON value (sent as text + structuredContent) or an
// MCP result ({ content: [...] }) when it needs other content types (images).
// A thrown error becomes a tool result with isError: true, so the calling
// agent sees the message and can correct itself.
import { createConnection } from "node:net";
import { validateArgs } from "./schema.js";

export const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

export class ToolError extends Error {
  constructor(message, details) {
    super(message);
    this.name = "ToolError";
    if (details !== undefined) this.details = details;
  }
}

const RPC = { PARSE: -32700, INVALID_REQUEST: -32600, METHOD_NOT_FOUND: -32601, INVALID_PARAMS: -32602, INTERNAL: -32603 };

export class McpServer {
  constructor({ name, version, instructions = "", tools = [], resources = [], log = () => {} }) {
    this.info = { name, version };
    this.instructions = instructions;
    this.tools = new Map(tools.map((t) => [t.name, t]));
    this.resources = new Map(resources.map((r) => [r.uri, r]));
    this.log = log;
    this.protocolVersion = PROTOCOL_VERSIONS[0];
    this.initialized = false;
  }

  // -> response object, or null for notifications.
  async handle(message) {
    if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return error(message?.id ?? null, RPC.INVALID_REQUEST, "Invalid JSON-RPC request.");
    }
    const { id, method, params = {} } = message;
    const notification = id === undefined || id === null;
    try {
      const result = await this.dispatch(method, params);
      return notification ? null : { jsonrpc: "2.0", id, result };
    } catch (e) {
      if (notification) {
        this.log("warn", "mcp.notificationFailed", { method, error: String(e?.message || e) });
        return null;
      }
      return error(id, e.rpcCode || RPC.INTERNAL, String(e?.message || e));
    }
  }

  async dispatch(method, params) {
    switch (method) {
      case "initialize": {
        const asked = params?.protocolVersion;
        this.protocolVersion = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        return {
          protocolVersion: this.protocolVersion,
          capabilities: { tools: { listChanged: false }, resources: { listChanged: false, subscribe: false } },
          serverInfo: this.info,
          ...(this.instructions ? { instructions: this.instructions } : {}),
        };
      }
      case "notifications/initialized":
        this.initialized = true;
        return {};
      case "notifications/cancelled":
        return {};
      case "ping":
        return {};
      case "tools/list":
        return {
          tools: [...this.tools.values()].map(({ name, title, description, inputSchema, annotations }) => ({
            name, ...(title ? { title } : {}), description, inputSchema, ...(annotations ? { annotations } : {}),
          })),
        };
      case "tools/call":
        return this.callTool(params?.name, params?.arguments ?? {});
      case "resources/list":
        return { resources: [...this.resources.values()].map(({ uri, name, description, mimeType }) => ({ uri, name, description, mimeType })) };
      case "resources/templates/list":
        return { resourceTemplates: [] };
      case "resources/read": {
        const r = this.resources.get(params?.uri);
        if (!r) throw rpcError(RPC.INVALID_PARAMS, `Unknown resource: ${params?.uri}`);
        return { contents: [{ uri: r.uri, mimeType: r.mimeType || "text/markdown", text: await r.read() }] };
      }
      case "prompts/list":
        return { prompts: [] };
      default:
        throw rpcError(RPC.METHOD_NOT_FOUND, `Method not found: ${method}`);
    }
  }

  async callTool(name, args) {
    const tool = this.tools.get(name);
    if (!tool) throw rpcError(RPC.INVALID_PARAMS, `Unknown tool: ${name}`);
    const started = Date.now();
    try {
      const problems = validateArgs(tool.inputSchema, args);
      if (problems.length) throw new ToolError(`Invalid arguments for ${name}: ${problems.join("; ")}`);
      const value = await tool.handler(args);
      this.log("info", "mcp.tool", { tool: name, durationMs: Date.now() - started });
      if (value && typeof value === "object" && Array.isArray(value.content)) return value;
      return toolResult(value, this.protocolVersion);
    } catch (e) {
      this.log("warn", "mcp.toolFailed", { tool: name, durationMs: Date.now() - started, error: String(e?.message || e) });
      const text = String(e?.message || e) + (e?.details !== undefined ? `\n${JSON.stringify(e.details, null, 2)}` : "");
      return { content: [{ type: "text", text }], isError: true };
    }
  }
}

export function toolResult(value, protocolVersion = PROTOCOL_VERSIONS[0]) {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2);
  const structured = value && typeof value === "object" && !Array.isArray(value) && protocolVersion >= "2025-06-18";
  return { content: [{ type: "text", text }], ...(structured ? { structuredContent: value } : {}) };
}

function rpcError(code, message) {
  return Object.assign(new Error(message), { rpcCode: code });
}
function error(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

// The launcher marks the end of the client's input with this line (an EOT
// character, never valid JSON) instead of half-closing the socket: Windows
// named pipes cannot half-close, ending one side tears down both directions.
export const INPUT_END_LINE = "\u0004";

// Connects to the launcher's private socket. allowHalfOpen keeps our write
// side open if the peer half-closes (Unix sockets), so responses to requests
// still in flight are delivered before we end the connection ourselves.
export function connectIpc(path) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path, allowHalfOpen: true });
    const fail = (e) => { socket.destroy(); reject(e); };
    socket.once("error", fail);
    socket.once("connect", () => { socket.removeListener("error", fail); resolve(socket); });
  });
}

// Newline-delimited JSON over a pair of streams. Requests are handled
// concurrently (a long tools/call does not block ping); responses are written
// whole, one per line.
//
// Settles once the client is done:
// - input ends (EOF, half-close or an INPUT_END_LINE): onInputEnd() runs, then
//   responses to requests still in flight are written (waiting at most drainMs) before it resolves.
//   The caller ends the output afterwards.
// - input or output closes without EOF, or a shared socket closes (disconnect):
//   resolves at once; there is nobody to answer.
// - input or output errors: rejects (after EOF it is logged and resolves).
export function serveStdio(server, { input = process.stdin, output = process.stdout, onInputEnd, drainMs = 60000 } = {}) {
  let buffer = "";
  let ended = false;
  const pending = new Set();
  const write = (obj) => {
    if (obj && output.writable && !output.destroyed && !output.writableEnded) output.write(JSON.stringify(obj) + "\n");
  };
  const onLine = (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return write(error(null, RPC.PARSE, "Parse error: each line must be one JSON-RPC message."));
    }
    // Batches (2025-03-26) are answered element by element.
    const items = Array.isArray(msg) ? msg : [msg];
    for (const m of items) {
      const p = server.handle(m).then(write, (e) => write(error(m?.id ?? null, RPC.INTERNAL, String(e?.message || e))));
      pending.add(p);
      p.finally(() => pending.delete(p));
    }
  };
  input.setEncoding?.("utf8");
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer;
    const bound = [];
    const on = (stream, event, fn) => { stream.on(event, fn); bound.push([stream, event, fn]); };
    const settle = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const [stream, event, fn] of bound) stream.removeListener(event, fn);
      // A late error on a stream we no longer serve must not crash the process.
      input.on("error", ignore);
      output.on("error", ignore);
      if (err) reject(err);
      else resolve();
    };
    on(input, "data", (chunk) => {
      if (ended) return;
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).replace(/\r$/, "");
        buffer = buffer.slice(nl + 1);
        if (line === INPUT_END_LINE) {
          buffer = "";
          return endInput();
        }
        onLine(line);
      }
    });
    const endInput = () => {
      if (ended) return;
      ended = true;
      if (buffer.trim()) onLine(buffer);
      buffer = "";
      try {
        onInputEnd?.();
      } catch (e) {
        server.log("warn", "mcp.inputEndFailed", { error: String(e?.message || e) });
      }
      timer = setTimeout(() => {
        server.log("warn", "mcp.drainTimeout", { pending: pending.size });
        settle();
      }, drainMs);
      Promise.allSettled([...pending]).then(() => settle());
    };
    on(input, "end", endInput);
    on(input, "close", () => { if (!ended || output === input) settle(); });
    // After EOF the client has said goodbye; failing to deliver the last
    // responses (it hung up early) is a disconnect, not a server failure.
    const failed = (e) => {
      if (!ended) return settle(e);
      server.log("warn", "mcp.disconnected", { error: String(e?.message || e) });
      settle();
    };
    on(input, "error", failed);
    if (output !== input) {
      on(output, "close", () => settle());
      on(output, "error", failed);
    }
  });
}

function ignore() {}
