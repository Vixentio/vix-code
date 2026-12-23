// Voice input's rules without a microphone (src-tauri/src/voice.rs has it): what the core says, where words go in a
// message, and the sentence for each way listening ends.

export type VoiceSupport = "ready" | "system" | "none";

export interface VoiceLanguage {
  /** "en-US". */
  id: string;
  /** "English (United States)". */
  name: string;
  /** `ready`: its model is on this Mac. `missing`: macOS has one, not here. `unsupported`: macOS has none. */
  state: "ready" | "missing" | "unsupported";
}

const ENDS = ["stopped", "time", "sleep", "denied", "restricted", "noMicrophone", "device", "language", "failed"] as const;
export type VoiceEnd = (typeof ENDS)[number];

export type VoiceSaid = { session: number } & (
  | { event: "asking" | "listening" }
  | { event: "heard" | "words"; text: string }
  | { event: "ended"; why: VoiceEnd }
);

/** One message from the core, or null for anything else. */
export function parseSaid(value: unknown): VoiceSaid | null {
  const { session, event, text, why } = (value ?? {}) as Record<string, unknown>;
  if (typeof session !== "number") return null;
  if (event === "asking" || event === "listening") return { session, event };
  if ((event === "heard" || event === "words") && typeof text === "string") return { session, event, text };
  if (event === "ended") return { session, event, why: ENDS.find((each) => each === why) ?? "failed" };
  return null;
}

export type VoiceSettings = "microphone" | "dictation";

export interface VoiceProblem {
  text: string;
  /** The place in System Settings that changes it. */
  settings?: VoiceSettings;
}

export const NEEDS_NEWER_SYSTEM: VoiceProblem = { text: "Voice input needs macOS 26 or later." };
export const MESSAGE_FULL: VoiceProblem = { text: "The message is full, so listening stopped. The last words didn’t fit." };
const FAILED: VoiceProblem = { text: "Voice input stopped. Press the microphone to try again." };

/** What the person is told when it ended by itself; null when they ended it. */
export function endProblem(why: VoiceEnd, language: VoiceLanguage | null): VoiceProblem | null {
  switch (why) {
    case "stopped": return null;
    case "time": return { text: "Listening stopped after five minutes. Press the microphone to go on." };
    case "sleep": return { text: "Listening stopped when this Mac went to sleep." };
    case "denied": return { text: "Vix Code can’t use the microphone. Turn on Vix Code Voice in System Settings › Privacy & Security › Microphone.", settings: "microphone" };
    case "restricted": return { text: "This Mac’s settings don’t let Vix Code use the microphone. Whoever manages this Mac can change that." };
    case "noMicrophone": return { text: "This Mac has no microphone connected. Connect one and try again." };
    case "device": return { text: "The microphone changed, so listening stopped. Press the microphone to go on." };
    case "language": return languageProblem(language ? { ...language, state: "missing" } : null) ?? FAILED;
    case "failed": return FAILED;
  }
}

/** Why a language can't be used now; null when it can. Vix Code never has macOS fetch one. */
export function languageProblem(language: VoiceLanguage | null): VoiceProblem | null {
  if (!language) return FAILED;
  if (language.state === "ready") return null;
  if (language.state === "unsupported") return { text: `macOS can’t turn ${language.name} into words on this Mac.` };
  return {
    text: `${language.name} isn’t on this Mac yet. Turn on Dictation and add the language in System Settings › Keyboard, then try again.`,
    settings: "dictation",
  };
}

/** The language to listen in: the one chosen before while it's still the person's, else their first. */
export function pickLanguage(languages: readonly VoiceLanguage[], chosen: string | null): VoiceLanguage | null {
  return languages.find((language) => language.id === chosen) ?? languages[0] ?? null;
}

export interface Placed {
  /** What goes in, with a space on either side where the words around it need one. */
  insert: string;
  value: string;
  caret: number;
  /** Some of it didn't fit the message's limit. */
  cut: boolean;
}

const cut = (text: string, room: number) => {
  // Never half of a character made of two.
  const kept = text.slice(0, Math.max(0, room));
  return /[\uD800-\uDBFF]$/.test(kept) ? kept.slice(0, -1) : kept;
};

/** Spoken words put into a message at `at`. Nothing already there changes. */
export function placeWords(text: string, at: number, words: string, limit: number): Placed {
  const said = words.replace(/\s+/g, " ").trim();
  const before = text.slice(0, at);
  const after = text.slice(at);
  if (!said) return { insert: "", value: text, caret: at, cut: false };
  // Scripts written without spaces (Chinese, Japanese, Thai) get none; a full stop heard alone sits on its word.
  const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
  const joins = (left: string, right: string) => !(unspaced.test(left) && unspaced.test(right));
  const lead = /[^\s([{“‘"'/@]$/u.test(before) && !/^[.,;:!?…)\]}]/.test(said) && joins(before.slice(-1), said.slice(0, 1)) ? " " : "";
  const trail = /^[\p{L}\p{N}]/u.test(after) && joins(said.slice(-1), after.slice(0, 1)) ? " " : "";
  const whole = lead + said + trail;
  const insert = cut(whole, limit - text.length);
  return { insert, value: before + insert + after, caret: at + insert.length, cut: insert.length < whole.trimEnd().length };
}

/** "0:07", "4:59". */
export function listenedFor(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
