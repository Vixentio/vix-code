import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { newThread } from "../src/model/thread.ts";
import { createRemotes, keptRequests, remoteWord, resumes, STOPPED_THERE, type RemoteAsk, type RemoteLook, type RemotePort } from "../src/remote/remotes.ts";

const STUDIO = "00000000-0000-4000-8000-0000000000c2", OTHER = "00000000-0000-4000-8000-0000000000c3";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const READY: RemoteLook = { refused: null, ready: true, size: 30_000_000, folder: "~/.vix-code/engine/abc" };
const CLAUDE = { kind: "claudeCode", name: "Claude Code", version: "2.1", asksFirst: true };
const task = (state: string, status: string, more = {}) => ({ task: "t", state, status, title: "Add hi", files: 1, added: 1, removed: 0, at: 5000, ...more });
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); };

function fake(change: Partial<RemotePort> = {}) {
  const calls: string[] = [];
  const kept: Record<string, unknown> = {};
  let made = 0;
  const later: (() => void)[] = [];
  const note = (name: string, ...rest: unknown[]) => { calls.push([name, ...rest.map((item) => (typeof item === "string" ? item : JSON.stringify(item)))].join(" ")); };
  const port: RemotePort = {
    connected: async () => [],
    check: async (machine) => { note("check", machine); return READY; },
    setUp: async (machine) => { note("setUp", machine); return READY; },
    removeEngine: async (machine) => note("removeEngine", machine),
    connect: async (machine) => { note("connect", machine); return { agents: [CLAUDE], lanes: [] }; },
    disconnect: async (machine) => note("disconnect", machine),
    start: async (machine, thread, start) => { note("start", machine, thread, start); return { branch: "vix/hi", copy: "~/.vix-code/data/x" }; },
    ask: async (ref, ask) => { note("ask", ref.machine, ref.thread, ask); return {}; },
    known: async (machine) => kept[machine] ?? null,
    keep: async (machine, known) => { kept[machine] = JSON.parse(JSON.stringify(known)); },
    now: () => 9000,
    newId: () => id(++made),
    later: (run) => void later.push(run),
    ...change,
  };
  return { port, calls, kept, saveNow: () => { while (later.length) later.shift()!(); } };
}
const START = { folder: "~/code/acme", instruction: "Add hi", mode: "alwaysAsk" as const, agent: "claudeCode" };
const never = () => assert.fail("the start was refused");

async function started(change: Partial<RemotePort> = {}) {
  const there = fake(change);
  const store = createRemotes(there.port);
  await store.open(STUDIO);
  const ref = store.start(STUDIO, START, never)!;
  await settle();
  const hear = (method: string, params: object, machine = STUDIO) => store.hear({ machine, method, params: { thread: ref.thread, ...params } });
  return { ...there, store, ref, hear };
}

test("opening a machine's page asks what it is and connects only when the engine is already there", async () => {
  const ready = fake();
  const store = createRemotes(ready.port);
  await store.open(STUDIO);
  assert.deepEqual(ready.calls, [`check ${STUDIO}`, `connect ${STUDIO}`]);
  assert.equal(store.machine(STUDIO).phase, "on");
  assert.deepEqual(store.machine(STUDIO).agents, [CLAUDE]);

  const fresh = fake({ check: async () => ({ ...READY, ready: false }) });
  const second = createRemotes(fresh.port);
  await second.open(STUDIO);
  await second.open(STUDIO);
  assert.equal(second.machine(STUDIO).phase, "setUp");
  assert.deepEqual(fresh.calls, [], "nothing is copied or started by looking");
  await second.setUp(STUDIO);
  assert.deepEqual(fresh.calls, [`setUp ${STUDIO}`, `connect ${STUDIO}`]);

  const linux = createRemotes(fake({ check: async () => ({ ...READY, ready: false, refused: "Agents run on Macs with Apple silicon." }) }).port);
  await linux.open(STUDIO);
  assert.deepEqual([linux.machine(STUDIO).phase, linux.machine(STUDIO).words], ["refused", "Agents run on Macs with Apple silicon."]);
  assert.equal(linux.start(STUDIO, START, never), null);
});

test("a request there is asked for by its machine and its thread, from the start to its changes", async () => {
  const { store, ref, calls, hear } = await started();
  assert.equal(calls.at(-1), `start ${STUDIO} ${id(1)} ${JSON.stringify(START)}`);
  hear("thread.task", task("running", "working"));
  hear("thread.question", { question: "q1", summary: "Edit hello.txt" });
  const now = () => store.request(ref)!;
  assert.equal(remoteWord(store.machine(STUDIO), now()).tone, "needs-you");
  assert.deepEqual([now().folder, now().copy, now().thread.branch], ["~/code/acme", "~/.vix-code/data/x", "vix/hi"]);

  await store.answer(ref, "q1", "allowOnce");
  await store.send(ref, " Go on ");
  await store.stop(ref);
  await store.read(ref, { ask: "fileDiff", path: "hello.txt" });
  const asked: RemoteAsk[] = [{ ask: "answer", question: "q1", answer: "allowOnce" }, { ask: "steer", text: "Go on" }, { ask: "stop" }, { ask: "fileDiff", path: "hello.txt" }];
  assert.deepEqual(calls.slice(-4), asked.map((ask) => `ask ${STUDIO} ${ref.thread} ${JSON.stringify(ask)}`));
  assert.ok(now().thread.items.some((item) => item.kind === "you" && item.text === "Go on"));

  // Stopped, a message starts it again.
  hear("thread.task", task("interrupted", "stopped", { at: 6000 }));
  assert.ok(resumes(now()));
  await store.send(ref, "");
  assert.equal(calls.at(-1), `ask ${STUDIO} ${ref.thread} {"ask":"resume","text":null}`);
});

test("Stop there ends with that engine's answer, is asked once, and waits for the event with an older one", async () => {
  const asks: ((answer: unknown) => void)[] = [];
  const { store, ref, calls, hear } = await started({ ask: () => new Promise((resolve) => { asks.push(resolve); }) });
  const now = () => store.request(ref)!.thread;
  hear("thread.task", task("awaitingPlanApproval", "draft", { attention: "planApproval", isDraft: true }));
  const stop = store.stop(ref);
  await store.stop(ref);
  assert.equal(asks.length, 1, "a second press sends nothing");
  asks[0]!({ ok: true, task: task("cancelled", "stopped") });
  await stop;
  assert.deepEqual([now().stopping, now().task?.status], [false, "stopped"]);

  hear("thread.task", task("executing", "working"));
  const older = store.stop(ref);
  asks[1]!({ ok: true });
  await older;
  assert.equal(now().stopping, true);
  hear("thread.task", task("cancelled", "stopped"));
  assert.equal(now().stopping, false);
  assert.equal(calls.filter((call) => call.startsWith("ask")).length, 0);
});

test("what one machine says never reaches another machine's request, even with the same thread and folder", async () => {
  const { store, ref } = await started();
  await store.open(OTHER);
  const before = store.request(ref);
  store.hear({ machine: OTHER, method: "thread.task", params: { thread: ref.thread, ...task("readyForReview", "needsReview") } });
  store.hear({ machine: "nobody", method: "thread.task", params: { thread: ref.thread, ...task("failed", "failed") } });
  assert.equal(store.request(ref), before);
  assert.equal(store.request({ machine: OTHER, thread: ref.thread }), undefined);
  // An event for a request this window doesn't know makes none.
  store.hear({ machine: STUDIO, method: "thread.task", params: { thread: id(77), ...task("running", "working") } });
  assert.deepEqual(store.machine(STUDIO).order, [ref.thread]);
});

test("a lost connection reads as not known, never as done or failed, and nothing reconnects by itself", async () => {
  const { store, ref, calls, hear } = await started();
  hear("thread.task", task("running", "working"));
  const before = calls.length;
  store.hear({ machine: STUDIO, method: "remote.away", params: { message: "studio.local didn’t answer." } });
  const machine = store.machine(STUDIO);
  assert.deepEqual([machine.phase, machine.words, machine.seen], ["away", "studio.local didn’t answer.", 9000]);
  assert.equal(remoteWord(machine, store.request(ref)!).word, "Not known");
  await store.open(STUDIO);
  await settle();
  assert.equal(calls.length, before);
  assert.equal(store.start(STUDIO, START, never), null);
});

test("Reconnect says what the engine there has: stopped, still asking, or gone", async () => {
  let lanes: unknown[] = [];
  const { store, ref, hear } = await started({ connect: async () => ({ agents: [CLAUDE], lanes }) });
  hear("thread.task", task("running", "working"));
  hear("thread.question", { question: "q1", summary: "Edit" });
  store.hear({ machine: STUDIO, method: "remote.away", params: { message: "Gone." } });
  lanes = [{ thread: ref.thread, name: "acme", branch: "vix/hi", copy: "~/.vix-code/data/x", agent: "claudeCode", mode: "alwaysAsk", task: task("interrupted", "stopped", { at: 8000 }), missing: null, stopped: true, question: null },
    { thread: id(50), name: "site", branch: null, agent: "codex", mode: "auto", task: task("awaitingPermission", "working"), missing: null, stopped: false, question: { question: "q9", summary: "Run npm test" } },
    { thread: "../../etc", name: "x" }];
  await store.connect(STUDIO);
  const request = store.request(ref)!;
  assert.equal(request.folder, "~/code/acme", "the folder the person typed stays");
  assert.ok(request.thread.items.every((item) => item.kind !== "question" || item.resolved));
  assert.equal(request.thread.items.filter((item) => item.kind === "notice" && item.text === STOPPED_THERE).length, 1);
  assert.ok(resumes(request));
  const found = store.request({ machine: STUDIO, thread: id(50) })!;
  assert.ok(found.thread.items.some((item) => item.kind === "question" && item.id === "q9" && !item.resolved));
  assert.equal(store.machine(STUDIO).order.length, 2);

  // Again: the notice isn't repeated; one the engine doesn't list is kept to read, and says so.
  lanes = [lanes[0]];
  await store.disconnect(STUDIO);
  await store.connect(STUDIO);
  assert.equal(store.request(ref)!.thread.items.filter((item) => item.kind === "notice").length, 1);
  const gone = store.request({ machine: STUDIO, thread: id(50) })!;
  assert.deepEqual([gone.gone, remoteWord(store.machine(STUDIO), gone).word], [true, "No longer there"]);
});

test("an event newer than the list the machine sent stays", async () => {
  let lanes: unknown[] = [];
  const { store, ref, hear } = await started({ connect: async () => ({ agents: [CLAUDE], lanes }) });
  hear("thread.task", task("readyForReview", "needsReview", { at: 8000 }));
  lanes = [{ thread: ref.thread, name: "acme", task: task("running", "working", { at: 7000 }) }];
  await store.disconnect(STUDIO);
  await store.connect(STUDIO);
  assert.equal(store.request(ref)!.thread.task?.state, "readyForReview");
});

test("a start that was refused gives the words back; one whose connection dropped waits for Reconnect", async () => {
  const refused = fake({ start: async () => { throw { reason: "invalidInput", message: "There’s no folder ~/code/acme on studio.local." }; } });
  const store = createRemotes(refused.port);
  await store.open(STUDIO);
  let said = "";
  store.start(STUDIO, START, (words) => { said = words; });
  await settle();
  assert.equal(said, "There’s no folder ~/code/acme on studio.local.");
  assert.deepEqual(store.machine(STUDIO).order, []);

  const { store: second, ref } = await started({ start: async () => { throw { reason: "remoteAway", message: "Gone." }; } });
  second.hear({ machine: STUDIO, method: "remote.away", params: { message: "Gone." } });
  assert.equal(remoteWord(second.machine(STUDIO), second.request(ref)!).word, "Not known");
  await second.connect(STUDIO);
  assert.equal(second.request(ref)!.gone, true);
});

test("Remove takes the copy there first, and keeps the request when that didn't work", async () => {
  let works = false;
  const { store, ref, hear } = await started({ ask: async () => { if (!works) throw { reason: "remoteSlow", message: "studio.local didn’t answer in time." }; return {}; } });
  hear("thread.task", task("readyForReview", "needsReview"));
  assert.equal(await store.remove(ref), false);
  assert.ok(store.request(ref));
  works = true;
  assert.equal(await store.remove(ref), true);
  assert.equal(store.request(ref), undefined);
});

test("what's known is kept by machine and read back while it's away; an answer for an old address is dropped", async () => {
  const { ref, hear, kept, saveNow, port } = await started();
  hear("thread.task", task("running", "working"));
  saveNow();
  const later = createRemotes(port);
  await later.load(STUDIO);
  assert.equal(later.request(ref)!.thread.task?.title, "Add hi");
  assert.equal(remoteWord(later.machine(STUDIO), later.request(ref)!).word, "Not known");
  assert.equal(later.machine(OTHER).order.length, 0);
  assert.ok(kept[STUDIO]);
  for (const bad of [null, 3, { requests: "x" }, { requests: [{ thread: { id: "../x", items: [], instruction: "" } }, { thread: { id: id(3) } }] }]) assert.deepEqual(keptRequests(STUDIO, bad, () => id(9)).order, []);

  let answer: (look: RemoteLook) => void = () => {};
  const slow = createRemotes(fake({ check: () => new Promise((resolve) => { answer = resolve; }) }).port);
  const open = slow.open(STUDIO);
  await settle();
  slow.drop(STUDIO);
  answer(READY);
  await open;
  assert.equal(slow.machine(STUDIO).phase, "new");
});

test("the words of a finished request stay true while its machine is away", () => {
  const thread = { ...newThread(id(1), "", "acme", "Add hi", 1), task: { ...task("readyForReview", "needsReview") } } as never;
  const request = { ref: { machine: STUDIO, thread: id(1) }, folder: null, mode: null, copy: null, thread, notice: id(2) };
  assert.equal(remoteWord({ phase: "away" }, request).word, remoteWord({ phase: "on" }, request).word);
});

// The wrong folder: a request there must have no way to a folder, a terminal pane, an editor or a command of this
// computer, even when both have "~/code/acme". Its page may use the machine terminal alone.
test("the pages of a request there reach no local command, project or file", () => {
  const pages = readFileSync(new URL("../src/ui/RemotePages.tsx", import.meta.url), "utf8");
  const store = readFileSync(new URL("../src/remote/remotes.ts", import.meta.url), "utf8");
  const imports = (source: string) => [...source.matchAll(/from "(\.[^"]+)"/g)].map((match) => match[1]!);
  assert.deepEqual(imports(store), ["../model/agents.ts", "../model/words.ts", "../model/thread.ts"]);
  assert.ok(!imports(pages).some((from) => /ipc\.ts|\/store\.ts|Publish|OpenIn|LaneTerminal|FilePane/.test(from)));
  // The local store is asked for two things only: which page is shown, and to show one.
  const used = new Set([...pages.matchAll(/\bstore\.(\w+)/g)].map((match) => match[1]));
  assert.deepEqual([...used].sort(), ["get", "show"]);
  assert.match(pages, /<DiffLines key=\{selected\} path=\{selected\} hunks=\{hunks\} remarks=\{NONE\} split=\{false\} ignoreSpace=\{false\} drafts=\{NO_DRAFTS\} add=\{nothing\} \/>/);
  // The lists and notifications get a notice's id alone; only the remote store turns it back into a machine and thread.
  const attention = readFileSync(new URL("../src/remote/attention.ts", import.meta.url), "utf8");
  assert.doesNotMatch(attention, /thread\.id|ref\.thread|question\.id/);
  const selectors = readFileSync(new URL("../src/ui/selectors.ts", import.meta.url), "utf8");
  assert.match(selectors, /\{ kind: "remote"; notice: string \}/);
  // The commands take a machine beside every thread, and none is the engine's of this computer.
  const ipc = readFileSync(new URL("../src/ipc.ts", import.meta.url), "utf8");
  const from = ipc.indexOf("  connected: ", ipc.indexOf("export const remotes"));
  const port = ipc.slice(from, ipc.indexOf("};", from));
  const commands = [...port.matchAll(/"(remote_\w+|\w+)"(?:, \{ (\w+))?/g)].filter((match) => match[1] !== "remote");
  assert.ok(commands.length >= 10);
  for (const [, command, first] of commands) assert.ok(command!.startsWith("remote_") && (command === "remote_connected" || first === "machine"), command);
});
