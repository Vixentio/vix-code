// Short system sounds for attention transitions ("an agent needs you" and "finished"). Off by default.
// Pure: plays only macOS's built-in alert sounds (chosen from an allowlist), silent on first sight, silent while
// the person is looking at that lane, and silent when off (updating seen so turning sounds on plays no backlog).

import { hushed, keyOf, type Seen, type Signal } from "../attention.ts";

/** Built-in macOS sounds in /System/Library/Sounds/*.aiff. */
export const SYSTEM_SOUNDS = [
  "Basso",
  "Blow",
  "Bottle",
  "Frog",
  "Funk",
  "Glass",
  "Hero",
  "Morse",
  "Ping",
  "Pop",
  "Purr",
  "Sosumi",
  "Submarine",
  "Tink",
] as const;

export type SystemSound = (typeof SYSTEM_SOUNDS)[number];
export type SoundChoice = SystemSound | "none";

export interface SoundSettings {
  enabled: boolean;
  needsYou: SoundChoice;
  finished: SoundChoice;
}

export const DEFAULT_SOUNDS: SoundSettings = {
  enabled: false,
  needsYou: "Glass",
  finished: "Pop",
};

export function isSystemSound(value: unknown): value is SystemSound {
  return typeof value === "string" && (SYSTEM_SOUNDS as readonly string[]).includes(value);
}

export function isSoundChoice(value: unknown): value is SoundChoice {
  return value === "none" || isSystemSound(value);
}

export function parseSounds(raw: unknown): SoundSettings {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_SOUNDS };
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    needsYou: isSoundChoice(value.needsYou) ? value.needsYou : DEFAULT_SOUNDS.needsYou,
    finished: isSoundChoice(value.finished) ? value.finished : DEFAULT_SOUNDS.finished,
  };
}

export interface SoundContext {
  settings: SoundSettings;
  /** Attention keys (`keyOf`) currently shown in the focused window. */
  looking: ReadonlySet<string>;
}

/**
 * Decides which system sound(s) to play on this attention update.
 * At most one sound per transition batch (needsYou takes priority over finished when both happen at once).
 */
export function decideSounds(
  previous: Seen | null,
  signals: readonly Signal[],
  context: SoundContext,
): { sounds: SystemSound[]; seen: Seen } {
  const seen: Record<string, string> = {};
  let playNeedsYou = false;
  let playFinished = false;
  for (const signal of signals) {
    const key = keyOf(signal);
    seen[key] = signal.signature;
    if (!previous || !(key in previous) || !signal.event || previous[key] === signal.signature) continue;
    if (!context.settings.enabled || context.looking.has(key) || hushed(signal)) continue;
    if (signal.event === "needsYou") playNeedsYou = true;
    else if (signal.event === "needsReview" || signal.event === "failed" || signal.event === "update") playFinished = true;
  }
  const sounds: SystemSound[] = [];
  if (playNeedsYou && context.settings.needsYou !== "none") {
    sounds.push(context.settings.needsYou);
  } else if (playFinished && context.settings.finished !== "none") {
    sounds.push(context.settings.finished);
  }
  return { sounds, seen };
}
