import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readPrivacyConsent, writePrivacyConsent, PRIVACY_AGREEMENT_VERSION } from "../electron/privacy-consent.js";
import { createAppAnalytics } from "../electron/analytics.js";

test("analytics requires the current installation privacy acceptance", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ml-privacy-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "profile", "privacy-consent.json");
  let calls = 0;
  const analytics = createAppAnalytics({ endpoint: "https://stats.example.test/events", version: "2.0.4", enabled: () => readPrivacyConsent(file), fetchImpl: async () => { calls++; return { ok: true }; } });
  assert.equal(readPrivacyConsent(file), false);
  assert.equal(await analytics.track("app_open"), false);
  writePrivacyConsent(file);
  assert.equal(readPrivacyConsent(file), true);
  assert.equal(await analytics.track("app_open"), true);
  assert.equal(calls, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { version: PRIVACY_AGREEMENT_VERSION });
  fs.writeFileSync(file, JSON.stringify({ version: PRIVACY_AGREEMENT_VERSION - 1 }));
  assert.equal(await analytics.track("app_open"), false);
  assert.equal(calls, 1);
  fs.writeFileSync(file, "invalid");
  assert.equal(readPrivacyConsent(file), false);
});
