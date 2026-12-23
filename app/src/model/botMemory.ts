// A bot's own memory and its skipped runs (engine `botMemoryV1`; src-tauri/src/bots.rs). Pure: the engine's lines in,
// words out. A line may repeat what a source said, so it is outside text: shown as plain text, never as Markdown,
// a link or an instruction.

import { whenWord, type LocalBot } from "./localBots.ts";

/** The bounds Rust and the engine check again. */
export const MEMORY = { lines: 30, characters: 300 } as const;

export interface MemoryLine {
  id: string;
  text: string;
  at: number;
  from: "bot" | "person";
  /** The run a bot's line came from. */
  run: string | null;
}

/** One bot's memory as the window last read it. */
export interface BotMemory { loading: boolean; lines: MemoryLine[]; error: string | null; busy: boolean }

export const emptyMemory: BotMemory = { loading: false, lines: [], error: null, busy: false };

/** `bots.memory*`'s answer, or null when it isn't one. Lines this build can't read are left out. */
export function parseMemory(answer: unknown): MemoryLine[] | null {
  const lines = answer && typeof answer === "object" ? (answer as { lines?: unknown }).lines : null;
  if (!Array.isArray(lines)) return null;
  return lines.flatMap((value): MemoryLine[] => {
    if (!value || typeof value !== "object") return [];
    const { id, text, at, from, run } = value as Record<string, unknown>;
    if (typeof id !== "string" || typeof text !== "string" || !text || typeof at !== "number" || !Number.isFinite(at)) return [];
    if (from !== "bot" && from !== "person") return [];
    return [{ id, text, at, from, run: typeof run === "string" ? run : null }];
  }).slice(0, MEMORY.lines);
}

/** Why a line of the person's can't be kept, in words, or null. Rust and the engine check it again. */
export function memoryLineProblem(text: string, count: number): string | null {
  const line = text.trim();
  if (!line) return "Write a line first.";
  if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(line)) return "A note is one line.";
  if ([...line].length > MEMORY.characters) return `A note is at most ${MEMORY.characters} characters.`;
  if (count >= MEMORY.lines) return `It keeps up to ${MEMORY.lines} notes. Remove one, then add yours.`;
  return null;
}

/** Who wrote a line and when: "You wrote this Fri 09:00", "From its run today 09:00". */
export function memoryLineSource(line: MemoryLine, now: number): string {
  const when = whenWord(line.at, now).replace(/^(Tomorrow|Yesterday)/, (day) => day.toLowerCase()).replace(/^(\d\d:\d\d)$/, "today $1");
  return line.from === "person" ? `You wrote this ${when}` : `From its run ${when}`;
}

/** The memory switch's sentence. A bot made before memory says why it is off. */
export function memorySwitchWords(bot: Pick<LocalBot, "memory">): string {
  if (bot.memory) return "On: it reads these notes before each run and may add to them";
  if (bot.memory === null) return "Off: this bot was made before bots had a memory. Turn it on to let it keep notes";
  return "Off: it keeps the notes below but doesn’t read them or add to them";
}

/** The skip switch's sentence. */
export function skipSwitchWords(bot: Pick<LocalBot, "skipUnchanged">): string {
  return bot.skipUnchanged ? "On: a scheduled run is left out when nothing it reads changed" : "Off: every scheduled run happens";
}

/** "Nothing new since 09:00 · 3 runs skipped", while scheduled runs are being left out; null otherwise. */
export function unchangedLine(bot: Pick<LocalBot, "skippedRuns" | "unchangedSince">, now: number): string | null {
  if (!bot.skippedRuns || bot.unchangedSince === null) return null;
  const when = whenWord(bot.unchangedSince, now).replace(/^Yesterday/, "yesterday");
  return `Nothing new since ${when} · ${bot.skippedRuns} ${bot.skippedRuns === 1 ? "run" : "runs"} skipped`;
}
