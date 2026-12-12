import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

test('voice controls, feedback and compact playback remain usable at normal and enlarged zoom', { timeout: 60000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ml-ui-layout-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const report = path.join(dir, 'result.json');
  const electron = createRequire(import.meta.url)('electron');
  try { await promisify(execFile)(electron, [fileURLToPath(new URL('fixtures/ui-layout.mjs', import.meta.url)), report], { timeout: 50000, windowsHide: true }); } catch {}
  assert.ok(fs.existsSync(report), 'UI fixture must report');
  const result = JSON.parse(fs.readFileSync(report));
  assert.equal(result.error, undefined, result.error);
  for (const row of result.results) {
    assert.deepEqual(row.voiceChecks, [true, true], `voice labels contained at ${row.zoom} zoom`);
    assert.equal(row.sendReachable, true, `feedback Send reachable at ${row.zoom} zoom`);
    assert.equal(row.playerControlsFit, true, `compact player buttons contained at ${row.zoom} zoom`);
    assert.ok(row.transcriptLines >= 3, `voice transcript has three visible lines at ${row.zoom} zoom`);
    assert.equal(row.reviewActionsFit, true, `review actions contained at ${row.zoom} zoom`);
    assert.equal(row.escapeClosesMenu, true, 'Escape closes popup and returns keyboard focus');
    assert.equal(row.noPrivateStars, true, 'private form does not collect ratings');
    assert.equal(row.ratingGoesToStoreOnly, true, 'Store action never sends private feedback');
    assert.deepEqual(row.privateMessage, { kind: 'bug', message: 'The export button needs attention.', email: '' });
    assert.equal(row.nonWindowsHasOnlyPrivate, true, 'non-Windows has private feedback without Store controls');
    assert.equal(row.popupRating, true, 'hollow popup stars open only the Store review');
    assert.deepEqual(row.popupMessage, { kind: 'general', message: 'The popup could be improved.' });
  }
});
