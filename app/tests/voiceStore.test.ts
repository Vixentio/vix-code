import assert from "node:assert/strict";
import { test } from "node:test";

import type { VoiceLanguage, VoiceSupport } from "../src/model/voice.ts";
import { createVoiceStore } from "../src/voiceStore.ts";

const ENGLISH: VoiceLanguage = { id: "en-US", name: "English (United States)", state: "ready" };
const GERMAN: VoiceLanguage = { id: "de-DE", name: "German (Germany)", state: "ready" };
const TURKISH: VoiceLanguage = { id: "tr-TR", name: "Turkish (Türkiye)", state: "missing" };
const settled = () => new Promise<void>((resolve) => setImmediate(resolve));

/** The core, as a stand-in: what it was asked, and its voice. */
function core({ support = "ready" as VoiceSupport, languages = [ENGLISH], chosen = null as string | null, holdStart = false } = {}) {
  const asked: string[] = [];
  let say: (message: unknown) => void = () => undefined;
  let release: (() => void) | null = null;
  const ticks = new Set<() => void>();
  let sessions = 0;
  let alive = true;
  let now = 1000;
  let kept = chosen;
  const store = createVoiceStore({
    support: async () => support,
    languages: async () => languages,
    start: async (language) => {
      const session = ++sessions;
      asked.push(`start ${session} ${language}`);
      if (holdStart) await new Promise<void>((resolve) => { release = resolve; });
      return session;
    },
    stop: async (session, settle) => { asked.push(`${settle ? "stop" : "end"} ${session}`); },
    here: async (session) => { asked.push(`here ${session}`); return alive; },
    openSettings: async (place) => { asked.push(`settings ${place}`); },
    onSaid: async (handler) => { say = handler; },
    every: (_ms, run) => { ticks.add(run); return () => { ticks.delete(run); }; },
    now: () => now,
    chosen: { get: () => kept, set: (id) => { kept = id; } },
  });
  return {
    store, asked, ticks,
    say: (session: number, event: string, more: object = {}) => say({ session, event, ...more }),
    release: () => release?.(),
    gone: () => { alive = false; },
    kept: () => kept,
  };
}

/** A message box as a stand-in: what was put into it. */
function box(room = Infinity) {
  const words: string[] = [];
  return { words, place: (said: string) => { words.push(said); return words.length <= room; } };
}

test("nothing opens before a press, and a press opens one recording", async () => {
  const { store, asked, say } = core();
  await store.begin();
  assert.equal(store.get().support, "ready");
  assert.deepEqual(asked, []);
  const { words, place } = box();
  await store.start("a", place);
  assert.deepEqual(asked, ["start 1 en-US"]);
  assert.equal(store.get().active?.phase, "starting");
  say(1, "asking");
  assert.equal(store.get().active?.phase, "asking");
  assert.equal(store.get().said, null, "nothing is listening yet");
  say(1, "listening");
  assert.deepEqual(store.get().active, { owner: "a", phase: "listening", heard: "", since: 1000 });
  assert.deepEqual(store.get().said, { owner: "a", words: "Listening" });
  say(1, "heard", { text: "fix the" });
  assert.equal(store.get().active?.heard, "fix the");
  assert.deepEqual(words, [], "words still being worked out stay out of the message");
  say(1, "words", { text: "Fix the login page." });
  assert.deepEqual(words, ["Fix the login page."]);
  assert.equal(store.get().active?.heard, "");
});

test("stopping closes the microphone, waits for the last words, and says so", async () => {
  const { store, asked, say } = core();
  await store.begin();
  const { words, place } = box();
  await store.start("a", place);
  say(1, "listening");
  void store.toggle("a", place);
  assert.equal(store.get().active?.phase, "settling");
  assert.deepEqual(store.get().said, { owner: "a", words: "Stopped listening" });
  assert.equal(asked.at(-1), "stop 1");
  say(1, "words", { text: "Last words." });
  say(1, "ended", { why: "stopped" });
  assert.deepEqual(words, ["Last words."]);
  assert.equal(store.get().active, null);
  assert.equal(store.get().problem, null);
});

test("words heard but not settled are kept however it ends", async () => {
  for (const why of ["stopped", "sleep", "time", "device", "failed"]) {
    const { store, say } = core();
    await store.begin();
    const { words, place } = box();
    await store.start("a", place);
    say(1, "listening");
    say(1, "heard", { text: "half a thought" });
    say(1, "ended", { why });
    assert.deepEqual(words, ["half a thought"], why);
    assert.equal(store.get().active, null);
    assert.equal(store.get().problem === null, why === "stopped", why);
  }
});

test("sending takes the words heard and ends it at once; late words go nowhere", async () => {
  const { store, asked, say, ticks } = core();
  await store.begin();
  const { words, place } = box();
  await store.start("a", place);
  say(1, "listening");
  say(1, "heard", { text: "and ship it" });
  assert.equal(store.leave("b"), "", "another box takes nothing");
  assert.equal(store.leave("a"), "and ship it");
  assert.equal(asked.at(-1), "end 1");
  assert.equal(store.get().active, null);
  assert.equal(ticks.size, 0);
  say(1, "words", { text: "And ship it." });
  say(1, "ended", { why: "stopped" });
  assert.deepEqual(words, []);
  assert.equal(store.leave("a"), "");
});

test("a button beside the box ends it with every word heard in the box", async () => {
  const { store, asked, say } = core();
  await store.begin();
  store.finish();
  const { words, place } = box();
  await store.start("a", place);
  say(1, "listening");
  say(1, "heard", { text: "from here" });
  store.finish();
  assert.deepEqual(words, ["from here"]);
  assert.equal(asked.at(-1), "end 1");
  assert.equal(store.get().active, null);
});

test("one recording at a time: another box's press ends the first, which keeps its words", async () => {
  const { store, asked, say } = core();
  await store.begin();
  const first = box();
  const second = box();
  await store.start("a", first.place);
  say(1, "listening");
  say(1, "heard", { text: "for a" });
  await store.start("b", second.place);
  assert.deepEqual(asked, ["start 1 en-US", "end 1", "start 2 en-US"]);
  say(1, "words", { text: "late" });
  say(2, "listening");
  say(2, "words", { text: "for b" });
  assert.deepEqual([first.words, second.words], [["for a"], ["for b"]]);
  store.stop("a");
  assert.equal(store.get().active?.owner, "b", "the first box can't stop the second's");
});

test("left before the core answered, it's closed as soon as it does", async () => {
  const { store, asked, say, release } = core({ holdStart: true });
  await store.begin();
  const { words, place } = box();
  const starting = store.start("a", place);
  await settled();
  say(1, "listening");
  assert.equal(store.leave("a"), "");
  release();
  await starting;
  await settled();
  assert.deepEqual(asked, ["start 1 en-US", "end 1"]);
  say(1, "words", { text: "late" });
  assert.deepEqual(words, []);
  assert.equal(store.get().active, null);
});

test("what the core says before its answer isn't lost", async () => {
  const { store, say, release } = core({ holdStart: true });
  await store.begin();
  const starting = store.start("a", box().place);
  await settled();
  say(1, "listening");
  release();
  await starting;
  assert.equal(store.get().active?.phase, "listening");
});

test("the page keeps telling the core it's there, and learns when it's over", async () => {
  const { store, asked, say, ticks, gone } = core();
  await store.begin();
  await store.start("a", box().place);
  say(1, "listening");
  for (const tick of ticks) tick();
  await settled();
  assert.equal(asked.at(-1), "here 1");
  assert.equal(store.get().active?.phase, "listening");
  gone();
  for (const tick of ticks) tick();
  await settled();
  assert.equal(store.get().active, null);
  assert.equal(ticks.size, 0);
});

test("refused, or no microphone: one sentence by the box that asked, and nothing asks again", async () => {
  const { store, asked, say } = core();
  await store.begin();
  await store.start("a", box().place);
  say(1, "asking");
  say(1, "ended", { why: "denied" });
  assert.equal(store.get().problem?.owner, "a");
  assert.equal(store.get().problem?.settings, "microphone");
  assert.equal(store.get().said, null);
  assert.deepEqual(asked, ["start 1 en-US"]);
  store.openSettings("microphone");
  assert.equal(asked.at(-1), "settings microphone");
  store.dismiss("b");
  assert.ok(store.get().problem);
  store.dismiss("a");
  assert.equal(store.get().problem, null);
});

test("a language that isn't on this Mac never opens the microphone; another can be chosen", async () => {
  const { store, asked, say, kept } = core({ languages: [TURKISH, ENGLISH, GERMAN] });
  await store.begin();
  const { place } = box();
  await store.start("a", place);
  assert.deepEqual(asked, []);
  assert.match(store.get().problem!.text, /^Turkish \(Türkiye\) isn’t on this Mac yet/);
  await store.choose("en-US", "a", place);
  assert.equal(kept(), "en-US");
  assert.deepEqual(asked, ["start 1 en-US"]);
  assert.equal(store.get().problem, null);
  say(1, "listening");
  await store.choose("de-DE", "a", place);
  assert.deepEqual(asked, ["start 1 en-US", "end 1", "start 2 de-DE"]);
});

test("a full message stops it and says so", async () => {
  const { store, asked, say } = core();
  await store.begin();
  const { place } = box(0);
  await store.start("a", place);
  say(1, "listening");
  say(1, "words", { text: "too much" });
  assert.equal(asked.at(-1), "end 1");
  assert.match(store.get().problem!.text, /^The message is full/);
});

test("older macOS says why on a press; another system or a failed read does nothing", async () => {
  const older = core({ support: "system" });
  await older.store.begin();
  await older.store.start("a", box().place);
  assert.equal(older.store.get().problem?.text, "Voice input needs macOS 26 or later.");
  assert.deepEqual(older.asked, []);
  const other = core({ support: "none" });
  await other.store.begin();
  await other.store.start("a", box().place);
  assert.equal(other.store.get().problem, null);
  assert.deepEqual(other.asked, []);
});
