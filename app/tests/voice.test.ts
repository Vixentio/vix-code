import assert from "node:assert/strict";
import { test } from "node:test";

import { endProblem, languageProblem, listenedFor, parseSaid, pickLanguage, placeWords, type VoiceEnd, type VoiceLanguage } from "../src/model/voice.ts";
import { chordOf, matchesShortcut, SHORTCUT_ORDER, SHORTCUTS, shortcutsOf, shortcutText, validateShortcutChange, defaultBinding, ALWAYS_ON } from "../src/ui/shortcuts.ts";

const ENGLISH: VoiceLanguage = { id: "en-US", name: "English (United States)", state: "ready" };
const TURKISH: VoiceLanguage = { id: "tr-TR", name: "Turkish (Türkiye)", state: "missing" };
const at = (text: string) => ({ text: text.replace("|", ""), caret: text.indexOf("|") });
const place = (text: string, words: string, limit = 4000) => {
  const { text: value, caret } = at(text);
  const placed = placeWords(value, caret, words, limit);
  return `${placed.value.slice(0, placed.caret)}|${placed.value.slice(placed.caret)}`;
};

test("spoken words go in at the cursor and change nothing that was typed", () => {
  assert.equal(place("|", "Fix the login page."), "Fix the login page.|");
  assert.equal(place("First|", "fix it"), "First fix it|");
  assert.equal(place("First |", " fix it "), "First fix it|");
  assert.equal(place("Fix |page", "the login"), "Fix the login |page");
  assert.equal(place("Fix the| page", "login"), "Fix the login| page");
  assert.equal(place("One.\n|\nTwo.", "Between"), "One.\nBetween|\nTwo.");
  assert.equal(place("see (|)", "the page"), "see (the page|)");
  assert.equal(place("Fix it|", "."), "Fix it.|");
  assert.equal(place("修复|", "登录页"), "修复登录页|");
  assert.equal(place("Keep|", "   "), "Keep|");
  for (const [text, words] of [["a b|c d", "x"], ["|abc", "x y"], ["abc|", "x\ny"]] as const) {
    const { text: value, caret } = at(text);
    const placed = placeWords(value, caret, words, 100);
    assert.equal(placed.value, value.slice(0, caret) + placed.insert + value.slice(caret));
  }
});

test("words that don't fit are cut at the limit, and it says so", () => {
  assert.deepEqual(placeWords("abc", 3, "defgh", 6), { insert: " de", value: "abc de", caret: 6, cut: true });
  assert.deepEqual(placeWords("abcdef", 6, "x", 6), { insert: "", value: "abcdef", caret: 6, cut: true });
  assert.equal(placeWords("abc", 3, "de", 6).cut, false);
  assert.equal(placeWords("", 0, "a👍", 2).value, "a", "never half a character");
});

test("only what the core may say is read", () => {
  assert.deepEqual(parseSaid({ session: 1, event: "heard", text: "fix", extra: 1 }), { session: 1, event: "heard", text: "fix" });
  assert.deepEqual(parseSaid({ session: 1, event: "ended", why: "new word" }), { session: 1, event: "ended", why: "failed" });
  for (const value of [null, "x", {}, { session: "1", event: "asking" }, { session: 1, event: "heard" }, { session: 1, event: "other" }]) assert.equal(parseSaid(value), null);
});

test("each end the person didn't choose has one plain sentence, and the place that changes it", () => {
  const ends: VoiceEnd[] = ["time", "sleep", "denied", "restricted", "noMicrophone", "device", "language", "failed"];
  for (const why of ends) {
    const problem = endProblem(why, TURKISH)!;
    assert.ok(problem.text.endsWith("."), why);
    assert.doesNotMatch(problem.text, /[—!]|Orchestrator|TCC|entitle|SpeechAnalyzer/, why);
  }
  assert.equal(endProblem("stopped", ENGLISH), null);
  assert.equal(endProblem("denied", ENGLISH)!.settings, "microphone");
  assert.match(endProblem("denied", ENGLISH)!.text, /System Settings › Privacy & Security › Microphone/);
  assert.equal(endProblem("noMicrophone", ENGLISH)!.settings, undefined);
});

test("a language that isn't on this Mac is named, with where to turn it on", () => {
  assert.equal(languageProblem(ENGLISH), null);
  assert.deepEqual(languageProblem(TURKISH), {
    text: "Turkish (Türkiye) isn’t on this Mac yet. Turn on Dictation and add the language in System Settings › Keyboard, then try again.", settings: "dictation",
  });
  assert.equal(languageProblem({ ...TURKISH, state: "unsupported" })!.settings, undefined);
});

test("the language is the one chosen before, else the person's first", () => {
  assert.equal(pickLanguage([TURKISH, ENGLISH], null), TURKISH);
  assert.equal(pickLanguage([TURKISH, ENGLISH], "en-US"), ENGLISH);
  assert.equal(pickLanguage([TURKISH], "en-US"), TURKISH, "one that isn't the person's any more");
  assert.equal(pickLanguage([], "en-US"), null);
});

test("how long it has listened", () => {
  assert.deepEqual([0, 999, 7_400, 61_000, 299_999, -5].map(listenedFor), ["0:00", "0:00", "0:07", "1:01", "4:59", "0:00"]);
});

test("the shortcut is listed, can be changed and clashes with nothing", () => {
  assert.equal(shortcutText("voice"), "⇧⌘M");
  assert.ok(SHORTCUT_ORDER.includes("voice") && shortcutsOf("composer").includes("voice"));
  assert.equal(matchesShortcut({ key: "M", metaKey: true, shiftKey: true }, "voice"), true);
  assert.equal(matchesShortcut({ key: "m", metaKey: true }, "voice"), false, "⌘M is Minimize");
  const near = SHORTCUT_ORDER.filter((id) => id !== "voice" && (SHORTCUTS[id].scope === "composer" || ALWAYS_ON.includes(SHORTCUTS[id].scope)));
  assert.ok(near.every((id) => chordOf(id) !== chordOf("voice")));
  assert.equal(validateShortcutChange("voice", defaultBinding("voice"), {}).ok, true);
  assert.equal(validateShortcutChange("voice", { key: "u", mod: true, shift: true, keys: ["⇧", "⌘", "U"] }, {}).ok, true);
  assert.equal(validateShortcutChange("voice", defaultBinding("promptHistory"), {}).ok, false);
});
