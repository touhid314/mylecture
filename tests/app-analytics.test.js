import test from "node:test";
import assert from "node:assert/strict";
import { createAppAnalytics } from "../electron/analytics.js";
import { analyticsPayload } from "../app/shared/analytics-schema.js";

test("app analytics requires consent, configured HTTPS and a production run", async () => {
  for (const options of [{ enabled: () => false }, { suppressed: true }, { endpoint: "http://example.test/events" }, { endpoint: "" }]) {
    let calls = 0;
    const a = createAppAnalytics({ endpoint: "https://stats.example.test/events", version: "2.0.4", enabled: () => true, fetchImpl: async () => { calls++; return { ok: true }; }, ...options });
    assert.equal(await a.track("app_open"), false);
    assert.equal(calls, 0);
  }
});

test("only fixed milestones cross the wire; sessions rotate without disk persistence", async () => {
  const payloads = [];
  const a = createAppAnalytics({ endpoint: "https://stats.example.test/events", version: "2.0.4", enabled: () => true, fetchImpl: async (_url, init) => { payloads.push(JSON.parse(init.body)); return { ok: true }; } });
  assert.equal(await a.track("screen_view", { screen: "study", prompt: "PRIVATE", email: "private@example.test" }), true);
  assert.equal(await a.track("secret_event", { prompt: "PRIVATE" }), false);
  assert.equal(await a.track("screen_view", { screen: "private-project" }), false);
  await a.track("export_completed", { file: "PRIVATE" });
  assert.deepEqual(payloads[0].event, { name: "screen_view", params: { screen: "study" } });
  assert.equal(payloads[0].session, payloads[1].session);
  a.stop();
  await a.track("app_open");
  assert.notEqual(payloads[0].session, payloads[2].session);
  assert(!JSON.stringify(payloads).includes("PRIVATE"));
});

test("disable cancels in-flight requests and offline analytics never rejects", async () => {
  let enabled = true;
  const a = createAppAnalytics({ endpoint: "https://stats.example.test/events", version: "2.0.4", enabled: () => enabled, fetchImpl: (_url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")))) });
  const pending = a.track("app_open");
  enabled = false;
  a.stop();
  assert.equal(await pending, false);
  assert.equal(await a.track("app_open"), false);
});

test("closing reports how long the app was open and focused, and nothing else", async () => {
  const { createSessionClock } = await import("../electron/analytics.js");
  let t = 1_000_000;
  const clock = createSessionClock({ now: () => t });
  clock.focus(); t += 60_000; clock.blur(); t += 30_000; clock.focus(); t += 10_400;
  assert.deepEqual(clock.summary(), { session_seconds: 100, active_seconds: 70 });
  const data = (event) => ({ schema: 1, session: "b".repeat(32), version: "2.0.5", platform: "win32", event });
  assert.deepEqual(analyticsPayload(data({ name: "app_close", params: { session_seconds: 100, active_seconds: 70, title: "PRIVATE" } })).event,
    { name: "app_close", params: { session_seconds: 100, active_seconds: 70 } });
  // Active time never exceeds open time; a day is the most either can say.
  assert.deepEqual(analyticsPayload(data({ name: "app_close", params: { session_seconds: 9e9, active_seconds: 9e9 } })).event.params, { session_seconds: 86400, active_seconds: 86400 });
  assert.equal(analyticsPayload(data({ name: "app_close", params: { session_seconds: "1" , active_seconds: 1 } })), null);
  assert.deepEqual(analyticsPayload(data({ name: "feedback_sent", params: { kind: "bug", rating: 4, message: "PRIVATE" } })).event.params, { kind: "bug", rating: 4 });
  assert.equal(analyticsPayload(data({ name: "feedback_sent", params: { kind: "PRIVATE" } })), null);
  assert.deepEqual(analyticsPayload(data({ name: "screen_view", params: { screen: "feedback" } })).event.params, { screen: "feedback" });


});

test("the app sends its close event before stopping analytics", async () => {
  const fs = await import("node:fs");
  const main = fs.readFileSync(new URL("../electron/main.js", import.meta.url), "utf8");
  const closed = main.slice(main.indexOf('app.on("window-all-closed"'), main.indexOf('async function runMcpMode'));
  assert.ok(closed.indexOf("sendClosePing()") < closed.indexOf("analytics.stop(); quitReady"));
  assert.match(main, /analytics\.track\("app_close", sessionClock\.summary\(\)\)/);
  assert.match(main, /setTimeout\(done, 1500\)/);
});
