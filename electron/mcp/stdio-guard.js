// In MCP mode stdout carries the protocol: anything else printed there would
// corrupt it, so console output goes to stderr (which MCP clients log).
export function protectStdout() {
  const toErr = (...args) => process.stderr.write(args.map((a) => (typeof a === "string" ? a : safeInspect(a))).join(" ") + "\n");
  console.log = toErr;
  console.info = toErr;
  console.debug = toErr;
}
function safeInspect(v) {
  try {
    return v instanceof Error ? v.stack || v.message : JSON.stringify(v);
  } catch {
    return String(v);
  }
}
