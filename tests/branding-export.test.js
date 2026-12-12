import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("stage and exporter include default 2-line MyLecture sticker and 3s flat light outro with text wordmark", () => {
  const stageHtml = fs.readFileSync(path.join(root, "app/stage/stage.html"), "utf8");
  const stageCss = fs.readFileSync(path.join(root, "app/stage/stage.css"), "utf8");
  const runtimeJs = fs.readFileSync(path.join(root, "app/stage/runtime.js"), "utf8");
  const exporterJs = fs.readFileSync(path.join(root, "electron/exporter.js"), "utf8");
  const createJs = fs.readFileSync(path.join(root, "app/js/create.js"), "utf8");

  assert.match(stageHtml, /id="brand-sticker"/);
  assert.match(stageHtml, /id="brand-outro"/);
  assert.match(stageCss, /#brand-sticker \.bs-top/);
  assert.match(stageCss, /#brand-sticker \.bs-bottom/);
  assert.match(stageCss, /aspect-9x16\s+#brand-sticker/);
  const outroCss = stageCss.slice(stageCss.indexOf("#brand-outro {"));
  assert.match(outroCss, /background:\s*#ffffff;/);
  assert.doesNotMatch(outroCss, /gradient\(/);
  assert.doesNotMatch(runtimeJs, /lockup\.png|icon\.png/);
  assert.match(runtimeJs, /wordmark\.png/);
  assert.doesNotMatch(runtimeJs, /lockup-horizontal/);
  const stickerCss = stageCss.slice(stageCss.indexOf("#brand-sticker {"), stageCss.indexOf("#brand-outro {"));
  assert.doesNotMatch(stickerCss, /underline/);
  assert.match(stickerCss, /background:\s*rgba\(8, 47, 73/);
  assert.match(runtimeJs, /Made with MyLecture/);
  assert.match(runtimeJs, /mylecture\.ai/);
  assert.match(runtimeJs, /bs-cursor/);
  assert.match(runtimeJs, /Make any video from a prompt/);
  assert.match(runtimeJs, /Windows/);
  assert.match(runtimeJs, /macOS/);
  assert.match(exporterJs, /export const OUTRO_DURATION\s*=\s*3\b/);
  assert.ok(fs.existsSync(path.join(root, "app/assets/wordmark.png")));
  assert.match(exporterJs, /watermark\s*=\s*true,\s*outro\s*=\s*true/);
  assert.match(createJs, /watermark:\s*true\b/);
  // The outro is on for every video until the user deletes it from the timeline.
  assert.match(createJs, /outro: hasOutro\(this\.project\.lecture\)/);
});
