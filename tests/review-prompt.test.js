import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createReviewPrompt, openStoreReview, STORE_REVIEW_URL, STORE_WEB_URL} from '../electron/review-prompt.js';

test('Windows invites feedback once on each scheduled launch and never after the last one', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mylecture-review-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'review.json');
  for (let launch = 1; launch <= 201; launch++) {
    const prompt = createReviewPrompt({file, platform:'win32'});
    prompt.start(); prompt.start();
    assert.equal(prompt.claim(), [3, 9, 27, 54, 100, 200].includes(launch), `launch ${launch}`);
    assert.equal(prompt.claim(), false);
    assert.equal(JSON.parse(fs.readFileSync(file)).launches, launch);
  }
});

test('excluded launches do not count, and upgraded profiles keep counting until a rating is recorded', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mylecture-review-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const file = path.join(dir, 'review.json');
  for (const options of [{platform:'darwin'}, {platform:'linux'}, {platform:'win32',excluded:true}]) {
    const prompt = createReviewPrompt({file, ...options}); prompt.start(); assert.equal(prompt.claim(),false);
  }
  assert.equal(fs.existsSync(file),false);
  fs.writeFileSync(file, JSON.stringify({launches:8,prompted:true}));
  const pending = createReviewPrompt({file,platform:'win32'});
  pending.start();
  assert.equal(pending.claim(),true);
  pending.markRated();
  for (let launch = 10; launch <= 201; launch++) {
    const next = createReviewPrompt({file,platform:'win32'});
    next.start();
    assert.equal(next.claim(),false);
  }
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), { launches: 201, rated: true });
});

test('Store review uses native dialog for Store identity, respects cancellation and falls back to Store or web', async () => {
  const opened=[];
  const options={platform:'win32',openExternal:async url=>opened.push(url)};
  const rated = await openStoreReview({...options,storeInstalled:true,nativeReview:async()=>({status:'reviewed'})});
  assert.equal(rated.rated,true);
  const cancelled = await openStoreReview({...options,storeInstalled:true,nativeReview:async()=>({status:'cancelled'})});
  assert.equal(cancelled.rated,false);
  assert.deepEqual(opened,[]);
  const fallback = await openStoreReview({...options,storeInstalled:true,nativeReview:async()=>{throw new Error('Unavailable');}});
  assert.equal(fallback.rated,false);
  assert.deepEqual(opened,[STORE_REVIEW_URL]);
  opened.length=0;
  await openStoreReview({...options,openExternal:async url=>{opened.push(url);if(url===STORE_REVIEW_URL)throw new Error('Store not installed');}});
  assert.deepEqual(opened,[STORE_REVIEW_URL,STORE_WEB_URL]);
  await assert.rejects(openStoreReview({...options,platform:'darwin'}), /Windows/);
});
