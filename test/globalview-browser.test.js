import assert from "node:assert/strict";
import test from "node:test";
import { createThrottle } from "../public/globalview-errors.js";

test("importing in node does not touch window", () => {
  assert.equal(typeof globalThis.window, "undefined");
  assert.equal(typeof createThrottle, "function");
});

test("drops repeats within dedupeMs", () => {
  let t = 0;
  const allow = createThrottle({ maxPerPage: 20, dedupeMs: 60_000, now: () => t });
  assert.equal(allow("x is undefined"), true);
  assert.equal(allow("x is undefined"), false);
  t = 60_001;
  assert.equal(allow("x is undefined"), true);
});

test("stops after maxPerPage", () => {
  const allow = createThrottle({ maxPerPage: 20, dedupeMs: 60_000, now: () => 0 });
  for (let i = 0; i < 20; i++) assert.equal(allow(`e${i}`), true);
  assert.equal(allow("e20"), false);
});
