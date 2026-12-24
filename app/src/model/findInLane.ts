// Find in a lane (⌘F): the words a reader sees in a lane or a thread, searched from the model, not the DOM, because a
// long lane draws only the rows near the reader (ui/EventWindow.tsx). Pure: the find bar asks, the list shows.
// What counts is what the rows show: the person's messages, the agent's messages as plain words (code blocks'
// text included), tool rows' summaries and their reasons, answered questions and notices. Raw output and diffs aren't
// shown in the conversation, so they aren't searched.

import { inlineText, parseInline } from "./markdown.ts";
import type { ChatItem } from "./thread.ts";
import { editedFile, isLook, rowTools, type MergedEdits } from "./toolRows.ts";

type ToolItem = Extract<ChatItem, { kind: "tool" }>;

/** A row of the conversation as the list draws it: an item, a lane's run of reads and searches folded into one group, or
 *  its edits of one file on the first one's row. */
export type LaneRow = ChatItem | MergedEdits | { kind: "reads"; id: string; tools: ToolItem[] };

/** A row's key, the one the list gives its `<li data-key>`. */
export const rowKey = (row: { kind: string; id: string }): string => row.kind + row.id;

/**
 * The rows the list draws, in order. In a lane the first item (the request itself) is the thread's, consecutive reads
 * and searches fold into one group, and edits of one file merge while only edits come between them; outside a lane tools are shown elsewhere. A question still waiting is shown elsewhere too.
 */
/** A single agent's conversation, for `laneRows(…, true)` (which leaves the request, its first item, out): every item,
 *  with a failed start's notice only once a task exists. Slicing the request here as well hid the agent's first words. */
export function conversationItems(thread: { task: unknown; items: readonly ChatItem[] }): ChatItem[] {
  return thread.items.filter((item) => thread.task || item.kind !== "notice" || item.tone !== "failed");
}

export function laneRows(items: readonly ChatItem[], lane: boolean): LaneRow[] {
  const rows: LaneRow[] = [];
  for (const item of lane ? items.slice(1) : items) {
    if ((item.kind === "tool" && !lane) || (item.kind === "question" && !item.resolved)) continue;
    const last = rows.at(-1);
    if (lane && item.kind === "tool" && isLook(item.summary)) {
      if (last?.kind === "reads") last.tools.push(item);
      else rows.push({ kind: "reads", id: item.id, tools: [item] });
      continue;
    }
    const path = lane && item.kind === "tool" ? editedFile(item.summary) : null;
    if (path !== null && item.kind === "tool") {
      const at = sameEdits(rows, path);
      if (at >= 0) {
        const row = rows[at] as ToolItem | MergedEdits;
        rows[at] = { ...row, more: [...rowTools(row).slice(1), item] };
        continue;
      }
    }
    rows.push(item);
  }
  return rows;
}

/** The row of `path`'s edits in the run of edits the rows end with, or -1. */
function sameEdits(rows: readonly LaneRow[], path: string): number {
  for (let at = rows.length - 1; at >= 0; at--) {
    const row = rows[at]!;
    const edited = row.kind === "tool" ? editedFile(row.summary) : null;
    if (edited === null) return -1;
    if (edited === path) return at;
  }
  return -1;
}

/** One piece of a row's text a match can fall in: `field` names it ("text", "summary", "tool:<id>", …). */
export interface Field { field: string; text: string }

/** One match: the row it is in, the field, and where in that field's text (`end` excluded). */
export interface FindMatch { key: string; field: string; start: number; end: number }

const markdownWords = new WeakMap<object, string>();

/** An agent's Markdown as the words a reader sees: block marks and inline marks gone, code blocks' text kept. */
export function plainWords(source: string): string {
  const lines: string[] = [];
  let fenced = false;
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(`{3,}|~{3,})/.test(line)) { fenced = !fenced; continue; }
    if (fenced) { lines.push(raw); continue; }
    if (!line || /^(?:[-*_]\s*){3,}$/.test(line) || /^\|?\s*:?-{3,}/.test(line)) continue;
    const words = line
      .replace(/^(?:>\s?)+/, "")
      .replace(/^#{1,6}\s+/, "")
      .replace(/^(?:[-*+]|\d{1,9}[.)])\s+/, "")
      .replace(/^\[[ xX]\]\s+/, "")
      .replace(/\s+#+$/, "");
    lines.push(inlineText(parseInline(words)));
  }
  return lines.join("\n");
}

/** The text a row shows, field by field. Items are immutable, so an agent message's words are worked out once. */
export function rowFields(row: LaneRow): Field[] {
  switch (row.kind) {
    case "you":
    case "notice":
      return [{ field: "text", text: row.text }];
    case "agent": {
      let words = markdownWords.get(row);
      if (words === undefined) { words = plainWords(row.text); markdownWords.set(row, words); }
      return [{ field: "text", text: words }];
    }
    case "tool":
      return [{ field: "summary", text: row.summary }, ...rowTools(row).flatMap((tool, index) =>
        tool.reason ? [{ field: index ? `reason:${tool.id}` : "reason", text: tool.reason }] : [])];
    case "reads":
      return row.tools.flatMap((tool) => [
        { field: `tool:${tool.id}`, text: tool.summary },
        ...(tool.reason ? [{ field: `reason:${tool.id}`, text: tool.reason }] : []),
      ]);
    case "question":
      return [{ field: "summary", text: row.summary }];
    default:
      return [];
  }
}

/** The query as it is searched: trimmed, runs of spaces as one, so several words are one phrase. Empty: nothing. */
export function findQuery(query: string): string {
  return query.trim().replace(/\s+/g, " ");
}

/** Every place `query` occurs in `text`, taken literally (no pattern characters), left to right, not overlapping. */
export function occurrences(text: string, query: string, matchCase: boolean): [number, number][] {
  const needle = matchCase ? findQuery(query) : findQuery(query).toLocaleLowerCase();
  if (!needle) return [];
  const haystack = matchCase ? text : text.toLocaleLowerCase();
  const found: [number, number][] = [];
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
    found.push([at, at + needle.length]);
  }
  return found;
}

/** Every match of `query` in `rows`, in reading order. An empty or blank query finds nothing. */
export function findInLane(rows: readonly LaneRow[], query: string, { matchCase = false }: { matchCase?: boolean } = {}): FindMatch[] {
  if (!findQuery(query)) return [];
  const matches: FindMatch[] = [];
  for (const row of rows) {
    const key = rowKey(row);
    for (const { field, text } of rowFields(row)) {
      for (const [start, end] of occurrences(text, query, matchCase)) matches.push({ key, field, start, end });
    }
  }
  return matches;
}

/** "3 of 17", "No matches", or nothing for an empty query: the bar's polite status. */
export function findCount(query: string, total: number, current: number): string {
  if (!findQuery(query)) return "";
  if (total === 0) return "No matches";
  return `${Math.min(current, total - 1) + 1} of ${total}`;
}

/** What the bar searched for: the query as typed and whether case counts. */
export interface FindSearch { query: string; matchCase: boolean }

/**
 * The current match once the matches change. A new search (the person typed another query, or turned Match case on
 * or off) starts at the first match: "1 of N". The same search over changed rows (a new event, rows paged in) keeps
 * the reader's match (`keepCurrent`).
 */
export function currentAfter(
  before: FindSearch & { matches: readonly FindMatch[]; current: number },
  after: FindSearch & { matches: readonly FindMatch[] },
  order: ReadonlyMap<string, number>,
): number {
  if (findQuery(before.query) !== findQuery(after.query) || before.matchCase !== after.matchCase) return 0;
  return keepCurrent(before.matches[before.current], after.matches, order);
}

/**
 * Which match stays current when the same search's matches change (a new event arrived): the same place if it is
 * still a match, else the first one at or after it, so the reader isn't moved.
 */
export function keepCurrent(before: FindMatch | undefined, after: readonly FindMatch[], order: ReadonlyMap<string, number>): number {
  if (!before || after.length === 0) return 0;
  const same = after.findIndex((m) => m.key === before.key && m.field === before.field && m.start === before.start);
  if (same >= 0) return same;
  const at = order.get(before.key) ?? 0;
  const next = after.findIndex((m) => (order.get(m.key) ?? 0) >= at);
  return next >= 0 ? next : after.length - 1;
}
