import assert from "node:assert/strict";
import { test } from "node:test";

import { createLocalBots, emptyLocalBots, readStarted, type BotsPort, type LocalBots } from "../src/localBotStore.ts";
import { formOf, WAITING_TEMPLATES } from "../src/model/localBots.ts";

const BOT = "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f";
const PROJECT = "11111111-2222-4333-8444-555555555555";
const entry = (extra: Record<string, unknown> = {}) => ({
  id: BOT, name: "CI watch", project: { id: PROJECT, name: "atlas", root: "/x" }, sources: [{ kind: "github" }],
  schedule: { cadence: "hourly", minute: 0 }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 6, enabled: true, face: { seed: BOT },
  state: "idle", unread: 2, runsToday: 1, ...extra,
});
const message = (id: string, at: number, extra: Record<string, unknown> = {}) =>
  ({ id, at, from: "bot", kind: "digest", text: "One check failed on #42.", read: [{ kind: "github", state: "ready" }], ...extra });

function setup(answers: Partial<Record<keyof BotsPort, (...args: unknown[]) => unknown>>, context: { available?: boolean; viewing?: string | null; memoryAvailable?: boolean } = {}) {
  let state: LocalBots = emptyLocalBots;
  const calls: [string, unknown[]][] = [];
  const kept = new Map<string, string>();
  const port = new Proxy({} as BotsPort, {
    get: (_, name: string) => async (...args: unknown[]) => {
      calls.push([name, args]);
      const answer = answers[name as keyof BotsPort];
      if (!answer) throw { reason: "botNotFound" };
      return answer(...args);
    },
  });
  const controls = createLocalBots(
    { bots: port, newID: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", now: () => 1000,
      preferences: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) } },
    () => ({ localBots: state, available: context.available ?? true, viewing: context.viewing ?? null, projects: [{ id: PROJECT }], memoryAvailable: context.memoryAvailable }),
    (change) => { state = { ...state, ...change }; },
  );
  return { controls, calls, get: () => state, kept };
}

test("an engine without botsV1 is asked nothing", async () => {
  const { controls, calls } = setup({}, { available: false });
  await controls.load();
  await controls.sources({ project: PROJECT });
  assert.deepEqual(calls, []);
});

test("loading reads the list; a run that ended since is kept as one the window saw", async () => {
  let answer = { bots: [entry({ lastRunAt: 100, lastOutcome: "message" })] };
  const { controls, get } = setup({ list: () => answer });
  await controls.load();
  assert.equal(get().list[0]!.unread, 2);
  assert.deepEqual(get().observed, {});
  answer = { bots: [entry({ lastRunAt: 200, lastOutcome: "quiet" })] };
  await controls.load();
  answer = { bots: [entry({ lastRunAt: 300, lastOutcome: "quietHours", state: "held" })] };
  await controls.load();
  assert.deepEqual(get().observed[BOT], [{ at: 200, outcome: "quiet" }]);
});

test("opening a home reads its conversation and sources, and clears unread", async () => {
  const { controls, calls, get } = setup({
    list: () => ({ bots: [entry()] }),
    messages: () => ({ messages: [message("m1", 10)], more: true }),
    sources: () => ({ sources: [{ kind: "github", state: "notSignedIn", detail: "Run gh auth login in Terminal." }] }),
    read: () => ({ ok: true }),
  });
  await controls.load();
  await controls.open(BOT);
  assert.deepEqual(get().messages[BOT]!.items.map((m) => m.id), ["m1"]);
  assert.equal(get().messages[BOT]!.more, true);
  assert.equal(get().sources[BOT]!.items[0]!.state, "notSignedIn");
  assert.equal(get().list[0]!.unread, 0);
  assert.deepEqual(calls.filter(([n]) => n !== "list").map(([n, a]) => [n, a]),
    [["messages", [BOT, undefined]], ["sources", [{ bot: BOT }]], ["read", [BOT]]]);
});

test("older messages come before the first one shown", async () => {
  const { controls, calls, get } = setup({
    messages: (_bot, before) => (before ? { messages: [message("m0", 5)], more: false } : { messages: [message("m1", 10)], more: true }),
  });
  await controls.messages(BOT);
  await controls.older(BOT);
  assert.deepEqual(get().messages[BOT]!.items.map((m) => m.id), ["m0", "m1"]);
  assert.deepEqual(calls.at(-1), ["messages", [BOT, "m1"]]);
});

test("a new message is appended once; the home being looked at clears it", async () => {
  const { controls, calls, get } = setup({
    list: () => ({ bots: [entry()] }), messages: () => ({ messages: [message("m1", 10)], more: false }), read: () => ({}),
  }, { viewing: BOT });
  await controls.load();
  await controls.messages(BOT);
  controls.notification("bots.message", { bot: BOT.toUpperCase(), message: message("m2", 20) });
  controls.notification("bots.message", { bot: BOT, message: message("m2", 20) });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(get().messages[BOT]!.items.map((m) => m.id), ["m1", "m2"]);
  assert.ok(calls.some(([n]) => n === "read"));
});

test("a note is appended from the answer (the engine sends no notice for it)", async () => {
  const { controls, get } = setup({ note: (_b, text) => ({ message: { id: "n1", at: 30, from: "person", kind: "note", text, read: [] } }) });
  assert.equal(await controls.note(BOT, "  Less about dependency updates. "), true);
  assert.deepEqual(get().messages[BOT]!.items.map((m) => [m.from, m.text]), [["person", "Less about dependency updates."]]);
  assert.equal(await controls.note(BOT, "   "), false);
});

test("Useful marks apply at once and go back when the engine refuses", async () => {
  let refuse = false;
  const { controls, get } = setup({
    messages: () => ({ messages: [message("m1", 10)], more: false }),
    rate: () => { if (refuse) throw { reason: "messageNotFound" }; return {}; },
  });
  await controls.messages(BOT);
  await controls.rate(BOT, "m1", true);
  assert.equal(get().messages[BOT]!.items[0]!.useful, true);
  refuse = true;
  await controls.rate(BOT, "m1", false);
  assert.equal(get().messages[BOT]!.items[0]!.useful, true);
  assert.equal(get().said[BOT]!.word, "That message isn’t there any more.");
});

test("Run now's refusal reads in words on the bot; one control at a time", async () => {
  const { controls, calls, get } = setup({ list: () => ({ bots: [entry()] }), run: () => { throw { reason: "dailyCap" }; } });
  await Promise.all([controls.run(BOT), controls.run(BOT)]);
  assert.equal(calls.filter(([n]) => n === "run").length, 1);
  assert.match(get().said[BOT]!.word, /daily cap/);
  assert.deepEqual(get().pending, {});
});

test("New bot: a starting point fills the record; a problem is said before anything is sent", async () => {
  const { controls, calls, get } = setup({ save: () => ({}), list: () => ({ bots: [] }) });
  controls.openSheet();
  assert.equal(get().sheet!.form, null);
  controls.chooseTemplate("blank", PROJECT);
  assert.equal(await controls.saveSheet(), null);
  assert.equal(get().sheet!.problem, "Give it a name.");
  controls.chooseTemplate("ci", PROJECT);
  assert.equal(get().sheet!.form!.name, "CI watch");
  controls.editSheet({ enabled: false });
  const id = await controls.saveSheet();
  assert.equal(id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  const saved = calls.find(([n]) => n === "save")![1][0] as Record<string, unknown>;
  assert.equal(saved.enabled, false);
  assert.equal(saved.project, PROJECT);
  assert.deepEqual(saved.sources, [{ kind: "github" }]);
  assert.equal(get().sheet, null);
});

test("New bot: an idea waiting for connectors makes no form, whichever way it is asked for", () => {
  const { controls, get } = setup({ list: () => ({ bots: [] }) });
  for (const idea of WAITING_TEMPLATES) {
    // Its id isn't a template's: the type refuses it, and the store refuses it again at run time.
    controls.openSheet(idea.id as never, PROJECT);
    assert.equal(get().sheet!.form, null, idea.id);
    controls.chooseTemplate(idea.id as never, PROJECT);
    assert.equal(get().sheet!.form, null, idea.id);
  }
});

test("saving settings checks the form first, then says Saved", async () => {
  const { controls, calls, get } = setup({ save: () => ({}), list: () => ({ bots: [entry()] }) });
  await controls.load();
  const form = formOf(get().list[0]!);
  assert.equal(await controls.save({ ...form, dailyCap: 9 }), false);
  assert.equal(calls.filter(([n]) => n === "save").length, 0);
  assert.equal(await controls.save({ ...form, name: "CI" }), true);
  assert.equal(get().said[BOT]!.word, "Saved.");
});

test("requests started from suggestions are remembered by id across launches", () => {
  const { controls, get, kept } = setup({});
  controls.started(BOT, "m1:0", "req-1");
  controls.started(BOT, "m1:0", "req-2");
  assert.deepEqual(get().started[BOT], [{ suggestion: "m1:0", request: "req-2" }]);
  assert.deepEqual(readStarted(kept.get("botSuggestionsStarted") ?? null), { [BOT]: [{ suggestion: "m1:0", request: "req-2" }] });
  assert.deepEqual(readStarted("not json"), {});
  assert.deepEqual(readStarted(JSON.stringify({ a: [{ suggestion: 1 }], b: "x" })), {});
});


test("Activity's mark as seen clears a bot's unread without opening its home", async () => {
  const { controls, calls, get } = setup({ list: () => ({ bots: [entry()] }), read: () => ({ ok: true }) });
  await controls.load();
  await controls.read(BOT);
  assert.equal(get().list[0]!.unread, 0);
  assert.deepEqual(calls.filter(([name]) => name !== "list"), [["read", [BOT]]]);
  // Nothing unread: the engine isn't asked again.
  await controls.read(BOT);
  assert.equal(calls.filter(([name]) => name === "read").length, 1);
});

const noteLine = (id: string, text = "Mira is away", from = "bot") => ({ id, text, at: 1, from });

test("a bot's notes: read, written, removed one or all; each answer is what is left", async () => {
  let kept = [noteLine("a"), noteLine("b", "Bob reviews the API")];
  const { controls, calls, get } = setup({
    memory: () => ({ lines: kept }),
    memoryAdd: (_b, text) => ({ lines: (kept = [...kept, noteLine("c", String(text), "person")]) }),
    memoryRemove: (_b, line) => ({ lines: (kept = kept.filter((l) => l.id !== line)) }),
    memoryClear: () => ({ lines: (kept = []) }),
  }, { memoryAvailable: true });
  await controls.memory(BOT);
  assert.deepEqual(get().memory[BOT]!.lines.map((l) => l.id), ["a", "b"]);
  assert.equal(await controls.remember(BOT, "  Away on Friday "), true);
  assert.deepEqual(calls.at(-1), ["memoryAdd", [BOT, "Away on Friday"]]);
  assert.equal(get().memory[BOT]!.lines.at(-1)!.from, "person");
  await controls.forget(BOT, "a");
  assert.deepEqual(get().memory[BOT]!.lines.map((l) => l.id), ["b", "c"]);
  await controls.forgetAll(BOT);
  assert.deepEqual(get().memory[BOT], { loading: false, lines: [], error: null, busy: false });
});

test("a note that isn't kept says why and leaves the rest; nothing is sent for a bad line", async () => {
  const { controls, calls, get } = setup({ memory: () => ({ lines: [noteLine("a")] }), memoryAdd: () => { throw { reason: "memorySecret" }; } }, { memoryAvailable: true });
  await controls.memory(BOT);
  assert.equal(await controls.remember(BOT, "the key is hidden"), false);
  assert.match(get().memory[BOT]!.error!, /password or a key/);
  assert.equal(get().memory[BOT]!.lines.length, 1);
  assert.equal(await controls.remember(BOT, "a\nb"), false);
  assert.equal(calls.filter(([n]) => n === "memoryAdd").length, 1);
});

test("an engine without botMemoryV1 is asked nothing about it", async () => {
  const { controls, calls } = setup({ memory: () => ({ lines: [] }) });
  assert.equal(await controls.memory(BOT), false);
  assert.equal(await controls.remember(BOT, "x"), false);
  assert.deepEqual(calls, []);
});

test("notes on screen are read again when a run ends", async () => {
  let kept = [noteLine("a")];
  const { controls, get } = setup({ list: () => ({ bots: [entry()] }), memory: () => ({ lines: kept }) }, { memoryAvailable: true, viewing: BOT });
  await controls.memory(BOT);
  kept = [noteLine("a"), noteLine("b")];
  controls.notification("bots.changed", {});
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(get().memory[BOT]!.lines.map((l) => l.id), ["a", "b"]);
});
