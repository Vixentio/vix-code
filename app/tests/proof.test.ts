import assert from "node:assert/strict";
import { test } from "node:test";

import {
  checksNote, checkTone, parseProof, pictureSource, pictureSize, pictureVersionWords, proofLine, proofSummary, shownPictures, type Proof,
} from "../src/model/proof.ts";

const id = (n: number) => `0f1e2d3c-0000-4000-8000-${String(n).padStart(12, "0")}`;
const picture = (n: number, more: Record<string, unknown> = {}) =>
  ({ id: id(n), shows: `Picture ${n}`, width: 1024, height: 640, page: "/", at: 1000 + n, bytes: 900, state: "current", before: false, ...more });
const answer = (more: Record<string, unknown> = {}) =>
  ({ thread: id(99), supported: true, automatic: true, running: false, pictures: [], checks: [], checksState: "unknown", ...more });
const parsed = (more: Record<string, unknown> = {}): Proof => parseProof(answer(more))!;

test("a version the engine doesn't name is unknown, never current", () => {
  for (const state of [undefined, null, "", "Current", "latest", true, 1]) {
    const proof = parsed({ pictures: [picture(1, { state })], checks: [{ name: "npm test", state: "passed" }], checksState: state });
    assert.equal(proof.pictures[0]!.version, "unknown");
    assert.equal(proof.checksVersion, "unknown");
    assert.deepEqual(proofSummary(proof), { tone: "waiting", words: "Version unknown" });
    assert.equal(checksNote(proof), "Version unknown");
    assert.notEqual(checkTone(proof.checks[0]!, proof.checksVersion), "review");
  }
});

test("no proof and stale proof say so plainly, whatever the checks say", () => {
  const passed = [{ name: "npm test", state: "passed" }];
  assert.deepEqual(proofSummary(parsed({ checks: passed, checksState: "current" })), { tone: "waiting", words: "No proof was taken" });
  assert.deepEqual(proofSummary(parsed({ pictures: [picture(1, { state: "earlier" })], checks: passed, checksState: "current" })),
    { tone: "waiting", words: "Taken on an earlier version" });
  assert.deepEqual(proofSummary(parsed({ pictures: [picture(1), picture(2, { state: "earlier" })] })), { tone: "done", words: "1 picture of this version" });
});

test("a check is passed or failed only when the engine says exactly that", () => {
  const states = ["passed", "failed", "notRun", "ok", undefined].map((state) => ({ name: "npm test", state }));
  const proof = parsed({ checks: states, checksState: "current" });
  assert.deepEqual(proof.checks.map((check) => check.state), ["passed", "failed", "notRun", "notRun", "notRun"]);
  assert.deepEqual(proof.checks.slice(0, 3).map((check) => checkTone(check, "current")), ["review", "failed", "waiting"]);
  assert.equal(checkTone(proof.checks[0]!, "earlier"), "done", "an earlier version's pass is no success now");
  assert.equal(checksNote(proof), null);
  assert.equal(checksNote({ ...proof, checksVersion: "earlier" }), "Ran on an earlier version");
  assert.equal(checksNote(parsed()), "No checks ran");
});

test("the closed line says a failed, stale, unknown or missing proof in words and tone", () => {
  const check = (state: string, n = 1) => ({ name: `check ${n}`, state });
  const line = (more: Record<string, unknown>) => proofLine(parsed(more)).map(({ tone, words }) => `${tone}: ${words}`);
  const [passed, failed, notRun] = [check("passed", 1), check("failed", 2), check("notRun", 3)];
  const current = { pictures: [picture(1), picture(2)], checksState: "current" };
  const earlier = { pictures: [picture(1, { state: "earlier" }), picture(2, { state: "earlier" })], checksState: "earlier" };
  const unknown = { pictures: [picture(1, { state: "?" })], checksState: "?" };

  assert.deepEqual(line({ ...current, checks: [passed] }), ["done: 2 pictures", "review: checks passed"]);
  assert.deepEqual(line({ ...current, checks: [passed, failed] }), ["done: 2 pictures", "failed: 1 check failed"]);
  assert.deepEqual(line({ ...current, checks: [failed, failed, notRun] }), ["done: 2 pictures", "failed: 2 checks failed, 1 not run"]);
  // Not every check ran, so the checks as a whole didn't pass.
  assert.deepEqual(line({ ...current, checks: [passed, passed, notRun] }), ["done: 2 pictures", "waiting: 1 check not run"]);
  assert.deepEqual(line({ ...current, checks: [notRun] }), ["done: 2 pictures", "waiting: checks not run"]);
  assert.deepEqual(line({ ...current, checks: [] }), ["done: 2 pictures", "waiting: no checks ran"]);
  assert.deepEqual(line({ checks: [passed], checksState: "current" }), ["waiting: No pictures", "review: checks passed"]);

  assert.deepEqual(line({ ...earlier, checks: [passed] }), ["needs-you: Pictures and checks out of date"]);
  assert.deepEqual(line({ ...earlier, checksState: "current", checks: [passed] }), ["needs-you: 2 pictures out of date", "review: checks passed"]);
  assert.deepEqual(line({ ...current, checksState: "earlier", checks: [passed] }), ["done: 2 pictures", "needs-you: checks out of date"]);
  assert.deepEqual(line({ ...current, checksState: "earlier", checks: [failed] }), ["done: 2 pictures", "failed: 1 check failed, out of date"]);
  // A failure is said even when it's an earlier version's.
  assert.deepEqual(line({ ...earlier, checks: [passed, failed] }), ["needs-you: All out of date", "failed: 1 check failed"]);
  assert.deepEqual(line({ ...unknown, checks: [passed] }), ["needs-you: Version unknown"]);
  assert.deepEqual(line({ ...unknown, checks: [failed] }), ["needs-you: Version unknown", "failed: 1 check failed"]);
  assert.deepEqual(line({ ...unknown, checks: [] }), ["needs-you: 1 picture, version unknown", "waiting: no checks ran"]);
  // One of this version doesn't hide the one that isn't; a before picture is meant to be earlier.
  assert.deepEqual(line({ ...current, pictures: [picture(1), picture(2, { state: "earlier" })], checks: [passed] }),
    ["needs-you: 1 picture, 1 out of date", "review: checks passed"]);
  assert.deepEqual(line({ ...current, pictures: [picture(1, { before: true, state: "earlier" }), picture(2, { pair: id(1) })], checks: [passed] }),
    ["done: 1 picture", "review: checks passed"]);
});

test("the closed line reads as passed only when every check passed on this version", () => {
  for (const checksState of ["current", "earlier", "unknown", undefined]) {
    for (const states of [["passed"], ["passed", "failed"], ["passed", "notRun"], ["notRun"], ["failed"], []]) {
      const checks = states.map((state) => ({ name: "npm test", state }));
      const said = proofLine(parsed({ pictures: [picture(1)], checks, checksState }));
      const passes = checksState === "current" && states.join() === "passed";
      assert.equal(said.some(({ tone }) => tone === "review"), passes, JSON.stringify(said));
      assert.equal(said.some(({ words }) => words === "checks passed"), passes, JSON.stringify(said));
    }
  }
});

test("the agent's line is one plain bounded line", () => {
  const proof = parsed({ pictures: [picture(1, { shows: "The form\n\u202Eafter\u0007   saving\u200B" }), picture(2, { shows: "x".repeat(900) }), picture(3, { shows: 4 })] });
  assert.equal(proof.pictures[0]!.shows, "The form after saving");
  assert.equal(proof.pictures[1]!.shows.length, 200);
  assert.equal(proof.pictures[2]!.shows, "No line from the agent");
});

test("an answer that isn't one is refused, and what can't be read is left out", () => {
  for (const value of [null, [], "x", {}, { pictures: [] }, { pictures: {}, checks: [] }]) assert.equal(parseProof(value), null);
  const proof = parsed({ pictures: [picture(1, { id: "../../etc/passwd" }), picture(2, { width: 0 }), picture(3, { at: "now" }), null, picture(4, { size: "huge" })] });
  assert.deepEqual(proof.pictures.map((item) => [item.id, item.size]), [[id(4), null]]);
  assert.equal(parsed({ pictures: Array.from({ length: 90 }, (_, n) => picture(n)) }).pictures.length, 24);
  // Off unless the engine says so.
  assert.deepEqual([parsed({ supported: "yes" }).supported, parsed({ automatic: undefined }).automatic], [false, false]);
});

test("a before picture is shown beside its after, and stands alone without one", () => {
  const before = picture(1, { before: true, state: "earlier" });
  const pair = parsed({ pictures: [before, picture(2, { pair: id(1) }), picture(3)] });
  assert.deepEqual(shownPictures(pair).map((item) => item.id), [id(3), id(2)]);
  assert.equal(pictureVersionWords(pair.pictures[0]!, pair.pictures), "Before the change");
  // The after went stale: the before picture is of an earlier version like it.
  const stale = parsed({ pictures: [before, picture(2, { pair: id(1), state: "earlier" })] });
  assert.equal(pictureVersionWords(stale.pictures[0]!, stale.pictures), "Taken on an earlier version");
  const lost = parsed({ pictures: [before, picture(2, { pair: id(7) }), picture(3, { pair: id(3) })] });
  assert.deepEqual(lost.pictures.map((item) => item.pair), [null, null, null]);
  assert.equal(shownPictures(lost).length, 3);
});

test("a picture is only the JPEG that was asked for", () => {
  assert.equal(pictureSource({ picture: id(1), type: "image/jpeg", data: "/9j/4A==" }, id(1)), "data:image/jpeg;base64,/9j/4A==");
  for (const value of [{ picture: id(2), type: "image/jpeg", data: "AAAA" }, { picture: id(1), type: "image/svg+xml", data: "AAAA" },
    { picture: id(1), type: "image/jpeg", data: "AA\" onload=x" }, { picture: id(1), type: "image/jpeg" }, null]) assert.equal(pictureSource(value, id(1)), null);
  assert.equal(pictureSize({ size: "phone", width: 390, height: 780 }), "Phone, 390 × 780");
  assert.equal(pictureSize({ size: null, width: 1024, height: 640 }), "1024 × 640");
});
