import fs from "node:fs";
import path from "node:path";

export const PRIVACY_AGREEMENT_VERSION = 1;
export const PRIVACY_AGREEMENT = `Your lessons, projects, files, microphone recordings and rendered videos stay on your computer. Questions and attachments you send to an AI provider are processed under that provider's privacy policy. Web searches and downloaded images contact their source services.

MyLecture sends basic usage statistics through Cloudflare to Google Analytics: app version, operating system, screens opened, session length and time in use, and whether tutoring, video creation, exports and theme creation complete or encounter issues. Sending feedback reports its category to Analytics, without the message or email. It also sends an anonymous launch count to MyLecture's server. Prompts, lesson content, files, file names, account emails and credentials are never included in usage statistics. A random analytics session identifier is kept only in memory and changes when you restart the app. There is no lasting user or device identifier. Cloudflare processes connection IP addresses to deliver and rate-limit requests; the analytics relay does not forward your IP address to Google.

Feedback is sent only when you press Send: MyLecture receives your message, category and optional reply email, app version, operating system and selected AI engine. Microsoft Store handles any Store ratings and reviews you choose to submit.

By accepting this agreement, you accept this usage measurement and MyLecture's privacy policy: https://www.mylecture.ai/privacy`;

export function readPrivacyConsent(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8"))?.version === PRIVACY_AGREEMENT_VERSION; }
  catch { return false; }
}

export function writePrivacyConsent(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: PRIVACY_AGREEMENT_VERSION }), { mode: 0o600 });
}
