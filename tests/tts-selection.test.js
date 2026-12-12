import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";

// Keep Electron and DOM rendering inert; exercise the actual selection/synth code.
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "electron") return { url: "test:electron-tts", shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test:electron-tts") return {
      format: "module", shortCircuit: true,
      source: 'export const utilityProcess = { fork() { throw new Error("Unexpected real worker"); } };',
    };
    if (url.endsWith("/app/js/ui.js")) return {
      format: "module", shortCircuit: true,
      source: `export function h(tag, attrs = {}, ...children) {
        return { tag, style: {}, ...attrs, children: children.flat().filter(x => x != null),
          replaceChildren(...next) { this.children = next; } };
      }
      export const icon = name => name;
      export const toast = () => {};
      export const confirmBox = async () => false;
      export const modal = () => ({ el: { querySelectorAll: () => [] }, close() {} });
      export const bus = {};`,
    };
    return nextLoad(url, context);
  },
});
const { TTSService, pcmToWav } = await import("../electron/tts/index.js");
const { SettingsView } = await import("../app/js/settings.js");
hooks.deregister();

function service(settings, dir) {
  const tts = Object.assign(new EventEmitter(), {
    getSettings: () => settings, cacheDir: dir,
    kokoro: { state: "loading", progress: 0, message: "Loading" },
    omni: { status: { state: "idle" } }, sapi: { voices: [] },
    worker: {}, inflight: new Map(),
  });
  Object.setPrototypeOf(tts, TTSService.prototype);
  return tts;
}

test("selected neural engine never changes with Kokoro readiness or legacy settings", () => {
  for (const state of ["idle", "loading", "downloading", "ready", "error"]) {
    for (const selected of [undefined, "system", "kokoro", "omnivoice"]) {
      const tts = service({ voiceEngine: selected });
      tts.kokoro.state = state;
      assert.equal(tts.activeEngine(), selected === "omnivoice" ? "omnivoice" : "kokoro");
    }
  }
});

test("Kokoro synthesis waits for readiness, surfaces load failure, and preserves explicit system requests", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-tts-selection-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tts = service({ voiceEngine: "system" }, dir);
  let neuralCalls = 0;
  let systemCalls = 0;
  tts._kokoroSynth = async () => {
    neuralCalls++;
    return { pcm: new Int16Array(2400).fill(500), sampleRate: 24000 };
  };
  tts.sapi.synthToFile = async (_text, file) => {
    systemCalls++;
    fs.writeFileSync(file, pcmToWav(new Int16Array(2400), 24000));
  };
  const pending = tts.synth("Wait for Kokoro");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(neuralCalls, 0);
  assert.equal(systemCalls, 0);
  tts._setKokoro({ state: "ready" });
  assert.equal((await pending).engine, "kokoro");
  assert.equal(neuralCalls, 1);
  assert.equal(tts.listenerCount("status"), 0);

  tts._setKokoro({ state: "loading" });
  const failed = tts.synth("Expose neural initialization error");
  const rejection = assert.rejects(failed, /Model initialization failed/);
  tts._setKokoro({ state: "error", message: "Model initialization failed" });
  await rejection;
  assert.equal(systemCalls, 0);
  assert.equal(tts.listenerCount("status"), 0);
  assert.equal((await tts.synth("Explicit legacy voice", { engine: "system" })).engine, "system");
  assert.equal(systemCalls, 1);
});

test("explicit regeneration synthesizes unchanged text again without replacing shared audio", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-tts-regenerate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tts = service({ voiceEngine: "kokoro" }, dir);
  let calls = 0;
  tts.sapi.synthToFile = async (_text, file) => {
    calls++;
    fs.writeFileSync(file, pcmToWav(new Int16Array(2400).fill(calls), 24000));
  };
  const first = await tts.synth("Same narration", { engine: "system" });
  const original = fs.readFileSync(first.file);
  assert.equal((await tts.synth("Same narration", { engine: "system" })).key, first.key);
  const regenerated = await tts.synth("Same narration", { engine: "system", force: true });
  const again = await tts.synth("Same narration", { engine: "system", force: true });
  assert.equal(calls, 3);
  assert.notEqual(regenerated.key, first.key);
  assert.notEqual(again.key, regenerated.key);
  assert.deepEqual(fs.readFileSync(first.file), original);
});

test("Settings displays Kokoro for legacy system selections and retains honest load errors", () => {
  const view = Object.create(SettingsView.prototype);
  view.state = { settings: { voiceEngine: "system" } };
  view.voices = { kokoro: [["af_heart", "Heart"]], system: ["Legacy voice"] };
  const card = view._voiceCard();
  const nodes = [];
  const walk = node => {
    if (!node || typeof node !== "object") return;
    nodes.push(node);
    node.children?.forEach(walk);
  };
  walk(card);
  const kokoro = nodes.find(node => node.tag === "button" && node.children.some(child => child?.children?.includes("Kokoro")));
  assert.equal(kokoro.class, "on");
  assert.equal(kokoro["aria-pressed"], "true");
  assert(!JSON.stringify(card).includes("Windows"));
  assert(!JSON.stringify(card).includes("Legacy voice"));
  assert(nodes.some(node => node.children.includes("Neural voice")));
  view._ttsStatus({ kokoro: { state: "loading" } });
  assert.equal(view.ttsMsg.textContent, "Loading...");
  view._ttsStatus({ kokoro: { state: "error", message: "Missing model" } });
  assert.match(JSON.stringify(view.ttsMsg.children), /Error: Missing model/);
});

test("synthesis returns the exact engine input on fresh, concurrent and cached requests", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-tts-spoken-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tts = service({ voiceEngine: "kokoro" }, dir);
  tts.kokoro.state = "ready";
  const submitted = [];
  let finish;
  tts._kokoroSynth = async text => {
    submitted.push(text);
    await new Promise(resolve => { finish = resolve; });
    return { pcm: new Int16Array(2400).fill(500), sampleRate: 24000 };
  };
  const first = tts.synth("**Area** → π × r^2");
  const concurrent = tts.synth("**Area** → π × r^2");
  finish();
  const results = await Promise.all([first, concurrent]);
  const cached = await tts.synth("**Area** → π × r^2");
  assert.deepEqual(submitted, ["Area to pi times r squared"]);
  for (const result of [...results, cached]) assert.equal(result.spokenText, submitted[0]);
  assert.equal(cached.key, results[0].key);
});

test("the voice engine receives spoken math instead of LaTeX source", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-math-voice-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tts = service({ voiceEngine: "kokoro" }, dir);
  tts.kokoro.state = "ready";
  const submitted = [];
  tts._kokoroSynth = async text => {
    submitted.push(text);
    return { pcm: new Int16Array(2400).fill(500), sampleRate: 24000 };
  };
  const clip = await tts.synth(String.raw`Choose $u$, then calculate $\frac{du}{dx}$.`);
  assert.deepEqual(submitted, ["Choose u, then calculate the derivative of u with respect to x."]);
  assert.equal(clip.spokenText, submitted[0]);
});

test("an OmniVoice voice missing from this build falls back instead of failing narration", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mylecture-tts-fallback-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const tts = service({ voiceEngine: "omnivoice", omnivoiceVoice: "voice-not-in-release" }, dir);
  const used = [];
  tts.omni.voices = () => [["maruf", "Maruf"], ["adam", "Adam"]];
  tts.omni.synth = async (_text, file, { voice }) => {
    used.push(voice);
    fs.writeFileSync(file, pcmToWav(new Int16Array(2400).fill(500), 24000));
  };
  assert.equal((await tts.synth("Hello there")).engine, "omnivoice");
  await tts.synth("Explicit voice", { voice: "adam" });
  assert.deepEqual(used, ["maruf", "adam"]);
});
