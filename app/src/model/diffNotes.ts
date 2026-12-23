// The person's own comments on a lane's diff, kept on this computer (gap 5.6): they stay over new rounds of the agent
// and restarts, go where their lines go, and can be resolved and reopened. A comment knows its line by the line's own
// text and the lines beside it, never by its number alone. Pure; the store keeps them under `DIFF_NOTES_KEY`.

import type { DiffHunk, DiffLine } from "./diff.ts";
import type { DraftComment, LineAnchor } from "./diffComment.ts";

export const DIFF_NOTES_KEY = "vix.diffComments";
/** Kept in all, over every lane; past it the oldest go, resolved ones before open ones. */
export const DIFF_NOTES_LIMIT = 500;
const TOTAL_CHARS = 1_000_000;
const TEXT_CHARS = 2000;
const WORDS_CHARS = 4000;
const PATH_CHARS = 1024;

export type Side = LineAnchor["side"];

export interface DiffNote {
  id: string;
  project: string | null;
  path: string;
  side: Side;
  line: number;
  end?: number;
  /** The line's (or lines') own text when the comment was made. */
  text: string;
  /** The lines just before and after it on its side, when the diff showed them. */
  before: string | null;
  after: string | null;
  /** About the whole file. */
  whole?: true;
  words: string;
  at: number;
  resolved?: true;
}

/** By lane, oldest first. */
export type DiffNotes = Record<string, DiffNote[]>;

const clip = (text: string) => text.slice(0, TEXT_CHARS);

/** The lines beside a selection on its side, which tell it from others with the same text. */
export function beside(lines: readonly DiffLine[], side: Side, from: number, to: number): NonNullable<DraftComment["beside"]> {
  const at = (number: number) => lines.find((line) => line[side] === number)?.text ?? null;
  return { before: at(Math.min(from, to) - 1), after: at(Math.max(from, to) + 1) };
}

export function noteOf(draft: DraftComment, id: string, project: string | null, at: number): DiffNote {
  const { anchor, words } = draft;
  const near = (text: string | null | undefined) => (text == null ? null : clip(text));
  return {
    id, project, path: anchor.path, side: anchor.side, line: anchor.line, ...(anchor.end ? { end: anchor.end } : {}),
    text: clip(anchor.text), before: near(draft.beside?.before), after: near(draft.beside?.after),
    ...(anchor.whole ? { whole: true as const } : {}), words: words.trim().slice(0, WORDS_CHARS), at,
  };
}

/** Bounded: the oldest resolved go before the oldest open ones. */
export function boundNotes(notes: DiffNotes, limit = DIFF_NOTES_LIMIT, chars = TOTAL_CHARS): DiffNotes {
  const all = Object.values(notes).flat();
  let count = all.length;
  const size = (note: DiffNote) => note.words.length + note.text.length + note.path.length + (note.before?.length ?? 0) + (note.after?.length ?? 0) + 200;
  let total = all.reduce((sum, note) => sum + size(note), 0);
  if (count <= limit && total <= chars) return notes;
  const drop = new Set<string>();
  for (const note of [...all].sort((a, b) => Number(!!b.resolved) - Number(!!a.resolved) || a.at - b.at)) {
    if (count <= limit && total <= chars) break;
    drop.add(note.id);
    count -= 1;
    total -= size(note);
  }
  return keepNotes(notes, (note) => !drop.has(note.id));
}

export function addNotes(notes: DiffNotes, thread: string, more: DiffNote[]): DiffNotes {
  return more.length ? boundNotes({ ...notes, [thread]: [...(notes[thread] ?? []), ...more] }) : notes;
}

export function resolveNote(notes: DiffNotes, thread: string, id: string, resolved: boolean): DiffNotes {
  if (!notes[thread]?.some((note) => note.id === id && !!note.resolved !== resolved)) return notes;
  return { ...notes, [thread]: notes[thread].map(({ resolved: was, ...note }) => ({ ...note, ...((note.id === id ? resolved : was) ? { resolved: true as const } : {}) })) };
}

function keepNotes(notes: DiffNotes, keep: (note: DiffNote) => boolean): DiffNotes {
  return Object.fromEntries(Object.entries(notes).map(([thread, list]) => [thread, list.filter(keep)]).filter(([, list]) => list!.length));
}

/** A project taken out of Vix Code takes its lanes' comments along. */
export function forgetNotes(notes: DiffNotes, project: string): DiffNotes {
  return Object.values(notes).flat().some((note) => note.project === project) ? keepNotes(notes, (note) => note.project !== project) : notes;
}

const text = (value: unknown, limit: number): value is string => typeof value === "string" && value.length <= limit;
const lineNumber = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;

/** What was kept, field by field; anything unreadable is left out. */
export function parseNotes(raw: string | null): DiffNotes {
  let value: unknown;
  try { value = JSON.parse(raw ?? "{}"); } catch { return {}; }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const all: DiffNotes = {};
  for (const [thread, list] of Object.entries(value)) {
    if (!Array.isArray(list) || !text(thread, 100) || thread === "__proto__") continue;
    const read = list.flatMap((each): DiffNote[] => {
      if (!each || typeof each !== "object") return [];
      const { id, project, path, side, line, end, text: own, before, after, whole, words, at, resolved } = each as Record<string, unknown>;
      if (!text(id, 100) || !id || !text(path, PATH_CHARS) || !path || (side !== "old" && side !== "new") || !lineNumber(line) || !text(own, TEXT_CHARS) ||
          !text(words, WORDS_CHARS) || !words || typeof at !== "number" || !Number.isFinite(at)) return [];
      return [{
        id, project: text(project, 100) ? project : null, path, side, line, ...(lineNumber(end) && end > line ? { end } : {}), text: own,
        before: text(before, TEXT_CHARS) ? before : null, after: text(after, TEXT_CHARS) ? after : null,
        ...(whole === true ? { whole: true as const } : {}), words, at, ...(resolved === true ? { resolved: true as const } : {}),
      }];
    });
    if (read.length) all[thread] = read;
  }
  return boundNotes(all);
}

/** Where a comment is in the diff shown now. `line`: under that line of its side. `changed`: the diff shows its place
 *  with other text. `away`: the diff doesn't show its place. `file`: it was never about a line. */
export type Placed = { note: DiffNote } & ({ at: "line"; line: number } | { at: "changed" | "away" | "file" });

/** Enough of its own to be told from other lines: "}" isn't. */
const distinct = (words: string) => words.replace(/\s/gu, "").length >= 4;

/** Finds each comment's line in a file's diff: the same text, first where the lines beside it are the same too, then
 *  nearest to where it was. Text too common to know by itself ("}") needs a line beside it to match. */
export function placeNotes(notes: readonly DiffNote[], path: string, hunks: readonly Pick<DiffHunk, "lines">[]): Placed[] {
  const sides = (side: Side) => hunks.map((hunk) => hunk.lines.filter((line) => line[side] !== null));
  const shown = { old: sides("old"), new: sides("new") };
  return notes.filter((note) => note.path === path).map((note): Placed => {
    if (note.whole) return { note, at: "file" };
    const { side } = note;
    const count = (note.end ?? note.line) - note.line + 1;
    let best: { line: number; score: number; distance: number } | null = null;
    let covered = false;
    for (const lines of shown[side]) {
      if (lines.length && note.line >= lines[0]![side]! && note.line <= lines.at(-1)![side]!) covered = true;
      for (let at = 0; at + count <= lines.length; at++) {
        if (clip(lines.slice(at, at + count).map((line) => line.text).join("\n")) !== note.text) continue;
        const score = Number(note.before !== null && lines[at - 1]?.text.slice(0, TEXT_CHARS) === note.before) +
          Number(note.after !== null && lines[at + count]?.text.slice(0, TEXT_CHARS) === note.after);
        const distance = Math.abs(lines[at]![side]! - note.line);
        if (!score && !distinct(note.text) && (distance || note.before !== null || note.after !== null)) continue;
        if (!best || score > best.score || (score === best.score && distance < best.distance)) best = { line: lines[at + count - 1]![side]!, score, distance };
      }
    }
    return best ? { note, at: "line", line: best.line } : { note, at: covered ? "changed" : "away" };
  });
}

/** What a comment that isn't under its line says instead. */
export const PLACE_WORDS = { changed: "The line changed", away: "This line isn’t shown in the change now", file: "Whole file" } as const;
