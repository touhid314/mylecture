import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { OUTRO_SECONDS, hasOutro } from "../app/shared/branding.js";

test("the preview outro is as long as the exported one", () => {
  const exporter = fs.readFileSync(new URL("../electron/exporter.js", import.meta.url), "utf8");
  const exported = Number(exporter.match(/export const OUTRO_DURATION\s*=\s*(\d+(?:\.\d+)?)/)[1]);
  assert.equal(OUTRO_SECONDS, exported);
});

test("a video keeps its outro until the user deletes it", () => {
  assert.equal(hasOutro({ scenes: [] }), true);
  assert.equal(hasOutro({ outro: true }), true);
  assert.equal(hasOutro({ outro: false }), false);
  assert.equal(hasOutro(null), false);
});

test("render and library export both honour a deleted outro", () => {
  const ide = fs.readFileSync(new URL("../electron/ide.js", import.meta.url), "utf8");
  const main = fs.readFileSync(new URL("../electron/main.js", import.meta.url), "utf8");
  assert.match(ide, /if \(lec\?\.outro === false\) outro = false;/);
  assert.match(main, /outro: outro && lec\.outro !== false/);
  assert.match(main, /h\("ide:setOutro"/);
});
