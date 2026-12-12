import crypto from "node:crypto";
import { analyticsEvent, analyticsPayload } from "../app/shared/analytics-schema.js";

// No disk queue, persistent identifier, user text, or provider credentials.
export function createAppAnalytics({ endpoint = "", version, platform = process.platform, enabled = () => false, suppressed = false, fetchImpl = globalThis.fetch, timeoutMs = 3000 } = {}) {
  let session;
  let count = 0;
  const pending = new Set();
  function stop() {
    for (const controller of pending) controller.abort();
    pending.clear();
    session = undefined;
    count = 0;
  }
  async function track(name, params) {
    try {
      if (suppressed || !enabled()) { stop(); return false; }
      const url = new URL(endpoint);
      if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return false;
      const event = analyticsEvent(name, params);
      if (!event || count >= 500 || pending.size >= 4) return false;
      session ||= crypto.randomBytes(16).toString("hex");
      const body = analyticsPayload({ schema: 1, session, version, platform, event });
      if (!body) return false;
      count++;
      const controller = new AbortController();
      pending.add(controller);
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await fetchImpl(url.href, {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
          signal: controller.signal, credentials: "omit", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
        });
        try { await response.body?.cancel(); } catch {}
        return response.ok;
      } finally { clearTimeout(timer); pending.delete(controller); }
    } catch { return false; }
  }
  return { track, stop };
}

// How long the app has been open, and focused, since launch. Kept in memory
// only; reported once, when the app closes (no periodic pings).
export function createSessionClock({ now = () => Date.now() } = {}) {
  const started = now();
  let active = 0, focusedAt = null;
  return {
    focus() { if (focusedAt == null) focusedAt = now(); },
    blur() { if (focusedAt != null) { active += now() - focusedAt; focusedAt = null; } },
    summary() {
      const t = now();
      return { session_seconds: Math.round((t - started) / 1000), active_seconds: Math.round((active + (focusedAt == null ? 0 : t - focusedAt)) / 1000) };
    },
  };
}
