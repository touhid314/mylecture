import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { compareVersions, manifestVersion, updateMode, manualDownloadName, createUpdater, MAC_INSTALL_COMMAND, macUpdateCommand, GITHUB_LATEST_RELEASE } from "../electron/updater.js";

test("version comparison and manifest parsing", () => {
  assert.equal(compareVersions("0.2.0", "0.1.9"), 1);
  assert.equal(compareVersions("0.1.0", "0.1.0"), 0);
  assert.equal(compareVersions("0.1.10", "0.1.9"), 1);
  assert.equal(compareVersions("1.0.0", "1.0.0-beta.1"), 1);
  assert.equal(compareVersions("0.9.9", "1.0.0"), -1);
  assert.equal(manifestVersion("version: 0.2.0\nfiles:\n  - url: x.exe\n"), "0.2.0");
  assert.equal(manifestVersion("version: '1.0.0-beta.2'\n"), "1.0.0-beta.2");
  assert.equal(manifestVersion("<html>"), null);
});

test("update mode per install type", () => {
  assert.equal(updateMode({ isPackaged: false, platform: "win32" }), "off");
  assert.equal(updateMode({ isPackaged: true, platform: "win32", argv: ["--smoke-test"] }), "off");
  assert.equal(updateMode({ isPackaged: true, platform: "win32", argv: ["--dev"] }), "off");
  assert.equal(updateMode({ isPackaged: true, platform: "win32", env: { CI: "true" } }), "off");
  assert.equal(updateMode({ isPackaged: true, platform: "win32", windowsStore: true }), "store");
  assert.equal(updateMode({ isPackaged: true, platform: "win32", windowsStore: false }), "auto");
  assert.equal(updateMode({ isPackaged: true, platform: "win32" }), "auto");
  assert.equal(updateMode({ isPackaged: true, platform: "win32", env: { PORTABLE_EXECUTABLE_FILE: "C:\\x.exe" } }), "manual");
  assert.equal(updateMode({ isPackaged: true, platform: "darwin" }), "command");
  assert.equal(manualDownloadName({ version: "0.2.0", platform: "darwin", arch: "arm64" }), "MyLecture-0.2.0-mac-arm64.dmg");
  assert.equal(manualDownloadName({ version: "0.2.0", platform: "win32", arch: "x64" }), "MyLecture-0.2.0-win-x64-portable.exe");
});

test('Store builds check and download on startup without using the EXE feed, then update and restart', async () => {
  const actions = [];
  const identity = { status: 'available', family: 'mylecture.ai.MyLecture_xgg7y00ba1ts4', packageVersion: '0.1.0.0' };
  const t = harness({ windowsStore: true, feedUrl: '', storeUpdater: {
    check: async () => { actions.push('check'); return identity; },
    download: async () => { actions.push('download'); return { status: 'ready' }; },
    install: async info => { assert.deepEqual(info, identity); actions.push('install'); return { status: 'installed' }; },
  } });
  assert.equal((await t.updater.start()).status, 'ready');
  assert.equal(t.updater.state.mode, 'store');
  assert.deepEqual(actions, ['check', 'download']);
  assert.equal(t.fetched.length, 0);
  assert.equal(t.auto.feed, null);
  assert.equal((await t.updater.check()).status, 'ready');
  assert.deepEqual(actions, ['check', 'download'], 'no repeated download while ready');
  assert.deepEqual(await t.updater.install(), { ok: true });
  assert.deepEqual(actions, ['check', 'download', 'install']);
  assert.deepEqual(t.opened, ['quit'], 'never open Store or browser');
});

test('Store updates respect active work and preserve the app when installation fails', async () => {
  let installs = 0;
  const t = harness({ windowsStore: true, busy: true, storeUpdater: {
    check: async () => ({ status: 'available' }),
    download: async () => ({ status: 'ready' }),
    install: async () => { installs++; throw new Error('Windows could not install the update.'); },
  } });
  await t.updater.start();
  assert.deepEqual(await t.updater.install(), { busy: true });
  assert.equal(installs, 0);
  const r = await t.updater.install({ force: true });
  assert.equal(r.ok, false);
  assert.match(r.message, /could not install/);
  assert.deepEqual(t.opened, [], 'do not quit on failure');
  assert.equal(t.updater.state.status, 'available');
});

test('Store check failures are not reported as up to date, and can be retried', async () => {
  let checks = 0;
  const t = harness({ windowsStore: true, storeUpdater: {
    check: async () => { if (++checks === 1) throw Error('Offline'); return { status: 'latest' }; },
    download: async () => { throw Error('must not download'); },
  } });
  assert.equal((await t.updater.start()).status, 'error');
  assert.equal(t.updater.state.status, 'idle');
  assert.equal((await t.updater.check()).status, 'latest');
  assert.equal(t.fetched.length, 0);
});

test('Store allows the update action when Windows requires download consent; errors never become ready', async () => {
  for (const fails of [false, true]) {
    const t = harness({ windowsStore: true, storeUpdater: {
      check: async () => ({ status: 'available' }),
      download: async () => { if (fails) throw Error('Network failed'); return { status: 'available' }; },
    } });
    const r = await t.updater.start();
    assert.equal(r.status, fails ? 'error' : 'available');
    assert.equal(t.updater.state.status, fails ? 'idle' : 'available');
  }
});

function harness({ platform = "win32", env = {}, feedUrl = "https://u.example/updates", version = "0.1.0", busy = false, manifest = "version: 0.2.0\n", arch = "x64", release, httpStatus = 200, fetchError, autoCheck, windowsStore = false, storeUpdater } = {}) {
  const sent = [], opened = [], fetched = [], paths = [];
  release ||= { tag_name: "v0.2.0", draft: false, prerelease: false, assets: [{ name: "MyLecture-0.2.0-mac-arm64.zip" }, { name: "MyLecture-0.2.0-mac-x64.zip" }] };
  const auto = Object.assign(new EventEmitter(), {
    feed: null, installs: [],
    setFeedURL(o) { this.feed = o; },
    async checkForUpdates() {
      if (autoCheck) return autoCheck(this);
      this.emit("update-available", { version: "0.2.0" }); this.emit("update-downloaded", { version: "0.2.0" });
    },
    quitAndInstall(...a) { this.installs.push(a); },
  });
  const updater = createUpdater({
    app: { isPackaged: true, getVersion: () => version, quit: () => opened.push('quit') },
    shell: { openExternal: async u => opened.push(u), openPath: async p => (paths.push(p), "") },
    send: (ch, p) => sent.push([ch, p]),
    isBusy: () => busy, feedUrl, env, argv: [], platform, arch, windowsStore, storeUpdater,
    fetchImpl: async url => {
      fetched.push(url);
      if (fetchError) throw fetchError;
      return { ok: httpStatus >= 200 && httpStatus < 300, status: httpStatus, text: async () => (url === GITHUB_LATEST_RELEASE ? JSON.stringify(release) : manifest) }; },
    loadAutoUpdater: () => auto,
  });
  return { updater, auto, sent, opened, fetched, paths };
}

test("Windows installer builds download in the background, then install on Update now", async () => {
  const t = harness({ feedUrl: "https://u.example/updates/" });
  await t.updater.start();
  assert.deepEqual(t.auto.feed, { provider: "generic", url: "https://u.example/updates" });
  assert.equal(t.auto.autoInstallOnAppQuit, true);
  assert.equal(t.updater.state.status, "ready");
  assert.equal(t.updater.state.version, "0.2.0");
  assert.equal(t.sent.at(-1)[0], "update:state");
  assert.deepEqual(await t.updater.install(), { ok: true });
  await new Promise(r => setImmediate(r));
  assert.deepEqual(t.auto.installs, [[true, true]]);
});

test("the Mac update command only carries a plain release version", () => {
  for (const bad of ["0.2.0-beta", "0.2.0; rm -rf ~", "", undefined]) assert.equal(macUpdateCommand(bad), MAC_INSTALL_COMMAND);
});

test("a running job asks for confirmation before installing", async () => {
  const t = harness({ busy: true });
  await t.updater.start();
  assert.deepEqual(await t.updater.install(), { busy: true });
  assert.deepEqual(await t.updater.install({ force: true }), { ok: true });
});

test("macOS prompts with the install command when the latest release has a build for this Mac", async () => {
  for (const arch of ["arm64", "x64"]) {
    const mac = harness({ platform: "darwin", arch });
    await mac.updater.start();
    assert.equal(mac.fetched[0], GITHUB_LATEST_RELEASE);
    assert.equal(mac.updater.state.status, "available");
    assert.equal(mac.updater.state.version, "0.2.0");
    // The update downloads that version from the update server, not GitHub.
    assert.equal(mac.updater.state.command, `${MAC_INSTALL_COMMAND} -s -- --update 0.2.0`);
    assert.equal(mac.updater.state.command, macUpdateCommand("0.2.0"));
    assert.match(MAC_INSTALL_COMMAND, /install-mac\.command \| bash$/);
    assert.deepEqual(await mac.updater.openTerminal(), { ok: true });
    assert.match(mac.paths[0], /Terminal\.app$/);
  }
  for (const release of [
    { tag_name: "v0.2.0", assets: [{ name: "MyLecture-0.2.0-win-x64.exe" }] },
    { tag_name: "v0.2.0", prerelease: true, assets: [{ name: "MyLecture-0.2.0-mac-x64.zip" }] },
    { tag_name: "v0.1.0", assets: [{ name: "MyLecture-0.1.0-mac-x64.zip" }] },
  ]) {
    const mac = harness({ platform: "darwin", release });
    await mac.updater.start();
    assert.equal(mac.updater.state.status, "idle", JSON.stringify(release));
  }
});

test("Windows portable builds prompt and open the matching download", async () => {
  const portable = harness({ env: { PORTABLE_EXECUTABLE_FILE: "C:\\MyLecture.exe" } });
  await portable.updater.start();
  assert.match(portable.updater.state.downloadUrl, /MyLecture-0\.2\.0-win-x64-portable\.exe$/);
});

test("no server address means no update checks", async () => {
  const t = harness({ feedUrl: "" });
  await t.updater.start();
  assert.equal(t.updater.state.mode, "off");
  assert.equal(t.fetched.length, 0);
});

test("no prompt when already up to date", async () => {
  const t = harness({ platform: "darwin", version: "0.2.0" });
  await t.updater.start();
  assert.equal(t.updater.state.status, "idle");
  assert.equal(t.sent.length, 0);
});

// Settings > About > Check for updates relies on these return values.
test("check() reports off for builds without updates", async () => {
  assert.deepEqual(await harness({ feedUrl: "" }).updater.check(), { status: "off", current: "0.1.0" });
  const dev = harness({ env: { CI: "1" } });
  assert.deepEqual(await dev.updater.check(), { status: "off", current: "0.1.0" });
  assert.equal(dev.fetched.length, 0);
});

test("check() reports latest when no newer version exists", async () => {
  const portable = harness({ env: { PORTABLE_EXECUTABLE_FILE: "C:/x.exe" }, version: "0.2.0" });
  assert.deepEqual(await portable.updater.check(), { status: "latest", current: "0.2.0" });
  const mac = harness({ platform: "darwin", version: "0.2.0" });
  assert.deepEqual(await mac.updater.check(), { status: "latest", current: "0.2.0" });
  const auto = harness({ autoCheck: a => a.emit("update-not-available") });
  await auto.updater.start();
  assert.deepEqual(await auto.updater.check(), { status: "latest", current: "0.1.0" });
});

test("check() reports available with the new version", async () => {
  const portable = harness({ env: { PORTABLE_EXECUTABLE_FILE: "C:/x.exe" } });
  assert.deepEqual(await portable.updater.check(), { status: "available", version: "0.2.0", current: "0.1.0" });
  const mac = harness({ platform: "darwin" });
  assert.deepEqual(await mac.updater.check(), { status: "available", version: "0.2.0", current: "0.1.0" });
  // A second click does not fetch again; it repeats what is pending.
  assert.deepEqual(await mac.updater.check(), { status: "available", version: "0.2.0", current: "0.1.0" });
  assert.equal(mac.fetched.length, 1);
});

test("check() reports ready once the Windows installer is downloaded", async () => {
  const t = harness();
  await t.updater.start();
  let calls = 0;
  t.auto.checkForUpdates = async () => { calls++; };
  assert.deepEqual(await t.updater.check(), { status: "ready", version: "0.2.0", current: "0.1.0" });
  assert.equal(calls, 0);
});

test("check() reports downloading while the installer is still coming", async () => {
  const t = harness({ autoCheck: a => a.emit("update-available", { version: "0.3.0" }) });
  await t.updater.start();
  assert.deepEqual(await t.updater.check(), { status: "downloading", version: "0.3.0", current: "0.1.0" });
  t.auto.emit("download-progress", { percent: 40 });
  assert.deepEqual(await t.updater.check(), { status: "downloading", version: "0.3.0", current: "0.1.0" });
});

test("check() reports busy while another check is running", async () => {
  let release, calls = 0;
  const t = harness({ autoCheck: () => (++calls === 1 ? new Promise(r => { release = r; }) : undefined) });
  const first = t.updater.start();
  assert.deepEqual(await t.updater.check(), { status: "busy", current: "0.1.0" });
  release();
  assert.deepEqual(await first, { status: "latest", current: "0.1.0" });
  // After it finishes a new check runs normally.
  assert.equal((await t.updater.check()).status, "latest");
});

test("check() reports error, never latest, when the check fails", async () => {
  const offline = harness({ env: { PORTABLE_EXECUTABLE_FILE: "C:/x.exe" }, fetchError: new Error("getaddrinfo ENOTFOUND") });
  assert.deepEqual(await offline.updater.check(), { status: "error", current: "0.1.0", message: "getaddrinfo ENOTFOUND" });
  const notFound = harness({ env: { PORTABLE_EXECUTABLE_FILE: "C:/x.exe" }, httpStatus: 404 });
  const r = await notFound.updater.check();
  assert.equal(r.status, "error");
  assert.match(r.message, /HTTP 404/);
  const rateLimited = harness({ platform: "darwin", httpStatus: 403 });
  assert.equal((await rateLimited.updater.check()).status, "error");
  const auto = harness({ autoCheck: async () => { throw new Error("net::ERR_INTERNET_DISCONNECTED"); } });
  await auto.updater.start();
  assert.deepEqual(await auto.updater.check(), { status: "error", current: "0.1.0", message: "net::ERR_INTERNET_DISCONNECTED" });
  // A failed check does not leave the updater stuck as busy.
  assert.equal((await auto.updater.check()).status, "error");
  assert.equal(auto.updater.state.status, "idle");
});
