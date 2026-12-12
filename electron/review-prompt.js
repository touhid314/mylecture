import fs from 'node:fs';
import path from 'node:path';

export const STORE_PRODUCT_ID = '9MVCN9JXH18H';
export const STORE_REVIEW_URL = `ms-windows-store://review/?ProductId=${STORE_PRODUCT_ID}`;
export const STORE_WEB_URL = `https://apps.microsoft.com/detail/${STORE_PRODUCT_ID}`;
const REVIEW_LAUNCHES = new Set([3, 9, 27, 54, 100, 200]);

export function createReviewPrompt({ file, platform = process.platform, excluded = false }) {
  const state = { launches: 0, rated: false };
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    state.launches = Number.isSafeInteger(saved.launches) && saved.launches >= 0 ? saved.launches : 0;
    state.rated = saved.rated === true;
  } catch {}
  let started = false;
  let claimed = false;
  function persist() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = file + '.tmp';
    fs.writeFileSync(temporary, JSON.stringify(state));
    fs.renameSync(temporary, file);
  }
  return {
    start() {
      if (started || excluded || platform !== 'win32') return;
      started = true;
      state.launches = Math.min(Number.MAX_SAFE_INTEGER, state.launches + 1);
      persist();
    },
    claim() {
      if (!started || claimed || state.rated || !REVIEW_LAUNCHES.has(state.launches)) return false;
      claimed = true;
      return true;
    },
    markRated() {
      if (!started || state.rated) return;
      state.rated = true;
      persist();
    },
  };
}

export async function openStoreReview({ platform = process.platform, storeInstalled = false, nativeReview, openExternal }) {
  if (platform !== 'win32') throw new Error('Microsoft Store reviews are available on Windows.');
  if (storeInstalled && nativeReview) {
    try {
      const result = await nativeReview();
      if (result.status === 'reviewed' || result.status === 'cancelled') {
        return { opened: true, native: true, rated: result.status === 'reviewed' };
      }
    } catch {}
  }
  try { await openExternal(STORE_REVIEW_URL); }
  catch { await openExternal(STORE_WEB_URL); }
  return { opened: true, native: false, rated: false };
}
