// A comment on one diff line (design § 6.2, § 8.5), as the guidance the agent reads: the person's words, then a fixed
// plain line that anchors them ("About `path` line 42 (new side):") and the line's own text in a fenced block. Pure.

import { QUEUED_TEXT_LIMIT } from "./queue.ts";
import type { DiffLine } from "./diff.ts";

export const LINE_TEXT_LIMIT = 200;

export interface LineAnchor {
  path: string;
  /** Which side's number: removed lines have only the old one. */
  side: "old" | "new";
  line: number;
  end?: number;
  text: string;
  /** About the whole file rather than a line (an AI review's finding without a line, model/aiReview.ts). */
  whole?: boolean;
}

/** The anchor for a parsed diff line; null for a line with no number. */
export function lineAnchor(path: string, line: DiffLine): LineAnchor | null {
  const side = line.kind === "removed" ? "old" : "new";
  const number = side === "old" ? line.old : line.new;
  return number === null ? null : { path, side, line: number, text: line.text };
}

/** The key a line's comments are found by. */
export function anchorKey(anchor: Pick<LineAnchor, "path" | "side" | "line">): string {
  return `${anchor.side}:${anchor.line}:${anchor.path}`;
}

/** A code span that holds any text: delimiters longer than the longest run of backticks inside. */
function codeSpan(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const ticks = "`".repeat(longest + 1);
  const pad = longest ? " " : "";
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

/** A fence the line's text can't close. */
function fence(text: string): string {
  let longest = 0;
  for (const match of text.matchAll(/`{3,}/g)) longest = Math.max(longest, match[0].length);
  return "`".repeat(Math.max(3, longest + 1));
}

/** The anchor's words and its line, bounded: what follows the comment. */
export function anchorText(anchor: LineAnchor): string {
  if (anchor.whole) return `About ${codeSpan(anchor.path)} (the whole file).`;
  const flat = anchor.text.replace(/[\r\n]+/g, " ");
  const line = flat.length > LINE_TEXT_LIMIT ? flat.slice(0, LINE_TEXT_LIMIT - 1) + "…" : flat;
  const quote = anchor.end ? anchor.text : line;
  const location = anchor.end ? `lines ${anchor.line}-${anchor.end}` : `line ${anchor.line}`;
  const marks = fence(quote);
  return `About ${codeSpan(anchor.path)} ${location} (${anchor.side} side):\n${marks}\n${quote}\n${marks}`;
}

/** How long the comment itself may be, so comment and anchor together fit one message to the agent. */
export function commentLimit(anchor: LineAnchor): number {
  return Math.max(0, QUEUED_TEXT_LIMIT - anchorText(anchor).length - 2);
}

/** The guidance sent for a comment; null when there are no words. */
export function commentGuidance(comment: string, anchor: LineAnchor): string | null {
  const words = comment.trim().slice(0, commentLimit(anchor));
  return words ? `${words}\n\n${anchorText(anchor)}` : null;
}

export interface DraftComment {
  anchor: LineAnchor;
  words: string;
  /** The lines beside it on its side: how the kept comment finds its line again (model/diffNotes.ts). */
  beside?: { before: string | null; after: string | null };
}

/** A selection is contiguous on one side. Opposite-side lines do not enter the quote. */
export function rangeAnchor(path: string, lines: DiffLine[], side: LineAnchor["side"], from: number, to: number): LineAnchor | null {
  const line = Math.min(from, to);
  const end = Math.max(from, to);
  const selected = lines.filter(item => item[side] !== null && item[side]! >= line && item[side]! <= end);
  if (selected.length !== end - line + 1 || selected.some((item, i) => item[side] !== line + i)) return null;
  return { path, side, line, ...(end === line ? {} : { end }), text: selected.map(item => item.text).join("\n") };
}

/** Never truncate or split a batch behind the person's back. */
export function batchGuidance(drafts: DraftComment[]): string | null {
  const parts: string[] = [];
  for (const { anchor, words } of drafts) {
    if (words.trim().length > commentLimit(anchor)) return null;
    const part = commentGuidance(words, anchor);
    if (!part) return null;
    parts.push(part);
  }
  const message = parts.join("\n\n");
  return message && message.length <= QUEUED_TEXT_LIMIT ? message : null;
}
