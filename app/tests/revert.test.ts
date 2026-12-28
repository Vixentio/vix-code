// What the person reverts in Review is what gets published (`revertFileV1`): the store's side.
import assert from "node:assert/strict";
import { test } from "node:test";

import { keptReverts, pendingRevert } from "../src/checkpointStore.ts";
import { certain, outcome, toCheck } from "../src/model/leftOut.ts";
import { generateDraft, roundNote, writers } from "../src/model/publication.ts";
import type { Request } from "../src/model/request.ts";
import { parseSaved } from "../src/model/restore.ts";
import { parseTurns } from "../src/model/turns.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "acme-web", path: "/x" };
const at = "2026-12-21T10:00:00Z";
const turn = (number: number, paths: string[], state = "current") => ({
  number, base: number - 1, at, state, files: paths.map((path) => ({ path, change: "modified", added: 1, removed: 0 })),
  filesChanged: paths.length, added: paths.length, removed: 0,
});
const listed = (turns: ReturnType<typeof turn>[], reverted?: string[]) => ({ turns, current: turns.length, ...(reverted ? { reverted } : {}) });
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

/** A store with one project's lane whose agent changed two files, over an engine that follows reverts or doesn't. */
async function reviewing(options: { follows?: boolean; notes?: unknown[]; carry?: (path: string) => void } = {}) {
  const calls: string[] = [];
  const preferences = new Map<string, string>();
  let files = ["a.ts", "b.ts"];
  let turns = listed([turn(1, files)]) as ReturnType<typeof listed>;
  let id = 0;
  const ports = {
    accountState: async () => ({ signedIn: false }), signOut: async () => {}, engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project], workList: async () => ({ work: [] }), planRequest: async () => ({}),
    start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}), stop: async () => ({}),
    steer: async (_: string, text: string) => { calls.push(`steer ${text}`); return {}; },
    newID: () => `t${++id}`, now: () => 1000,
    preferences: { getItem: (key: string) => preferences.get(key) ?? null, setItem: (key: string, value: string) => { preferences.set(key, value); } },
    checkpoints: {
      turns: async () => turns, turnDiff: async () => ({}), turnFileDiff: async () => ({ path: "", added: 0, removed: 0 }), rewind: async () => ({}),
      undoRevert: async (_: string, path: string) => { calls.push(`undo ${path}`); return null; },
      carryRevert: async (_: string, path: string) => { calls.push(`carry ${path}`); options.carry?.(path); return null; },
    },
    publishing: {
      preflight: async () => {
        calls.push("preflight");
        return { gitHubStatus: "ready", branch: "vixentio/x", requiredChecks: [], files: files.map((path) => ({ path, change: "modified", added: 1, removed: 0 })) };
      },
      recover: async () => {}, publish: async () => { calls.push("publish"); return { number: 7, url: "https://github.com/a/b/pull/7", branch: "vixentio/x" }; },
      fileDiff: async (_: string[], path: string) => ({ path, added: 0, removed: 0 }), open: async () => {},
    },
  } as unknown as Ports;
  if (options.notes) preferences.set("vix.reverts.t1", JSON.stringify(options.notes));
  const store = createStore(ports);
  store.engineStatus({ state: "ready", message: null, features: options.follows === false ? {} : { revertFile: "available" } });
  const thread = await store.startThread(project as never, "Change two files", "auto");
  const say = (text: string) => store.notification("thread.activity", { thread, kind: "narration", text });
  /** The engine's words after the lane's change became `next`. */
  const now = (next: string[], list: ReturnType<typeof listed>) => {
    files = next;
    turns = list;
    store.notification("thread.checkpoints", { thread, ...list });
    store.notification("thread.task", { thread, task: "k", state: "readyForReview", status: "needsReview", files: next.length, added: next.length, removed: 0 });
  };
  const request = () => store.get().requests[store.get().order[0]!]!;
  return { store, thread, calls, preferences, say, now, request, lane: () => store.get().checkpoints[thread] };
}

const edit = (path: string) => ({ path, turn: 1, scope: "agent", hunk: null, diff: "private source" });

test("a revert the engine followed checks the review again and Publish works at once", async () => {
  const { store, thread, calls, now, request, lane, preferences } = await reviewing();
  now(["a.ts", "b.ts"], listed([turn(1, ["a.ts", "b.ts"])]));
  await store.review(request().id);
  await settle();
  assert.deepEqual(request().publication?.files?.map((file) => file.path), ["a.ts", "b.ts"]);
  store.checkpoints.reverting(thread, true);
  assert.equal(pendingRevert(lane()), true);
  await store.publish(request().id);
  assert.ok(!calls.includes("publish"));
  now(["a.ts"], listed([turn(1, ["a.ts"])], ["b.ts"]));
  store.checkpoints.reverted(thread, edit("b.ts"));
  await settle();
  assert.equal(pendingRevert(lane()), false);
  assert.deepEqual(lane()?.turns?.reverted, ["b.ts"]);
  assert.equal(request().publication?.status, "ready");
  assert.deepEqual(request().publication?.files?.map((file) => file.path), ["a.ts"]);
  // Kept for the agents' records, without source, and it holds nothing back after a restart either.
  assert.equal(store.checkpoints.tookBack(thread), true);
  assert.ok(![...preferences.values()].join("").includes("private source"));
  assert.match(preferences.get(`vix.reverts.${thread}`) ?? "", /"recorded":true/);
  await store.publish(request().id);
  assert.equal(request().publication?.pullRequest?.number, 7);
});

test("with everything reverted nothing can be published, and undoing brings the review back", async () => {
  const { store, thread, calls, now, request, lane } = await reviewing();
  now(["a.ts"], listed([turn(1, ["a.ts"])]));
  await store.review(request().id);
  await settle();
  now([], listed([turn(1, [])], ["a.ts"]));
  store.checkpoints.reverted(thread, edit("a.ts"));
  await settle();
  assert.equal(writers(request()).length, 0);
  await store.publish(request().id);
  assert.ok(!calls.includes("publish"));
  const undone = store.checkpoints.undoRevert(thread, "a.ts");
  assert.equal(pendingRevert(lane()), true);
  now(["a.ts"], listed([turn(1, ["a.ts"])]));
  await undone;
  await settle();
  assert.equal(request().publication?.status, "ready");
  assert.deepEqual(request().publication?.files?.map((file) => file.path), ["a.ts"]);
  assert.deepEqual(lane()?.reverts, []);
  assert.equal(store.checkpoints.tookBack(thread), false);
});

test("an older engine still waits for the agent's next turn", async () => {
  const { store, thread, calls, now, request, lane } = await reviewing({ follows: false });
  now(["a.ts", "b.ts"], listed([turn(1, ["a.ts", "b.ts"])]));
  await store.review(request().id);
  await settle();
  store.checkpoints.reverted(thread, edit("b.ts"));
  await settle();
  assert.equal(pendingRevert(lane()), true);
  await store.publish(request().id);
  assert.ok(!calls.includes("publish") && !calls.some((call) => call.startsWith("carry")));
});

test("a note from an older engine is taken over once, before Publish reads the change", async () => {
  const { store, thread, calls, now, request, lane, preferences } = await reviewing({
    notes: [{ path: "a.ts", turn: 1, scope: "agent", hunk: 0 }, { path: "a.ts", turn: 1, scope: "agent", hunk: 1 }],
  });
  now(["a.ts", "b.ts"], listed([turn(1, ["a.ts", "b.ts"])]));
  await store.review(request().id);
  await settle();
  assert.deepEqual(calls, ["carry a.ts", "preflight"]);
  assert.equal(pendingRevert(lane()), false);
  assert.deepEqual(keptReverts(lane()), []);
  await store.checkPublish(request().id);
  assert.equal(calls.filter((call) => call.startsWith("carry")).length, 1);
  assert.match(preferences.get(`vix.reverts.${thread}`) ?? "", /"recorded":true/);
  await store.publish(request().id);
  assert.ok(calls.includes("publish"));
});

test("a note for a file edited since doesn't block Publish, and the review says whose version it has", async () => {
  const { store, calls, now, request, lane } = await reviewing({
    notes: [{ path: "a.ts", turn: 1, scope: "agent", hunk: null }],
    carry: () => { throw { reason: "changedSince", message: "This file changed since you opened it." }; },
  });
  now(["a.ts", "b.ts"], listed([turn(1, ["a.ts", "b.ts"])]));
  await store.review(request().id);
  await settle();
  assert.equal(pendingRevert(lane()), false);
  assert.deepEqual(keptReverts(lane()), ["a.ts"]);
  await store.publish(request().id);
  assert.ok(calls.includes("publish"));
});

test("a note the engine couldn't take over yet says why and is asked for again", async () => {
  let busy = true;
  const { store, calls, now, request, lane } = await reviewing({
    notes: [{ path: "a.ts", turn: 1, scope: "agent", hunk: null }],
    carry: () => { if (busy) throw { reason: "engineTimeout", message: "The engine took too long." }; },
  });
  now(["a.ts"], listed([turn(1, ["a.ts"])]));
  await store.review(request().id);
  await settle();
  assert.equal(request().publication?.status, "failed");
  assert.equal(request().publication?.error, "The engine took too long.");
  assert.ok(!calls.includes("preflight"));
  assert.equal(pendingRevert(lane()), true);
  busy = false;
  await store.checkPublish(request().id);
  assert.equal(pendingRevert(lane()), false);
  assert.equal(request().publication?.status, "ready");
});

test("the description covers the turns that changed files, oldest first", async () => {
  const { store, thread, say, now, request } = await reviewing();
  say("I’ll look at both files.");
  say("Added partial refunds to the ledger.");
  now(["a.ts"], listed([turn(1, ["a.ts"])]));
  await store.review(request().id);
  await settle();
  assert.equal(request().publication?.body, "Added partial refunds to the ledger.");
  await store.steer(thread, "How does it round?");
  say("It rounds half to even.");
  now(["a.ts"], listed([turn(1, ["a.ts"]), turn(2, [])]));
  await store.steer(thread, "Add tests");
  say("Added tests for refunds over the total.");
  now(["a.ts", "b.ts"], listed([turn(1, ["a.ts"]), turn(2, []), turn(3, ["b.ts"])]));
  await store.review(request().id);
  await settle();
  assert.equal(request().publication?.body, "Added partial refunds to the ledger.\n\nAdded tests for refunds over the total.");
  // Its own changes reverted, a turn leaves the description too.
  now(["a.ts"], listed([turn(1, ["a.ts"]), turn(2, []), turn(3, [])], ["b.ts"]));
  await settle();
  assert.equal(request().publication?.body, "Changed: a.ts\n\nLeft out before publishing: b.ts.");
});

test("a description the person edited is never replaced", async () => {
  const { store, thread, say, now, request } = await reviewing();
  say("Added partial refunds.");
  now(["a.ts"], listed([turn(1, ["a.ts"])]));
  await store.review(request().id);
  await settle();
  store.editPublication(request().id, { body: "My own words." });
  await store.steer(thread, "Add tests");
  say("Added tests.");
  now(["a.ts", "b.ts"], listed([turn(1, ["a.ts"]), turn(2, ["b.ts"])]));
  await store.review(request().id);
  await settle();
  assert.equal(request().publication?.body, "My own words.");
  // Only the body was theirs; and it survives a restart, checked.
  assert.deepEqual(request().described, { body: "My own words." });
  assert.deepEqual(parseSaved(JSON.parse(JSON.stringify(request())), 1)?.described, { body: "My own words." });
  assert.equal(parseSaved({ ...JSON.parse(JSON.stringify(request())), described: "x" }, 1)?.described, undefined);
});

test("several turns are shortened, a lane's stay in its list item, and a rewound turn is left out", () => {
  const items = (texts: string[]) => texts.flatMap((text, index) => [
    { kind: "agent", id: `a${index}`, text }, { kind: "turn", id: `d${index}`, thread: "x", number: index + 1 },
  ]);
  const lane = (id: string, name: string, texts: string[]) => ({ id, threadId: id, name, writes: true, thread: { items: items(texts), task: { files: 1 } } });
  const long = `First part.\n\n${"word ".repeat(200)}`;
  const request = { title: "T", instruction: "x", issue: null, lanes: [lane("one", "Claude", [long, "Two.\n\nMore.", "Rewound."]), lane("two", "Codex", ["Only."])] } as unknown as Request;
  const turns = {
    one: parseTurns(listed([turn(1, ["a"]), turn(2, ["b"]), turn(3, ["c"], "abandoned")]))!, two: parseTurns(listed([turn(1, ["a"])]))!,
  };
  assert.equal(generateDraft(request, turns).body, "- Claude: First part.\n\n  Two.\n\n  More.\n- Codex: Only.");
  // Without the engine's turns it is each lane's last answer, as before.
  assert.equal(generateDraft(request).body, "- Claude: Rewound.\n- Codex: Only.");
  // Of several, each says what it did in a few words that stay in its list item; the details are in the diff. One alone says all.
  const detailed = "The base runs.\n\nI didn't try the menu.\n- One\n- Two\n\n## Implementation details\n- **Setup:** React.";
  const said = (lanes: typeof request.lanes) => ({ ...request, lanes: lanes.map((lane, index) => (index ? lane : { ...lane, thread: { ...lane.thread!, items: [{ kind: "agent" as const, id: "long", at: 1, text: detailed }] } })) });
  assert.equal(generateDraft(said(request.lanes)).body, "- Claude: The base runs.\n\n  I didn't try the menu.\n  - One\n  - Two\n- Codex: Only.");
  assert.equal(generateDraft(said(request.lanes.slice(0, 1))).body, detailed);
  // A lane whose whole change was reverted isn't in the pull request, so its work isn't described.
  request.lanes[0]!.thread!.task!.files = 0;
  assert.equal(generateDraft(request, turns).body, "Only.");
  // The answers still name a reverted file as changed, so the description says it isn't there.
  const back = { ...turns, two: { ...turns.two, reverted: ["src/App.jsx", "b.ts"] } };
  assert.equal(generateDraft(request, back).body, "Changed: a, b\n\nLeft out before publishing: src/App.jsx, b.ts.");
  (request.lanes[1]!.thread!.items[0] as { text: string }).text = "Changed App.jsx and the README.";
  assert.equal(generateDraft(request, back).body,
    "Changed: a, b\n\nLeft out before publishing: src/App.jsx, b.ts.");
});

test("a follow-up's commit tells only of the round, and only of the files in it", () => {
  const lane = (id: string, status: string, text: string) => ({ id, threadId: id, name: id, writes: true,
    thread: { task: { files: 1, status }, items: [{ kind: "agent", id: "a", text: "First round." }, { kind: "turn", id: "t1", number: 1 }, { kind: "agent", id: "b", text }, { kind: "turn", id: "t2", number: 2 }] } });
  const request = { lanes: [lane("one", "needsReview", "I made both changes:\n\n- a.ts: shorter\n- b.ts: gone\n\nNo tests."), lane("two", "complete", "Old work.")] } as unknown as Request;
  const turns = { one: parseTurns(listed([turn(1, ["a.ts"]), turn(2, ["a.ts", "b.ts"])]))!, two: parseTurns(listed([turn(1, ["c.ts"]), turn(2, ["c.ts"])]))! };
  assert.equal(roundNote(request, turns, ["a.ts"]), "- a.ts: shorter\n\nLeft out before publishing: b.ts.");
  assert.equal(roundNote(request, turns, ["web/a.ts", "web/b.ts"]), "I made both changes:\n\n- a.ts: shorter\n- b.ts: gone\n\nNo tests.");
});

test("a description claims only what the pull request has", () => {
  const said = (text: string) => ({
    id: "r", title: "Two changes", instruction: "Two changes", createdAt: "", projectId: "p1", agentIds: [],
    lanes: [{ threadId: "one", name: "Claude", writes: true, role: "writer", task: null, startedAt: null, thread: { task: { files: 1 }, items: [{ kind: "agent", id: "a", text }, { kind: "turn", id: "t", number: 1 }] } }],
  }) as unknown as Request;
  const turns = { one: parseTurns(listed([turn(1, ["src/App.jsx", "README.md"])]))! };
  const body = "I made both changes:\n\n- `src/App.jsx`: the button text changed\n  and its label too\n- README.md: a line on how to start it\n\nI ran no tests.";
  // Nothing was put back.
  assert.equal(generateDraft(said(body), turns, ["src/App.jsx", "README.md"]).body, body);
  // Seen live: put back by hand, so only the pull request's own files say so.
  const less = "- README.md: a line on how to start it\n\nLeft out before publishing: src/App.jsx.";
  assert.equal(generateDraft(said(body), turns, ["README.md"]).body, less);
  // A project in a folder of its repository.
  assert.equal(generateDraft(said(body), turns, ["web/README.md"]).body, less);
  // Reverted in Review: the same, before the files are known.
  assert.equal(generateDraft(said(body), { one: { ...turns.one, reverted: ["src/App.jsx"] } }).body, less);
  // An item about both isn't certain, nor is a list in code or a sentence of its own.
  for (const text of ["- App.jsx reads README.md", "Run:\n```\n- README.md\n```", "Wrote the README.md."]) {
    assert.equal(generateDraft(said(text), turns, ["README.md"]).body, "Changed: README.md\n\nLeft out before publishing: src/App.jsx.");
  }
  // Seen live, in a build that looked for wording: the plan's summary, "both edits" and the last sentence still claimed it.
  const seen = { ...said("I made both edits and didn't run the page or any checks.\n\n- `README.md`: the pricing line is under the heading\n- `index.html`: the page title is \"Pricing test\"\n\nThe title only shows in the browser tab, not on the page."),
    proposal: { status: "one_agent", summary: "Add the line about pricing to the README and change the page title in the index page to \"Pricing test\"." } } as unknown as Request;
  const both = { one: parseTurns(listed([turn(1, ["README.md", "index.html"])]))! };
  const live = "- `README.md`: the pricing line is under the heading\n\nLeft out before publishing: index.html.";
  assert.equal(generateDraft(seen, both, ["README.md"]).body, live);
  assert.equal(roundNote(seen, both, ["README.md"]), live);
  assert.match(generateDraft(seen, both, ["README.md", "index.html"]).body, /^Add the line[^]+I made both edits[^]+browser tab/);
});

test("the review's description follows the files its check lists", async () => {
  const { store, say, now, request } = await reviewing();
  say("I made both changes:\n\n- a.ts: a new button\n- b.ts: a new line");
  // b.ts was changed by the turn and put back by hand: only the check's own list says so.
  now(["a.ts"], listed([turn(1, ["a.ts", "b.ts"])]));
  await store.review(request().id);
  await settle();
  assert.equal(request().publication?.body, "- a.ts: a new button\n\nLeft out before publishing: b.ts.");
  store.editPublication(request().id, { body: "Mine, about b.ts." });
  await store.checkPublish(request().id);
  assert.equal(request().publication?.body, "Mine, about b.ts.");
  // Written after b.ts was left out: nothing to check. Leaving out another one asks for a look, also after a restart.
  assert.deepEqual(request().described, { body: "Mine, about b.ts.", leftOut: ["b.ts"] });
  assert.deepEqual(parseSaved(JSON.parse(JSON.stringify(request())), 1)?.described, request().described);
});

test("what is certain of an answer goes by its files", () => {
  const files = outcome(["index.html", "docs/index.html", "a.ts", "app/(shop)/page.tsx", "z.ts"], ["index.html"], ["docs/index.html", "a.ts", "app/(shop)/page.tsx", "z.ts"]);
  assert.deepEqual(files, { kept: ["docs/index.html", "a.ts", "app/(shop)/page.tsx", "z.ts"], gone: ["index.html"], partly: [] });
  // What is under a kept item stays, code too, but for its own item about the file left out; a grouping line goes.
  const answer = ["Done:", "", "1. index.html: a title", "   - a.ts: only for it", "2. Pages", "   - [docs/index.html](docs/index.html): a link", "     that goes on",
    "3. `a.ts`: a helper", "   ```ts", "   - index()", "", "", "   x", "   ```", "   - tested", "   - used by index.html", "   - exported", "", "And index.html again."].join("\n");
  assert.equal(certain([answer, "- app/(shop)/page.tsx: a page\n- index.html and z.ts: a script"], files),
    ["- [docs/index.html](docs/index.html): a link", "  that goes on", "- `a.ts`: a helper", "   ```ts", "   - index()", "", "", "   x", "   ```", "   - tested", "   - exported",
      "- app/(shop)/page.tsx: a page", "", "Also changed: z.ts", "", "Left out before publishing: index.html."].join("\n"));
  // Only its name: it could be the one that was left out.
  assert.equal(certain(["- index.html: a title"], { kept: ["docs/index.html"], gone: ["index.html"], partly: [] }), "Changed: docs/index.html\n\nLeft out before publishing: index.html.");
  // Some of its lines were reverted: it is in the change, and what the answer says of it isn't certain.
  assert.equal(certain(["- a.ts: a helper\n- b.ts: a test"], outcome(["a.ts", "b.ts"], ["a.ts"], ["web/a.ts", "web/b.ts"])),
    "- b.ts: a test\n\nAlso changed: a.ts\n\nLeft out before publishing: part of a.ts.");
  // However long the items are, the lines about files are there.
  const long = certain(Array.from({ length: 30 }, () => `- a.ts: ${"word ".repeat(200)}`), { kept: ["a.ts"], gone: ["b.ts"], partly: [] });
  assert.ok(long.length < 16_000 && long.endsWith("Left out before publishing: b.ts."));
});

test("words that aren't rewritten get a hint", () => {
  const files = outcome(["index.html", "a.ts"], [], ["a.ts"]);
  assert.deepEqual(toCheck("Change index.html and a.ts", null, files), ["The title names index.html, which was left out. Check it before you publish."]);
  assert.deepEqual(toCheck("Change a.ts", null, files), []);
  assert.deepEqual(toCheck("Change a.ts", [], files), ["You wrote the description before leaving out changes in index.html. Check that it still fits."]);
  assert.deepEqual(toCheck("Change a.ts", ["index.html"], files), []);
  assert.deepEqual(toCheck("Change index.html", [], outcome(["index.html"], [], ["index.html"])), []);
});
