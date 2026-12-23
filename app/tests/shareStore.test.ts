import assert from "node:assert/strict";
import test from "node:test";

import type { SecretFinding } from "../src/model/attachments.ts";
import { markdownOf } from "../src/model/shareSession.ts";
import type { SharePort } from "../src/shareStore.ts";
import { shareTeam } from "../src/shareStore.ts";
import { createStore, type Ports } from "../src/store.ts";

const project = { id: "p1", name: "acme-web", root: "/Users/adapark/acme-web" };
const link = { share: "s1", project: "tp1", name: "acme-web", teamTitle: "Acme", role: "commenter", localProjectIds: ["p1"] };
const settled = async () => { for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

async function harness(overrides: Partial<Ports> = {}, signedIn = true) {
  let id = 0;
  const sent: { request: string; parts: readonly string[] }[] = [], saved: [string, string][] = [], removed: string[] = [];
  let list: unknown[] = [];
  const sessionShare: SharePort = {
    list: async () => list,
    send: async (request, share, project, parts) => {
      sent.push({ request, parts });
      const row = { request, share, project, messages: parts.length, sent: parts.length, at: 1_000 };
      list = [row];
      return row;
    },
    remove: async (request) => { removed.push(request); list = []; },
    save: async (name, text) => { saved.push([name, text]); return true; },
  };
  const store = createStore({
    accountState: async () => ({ signedIn, userId: signedIn ? "u1" : null, email: null }), engineStatus: async () => ({ state: "ready", message: null }), listProjects: async () => [project],
    signOut: async () => {}, workList: async () => ({ work: [] }), planRequest: async () => ({ planner: "none" }),
    start: async () => ({}), answer: async () => ({}), approvePlan: async () => ({}), steer: async () => ({}), stop: async () => ({}), archive: async () => {},
    newID: () => `t${++id}`, now: () => 1_000, sessionShare,
    sharing: async (action: string) => (action === "teamProjects" ? { projects: [] } : { members: [{ user: "11111111-1111-4111-8111-111111111111", name: "Ada", role: "owner" }] }),
    scan: async (text: string) => text.split("\n").flatMap((line, index): SecretFinding[] => (line.includes("npm_") ? [{ file: "selection.txt", kind: "npm_token", confidence: "high", line: index + 1 }] : [])),
    changes: { diff: async () => ({ files: [{ path: "src/a.ts", change: "modified", added: 1, removed: 0 }], truncated: false }), fileDiff: async () => ({ diff: "+const a = 1;" }) },
    ...overrides,
  } as unknown as Ports);
  await store.load();
  await settled();
  const request = await store.startThread(project, "Fix the totals", "auto" as never);
  await settled();
  const lane = store.get().requests[request]!.lanes[0]!.threadId;
  store.notification("thread.activity", { thread: lane, kind: "narration", text: "Token npm_12345678\nLooked at /Users/adapark/other/x.ts" });
  store.notification("thread.activity", { thread: lane, kind: "narration", text: "The totals add up." });
  store.notification("thread.task", { thread: lane, status: "needsReview", state: "readyForReview", files: 1, added: 1, removed: 0 });
  return { store, request, lane, sent, saved, removed };
}

test("what is on screen is what is sent, copied and saved", async () => {
  const { store, request, sent, saved } = await harness({ sharing: async (action: string) => (action === "teamProjects" ? { projects: [link] } : { members: [{ user: "22222222-2222-4222-8222-222222222222", name: "Bo", role: "editor" }] }) });
  Object.assign(store.get(), { teamProjects: [link] });
  await store.shares.open(request);
  await settled();
  let sheet = store.get().shares.sheet!;
  assert.deepEqual([sheet.options, sheet.to?.team, sheet.people], [{ whole: false, code: false }, "Acme", ["Bo"]]);
  assert.ok(sheet.text!.parts.join().includes("The totals add up.") && !sheet.text!.parts.join().includes("Looked at"));

  await store.shares.choose({ whole: true, code: true });
  sheet = store.get().shares.sheet!;
  const shown = sheet.text!.parts;
  assert.ok(shown.join().includes("+const a = 1;") && shown.join().includes("Looked at [path outside the project]"));
  assert.ok(!/npm_|adapark/u.test(shown.join()));
  assert.equal(sheet.text!.removals.length, 1);
  await store.shares.saveFile();
  await store.shares.share();
  assert.deepEqual(sent, [{ request, parts: shown }]);
  assert.deepEqual(saved, [["fix-the-totals.md", markdownOf(shown)]]);
  assert.equal(store.get().shares.sheet!.done, "Shared with Acme.");
  assert.equal(store.get().shares.shared[request]!.messages, shown.length);
});

test("a shared session is removed from the sheet, and known again after a restart", async () => {
  const { store, request, removed } = await harness();
  Object.assign(store.get(), { teamProjects: [link] });
  await store.shares.open(request);
  await store.shares.share();
  store.shares.close();
  await store.shares.open(request);
  await settled();
  assert.ok(store.get().shares.shared[request]);
  await store.shares.remove();
  assert.deepEqual([removed, store.get().shares.shared], [[request], {}]);
});

test("without an account or a team nothing can be sent, and copy and save still work", async () => {
  const { store, request, sent, saved } = await harness({}, false);
  await store.shares.open(request);
  const sheet = store.get().shares.sheet!;
  assert.equal(sheet.to, null);
  assert.match(sheet.why!, /Sign in/u);
  assert.ok(sheet.text);
  await store.shares.share();
  await store.shares.saveFile();
  assert.deepEqual([sent.length, saved.length], [0, 1]);
});

test("the place is the one team project of the folder, for anyone who may write in its chat", () => {
  const request = { projectId: "p1" };
  assert.equal(shareTeam(request, [link]).to?.team, "Acme");
  assert.match(shareTeam(request, []).why!, /isn’t linked/u);
  assert.match(shareTeam(request, [link, { ...link, project: "tp2" }]).why!, /Several/u);
  assert.match(shareTeam(request, [{ ...link, role: "viewer" }]).why!, /Viewers/u);
});

test("a check that fails, or an engine without one, shares nothing", async () => {
  const failing = await harness({ scan: async () => { throw { reason: "engineUnavailable", message: "No engine." }; } });
  await failing.store.shares.open(failing.request);
  assert.equal(failing.store.get().shares.sheet!.text, null);
  assert.match(failing.store.get().shares.sheet!.problem!, /couldn’t check this/u);
  await failing.store.shares.share();
  await failing.store.shares.saveFile();
  assert.deepEqual([failing.sent, failing.saved], [[], []]);
});

test("code that can’t be read turns its switch off, says so and leaves the rest", async () => {
  const { store, request } = await harness({ changes: { diff: async () => { throw { reason: "notFound", message: "" }; }, fileDiff: async () => ({}) } });
  await store.shares.open(request);
  await store.shares.choose({ code: true });
  const sheet = store.get().shares.sheet!;
  assert.equal(sheet.options.code, false);
  assert.match(sheet.codeOff!, /can’t be read/u);
  assert.ok(sheet.text);
});

test("the whole history reads the pages kept on disk, and refuses a part of it", async () => {
  const item = { kind: "agent", id: "old", text: "From the disk" };
  for (const [answer, found] of [[{ items: [item], from: 0 }, true], [null, false]] as const) {
    const { store, request, lane } = await harness({ laneHistory: async () => answer });
    const now = store.get().requests[request]!;
    Object.assign(now.lanes.find((each) => each.threadId === lane)!.thread!, { earlier: 1 });
    await store.shares.open(request);
    await store.shares.choose({ whole: true });
    const sheet = store.get().shares.sheet!;
    if (found) assert.ok(sheet.text!.parts.join().includes("From the disk"));
    else assert.match(sheet.problem!, /earlier messages can’t be read/u);
  }
});

test("a later choice wins over a slower earlier one", async () => {
  let release: () => void = () => {};
  const { store, request } = await harness({ changes: { diff: () => new Promise((resolve) => { release = () => resolve({ files: [], truncated: false }); }), fileDiff: async () => ({}) } });
  await store.shares.open(request);
  const slow = store.shares.choose({ code: true });
  await settled();
  await store.shares.choose({ code: false });
  release();
  await slow;
  assert.equal(store.get().shares.sheet!.options.code, false);
  assert.ok(store.get().shares.sheet!.text);
});

test("Export your data writes every request with the pages kept on disk, and says what couldn’t be read", async () => {
  const item = { kind: "agent", id: "old", text: "From the disk" };
  for (const [answer, unread] of [[{ items: [item], from: 0 }, 0], [null, 1]] as const) {
    const wrote = new Map<string, string>();
    const diagnostics = { exportBegin: async (day: string) => { assert.match(day, /^\d{4}-\d\d-\d\d$/); return "Vix Code export"; }, exportWrite: async (name: string, text: string) => void wrote.set(name, text) };
    const { store, request, lane } = await harness({ laneHistory: async () => answer, diagnostics: diagnostics as never });
    Object.assign(store.get().requests[request]!.lanes.find((each) => each.threadId === lane)!.thread!, { earlier: 1 });
    assert.deepEqual(await store.exportEverything({ commands: [], presets: [] }, () => {}), { ok: true, folder: "Vix Code export", unread });
    const file = [...wrote].find(([name]) => name.startsWith("requests/"))!;
    assert.equal(file[1].includes("From the disk"), unread === 0);
    assert.equal(file[1].includes("couldn’t be read"), unread === 1);
    assert.ok(wrote.has("readme.md") && wrote.has("requests.json"));
  }
});

test("a cancelled export writes nothing, and a failed one says why", async () => {
  let writes = 0;
  const port = (begin: () => Promise<string | null>) => ({ exportBegin: begin, exportWrite: async () => { writes += 1; throw { reason: "storage", message: "No room." }; } }) as never;
  const cancelled = await harness({ diagnostics: port(async () => null) });
  assert.deepEqual(await cancelled.store.exportEverything({ commands: [], presets: [] }, () => {}), { ok: true, folder: null, unread: 0 });
  assert.equal(writes, 0);
  const failed = await harness({ diagnostics: port(async () => "Folder") });
  assert.deepEqual(await failed.store.exportEverything({ commands: [], presets: [] }, () => {}), { ok: false, message: "No room." });
  assert.equal(writes, 1);
});
