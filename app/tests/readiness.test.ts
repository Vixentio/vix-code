import assert from "node:assert/strict";
import test from "node:test";

import { described, namedPaths, parseFolder, readiness, type Before } from "../src/model/readiness.ts";
import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import { newThread } from "../src/model/thread.ts";
import { parseWorktrees, worktreeName, worktreeWords } from "../src/model/worktrees.ts";

const WORDS = "Move refunds\nIn `src/billing/refunds.ts`, use the new client.";
const agents = [{ kind: "claude", name: "Claude Code", installed: true, supported: true, capabilities: {} }, { kind: "codex", name: "Codex", installed: false }] as never;
const good = { folder: true, repository: true, upstream: "refs/remotes/origin/main", behind: 0 };
const check = (words = WORDS, here: Partial<NonNullable<Before["here"]>> = {}, requests: Record<string, Request> = {}) => readiness({
  words, requests, titleOf: (request) => request.title,
  here: { project: { id: "p1", name: "billing" }, folder: good, point: undefined, canChoose: true, agent: "claude" as never, agents, ...here },
});

function running(written: string[], extra: Partial<Request> = {}, task: object | null = null): Request {
  const thread = { ...newThread("t1", "p1", "billing", "Do it", 1), written, ...(task ? { task } : {}) };
  const lane = { id: "l", threadId: "t1", name: "Main", responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, thread } as unknown as Lane;
  return { ...newRequest("r1", "p1", "billing", "Do it", 1), title: "Retry webhooks", lanes: [lane], ...extra };
}

test("nothing to say when it's ready", () => assert.deepEqual(check(), []));

test("only a title is advice, and a description isn't questioned", () => {
  assert.deepEqual(check("Move refunds").map((each) => [each.id, each.blocks, each.press.does]), [["description", false, "describe"]]);
  assert.equal(described("Move the refunds to the new client and keep every number"), true);
  assert.equal(described("Move refunds\nKeep numbers"), true);
  assert.equal(described("Move refunds\n \n"), false);
});

test("a missing folder and one without git hold it; nothing else is asked of them", () => {
  assert.deepEqual(check(WORDS, { folder: { folder: false, repository: false, upstream: null, behind: 0 } }).map((each) => [each.id, each.blocks]), [["folder", true]]);
  assert.deepEqual(check(WORDS, { folder: { folder: true, repository: false, upstream: null, behind: 0 } }).map((each) => [each.id, each.blocks]), [["repository", true]]);
  assert.deepEqual(check(WORDS, { folder: null }), [], "not read yet");
});

test("a branch behind its remote is advice, with the remote's as its start", () => {
  const [found] = check(WORDS, { folder: { ...good, behind: 12 } });
  assert.deepEqual([found!.words, found!.blocks, found!.press], ["The branch it starts from is 12 commits behind origin/main, as last fetched.", false,
    { does: "startFrom", label: "Start from origin/main", point: { kind: "branch", reference: "refs/remotes/origin/main" } }]);
  assert.match(check(WORDS, { folder: { ...good, behind: 1 }, point: { kind: "branch", reference: "refs/heads/dev" } })[0]!.words, /^dev is 1 commit behind/);
  assert.match(check(WORDS, { folder: { ...good, behind: 1 }, canChoose: false })[0]!.words, /Pull it first/);
  assert.deepEqual(check(WORDS, { folder: { ...good, behind: 3 }, point: { kind: "default" } }), []);
});

test("a running request that changed a named file is advice that opens it", () => {
  const [found] = check(WORDS, {}, { r1: running(["src/billing/refunds.ts", "README.md"]) });
  assert.deepEqual([found!.id, found!.blocks, found!.press], ["files", false, { does: "open", label: "Open it", request: "r1", thread: "t1" }]);
  assert.equal(found!.words, "“Retry webhooks” is running and already changed src/billing/refunds.ts.");
  assert.deepEqual(check(WORDS, {}, { r1: running(["src/billing/other.ts"]) }), []);
  assert.deepEqual(check(WORDS, {}, { r1: running(["src/billing/refunds.ts"], { projectId: "p2" }) }), []);
  assert.deepEqual(check(WORDS, {}, { r1: running(["src/billing/refunds.ts"], {}, { state: "complete", status: "complete" }) }), [], "a finished one is not in the way");
});

test("an agent that can't run holds it; one still being read doesn't", () => {
  assert.deepEqual(check(WORDS, { agent: "codex" as never }).map((each) => [each.id, each.blocks, each.press.does]), [["agent", true, "agents"]]);
  assert.deepEqual(check(WORDS, { agent: "codex" as never, agents: null }), []);
});

test("elsewhere only the words are checked", () => {
  assert.deepEqual(readiness({ words: "Move refunds", here: null, requests: {}, titleOf: () => "" }).map((each) => each.id), ["description"]);
});

test("paths are read out of plain words", () => {
  assert.deepEqual(namedPaths("See ./src/a.ts, `lib/b/` and refunds.ts. It’s done."), ["src/a.ts", "lib/b/", "refunds.ts"]);
  assert.deepEqual(parseFolder({ folder: true, repository: true, upstream: "origin", behind: 4 }), { folder: true, repository: true, upstream: null, behind: 0 });
  assert.equal(parseFolder("x"), null);
});

test("a long unbroken text costs nothing as the person types", () => {
  for (const words of ["a", "-", "a/", "a.", "\n"].map((piece) => piece.repeat(20_000 / piece.length))) {
    const from = performance.now();
    assert.deepEqual([namedPaths(words), described(words)], [[], false]);
    const took = performance.now() - from;
    assert.ok(took < 100, `${JSON.stringify(words.slice(0, 2))}: ${took} ms`);
  }
  assert.deepEqual(namedPaths(`${"a".repeat(20_000)} src/a.ts`), ["src/a.ts"]);
});

test("worktrees are named by their branch and say what stands out", () => {
  const list = parseWorktrees([{ folder: "/w/a b", branch: "refs/heads/fix/login", head: "11112222", locked: true, missing: false, changed: true },
    { folder: "/w/look", branch: null, head: "33334444", locked: false, missing: false, changed: null }, { folder: "/w/gone", branch: "refs/heads/x", missing: true }, { folder: 1 }]);
  assert.deepEqual(list.map((each) => [worktreeName(each), worktreeWords(each)]), [["fix/login", "Has changes, locked"], ["Detached at 33334444", "Couldn’t read its changes"], ["x", "Its folder is gone"]]);
});
