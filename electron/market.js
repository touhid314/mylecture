// Community theme marketplace: browse, install and share themes through
// MyLecture's server (services/mylecture-server/src/market.js).
const friendly = {
  network: "Couldn't reach MyLecture's server. Check your internet connection and try again.",
  server: "The community themes aren't available right now. Please try again later.",
};

export function createMarketClient({ base, version, fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
  async function call(method, path = "", { body, headers = {} } = {}) {
    if (!base) throw new Error("Community themes aren't available in this build.");
    let response;
    try {
      response = await fetchImpl(base.replace(/\/+$/, "") + path, {
        method, headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers },
        body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs), redirect: "error", credentials: "omit",
      });
    } catch { throw new Error(friendly.network); }
    let data = null;
    try { data = await response.json(); } catch {}
    if (!response.ok) throw new Error(response.status >= 500 ? friendly.server : data?.error || friendly.server);
    return data;
  }
  return {
    list: () => call("GET"),
    get: (id) => call("GET", `/${encodeURIComponent(id)}`),
    install: (id) => call("POST", `/${encodeURIComponent(id)}/install`).catch(() => null),
    report: (id) => call("POST", `/${encodeURIComponent(id)}/report`),
    share: (theme, author) => call("POST", "", { body: {
      schema: 1, name: theme.name, description: theme.description || "", author: String(author || "").trim().slice(0, 40),
      look: theme.look, instructions: theme.instructions, version,
    } }),
    remove: (id, ownerToken) => call("DELETE", `/${encodeURIComponent(id)}`, { headers: { "x-owner-token": ownerToken } }),
  };
}
