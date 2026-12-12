// Only coarse product milestones are allowed onto the analytics wire: fixed
// event names, fixed choices and whole-number durations. Never user text.
export const APP_EVENTS = new Set([
  "app_open", "app_close", "screen_view", "study_turn_started", "study_turn_completed",
  "study_turn_failed", "study_turn_cancelled", "create_started", "create_completed",
  "create_failed", "create_cancelled", "export_started", "export_completed",
  "export_failed", "export_cancelled", "feedback_sent", "outro_removed",
  "theme_cloned", "theme_installed", "theme_shared",
]);
export const SCREENS = ["study", "create", "library", "settings", "feedback"];
export const FEEDBACK_KINDS = ["general", "bug", "idea"];
const DAY_SECONDS = 86400;

const seconds = (v, max = DAY_SECONDS) => (Number.isFinite(v) && v >= 0 ? Math.min(max, Math.round(v)) : null);

export function analyticsEvent(name, params = {}) {
  if (!APP_EVENTS.has(name)) return null;
  if (name === "screen_view") {
    if (!SCREENS.includes(params?.screen)) return null;
    return { name, params: { screen: params.screen } };
  }
  if (name === "app_close") {
    // How long the app was open (and focused) before it was closed.
    const open = seconds(params?.session_seconds), active = seconds(params?.active_seconds);
    if (open == null || active == null) return null;
    return { name, params: { session_seconds: open, active_seconds: Math.min(active, open) } };
  }
  if (name === "feedback_sent") {
    if (!FEEDBACK_KINDS.includes(params?.kind)) return null;
    const rating = Number.isInteger(params?.rating) && params.rating >= 1 && params.rating <= 5 ? params.rating : 0;
    return { name, params: { kind: params.kind, rating } };
  }
  return { name, params: {} };
}

export function analyticsPayload(data) {
  if (!data || data.schema !== 1 || typeof data.session !== "string" || !/^[a-f0-9]{32}$/.test(data.session)) return null;
  if (typeof data.version !== "string" || !/^[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}$/.test(data.version) || !["win32", "darwin", "linux"].includes(data.platform)) return null;
  const event = analyticsEvent(data.event?.name, data.event?.params);
  return event && { schema: 1, session: data.session, version: data.version, platform: data.platform, event };
}
