import test from "node:test";
import assert from "node:assert/strict";
import { SUGGESTIONS, SUGGESTION_COUNT, pickSuggestions } from "../app/js/study/suggestions.js";

test("suggestion pool is large and has no duplicate questions", () => {
  assert.ok(SUGGESTIONS.length >= 50);
  assert.equal(new Set(SUGGESTIONS.map(([q]) => q)).size, SUGGESTIONS.length);
  for (const [q, tag] of SUGGESTIONS) assert.ok(q.trim() && tag.trim());
});

test("pickSuggestions returns a distinct random handful, preferring different subjects", () => {
  const picked = pickSuggestions();
  assert.equal(picked.length, SUGGESTION_COUNT);
  assert.equal(new Set(picked.map(([q]) => q)).size, SUGGESTION_COUNT);
  assert.equal(new Set(picked.map(([, tag]) => tag)).size, SUGGESTION_COUNT);
  const sets = new Set(Array.from({ length: 20 }, () => pickSuggestions().map(([q]) => q).sort().join("|")));
  assert.ok(sets.size > 1, "selection should vary between calls");
});

test("pickSuggestions falls back to repeated subjects and never exceeds the pool", () => {
  const pool = [["a", "x"], ["b", "x"], ["c", "x"]];
  assert.equal(pickSuggestions(pool, 2).length, 2);
  assert.equal(pickSuggestions(pool, 10).length, 3);
});
