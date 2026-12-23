// The lanes' part of the session search (sessionSearch.ts): the words of every lane on this Mac, the ones the window
// holds and the earlier ones on disk (src-tauri/src/lane_history.rs `search`). A message counts when it says the words
// as one phrase or, second to those, each of them somewhere, as src-tauri/src/needle.rs has it. Bounded and local:
// nothing leaves this computer. Pure: the store asks Rust and opens a result; the page draws the list.

import { plainWords } from "./findInLane.ts";
import type { ChatItem, Thread } from "./thread.ts";
import type { Request } from "./request.ts";

export const SEARCH_MIN = 2;
export const SEARCH_MAX = 200;
/** Results the page lists. */
export const SEARCH_LIMIT = 100;
/** Matching lines a session shows. */
export const LINES_SHOWN = 3;
/** Items of the window's lanes read for one search. */
export const SCAN_LIMIT = 50_000;
const SNIPPET = 160;
/** Words looked for apart from each other; past this many only the phrase counts (as in needle.rs). */
const MOST_WORDS = 12;

export interface ChatResult {
  requestId: string;
  threadId: string;
  /** The item's key as the lane's list and find use it (`kind` + `id`). */
  key: string;
  kind: string;
  /** Who said it, in a word: you, the agent, a tool, a notice. */
  who: "you" | "agent" | "tool" | "notice" | "question";
  snippet: string;
  /** It says the words as one phrase, not only each of them. */
  whole: boolean;
  at?: number;
  /** Where it is in the lane's history on disk, for a result that isn't in the window yet. */
  position?: number;
  requestTitle: string;
  laneName: string;
  projectName: string;
}

/** The words a search looks for, or null when there are too few or too many. */
export function searchWords(query: string): string | null {
  const words = query.trim().replace(/\s+/g, " ");
  return words.length >= SEARCH_MIN && words.length <= SEARCH_MAX ? words : null;
}

/** Looks for the words of a search in texts, each read once. */
export function finder(words: string): (text: string) => { snippet: string; whole: boolean } | null {
  const phrase = words.toLocaleLowerCase();
  const each = phrase.split(" ");
  return (text) => {
    const lower = text.toLocaleLowerCase();
    // Most texts say none of them: settled before anything is folded or cut.
    if (!each.every((word) => lower.includes(word))) return null;
    const flat = text.replace(/\s+/g, " ").trim();
    const folded = flat.toLocaleLowerCase();
    const at = folded.indexOf(phrase);
    if (at < 0 && (each.length < 2 || each.length > MOST_WORDS)) return null;
    const from = at >= 0 ? at : Math.min(...each.map((word) => folded.indexOf(word)));
    const room = Math.max(0, SNIPPET - (at >= 0 ? words.length : 0));
    const start = Math.max(0, from - Math.floor(room / 3));
    const end = Math.min(flat.length, start + SNIPPET);
    return { snippet: `${start > 0 ? "…" : ""}${flat.slice(start, end).trim()}${end < flat.length ? "…" : ""}`, whole: at >= 0 };
  };
}

const WHO: Record<string, ChatResult["who"]> = { you: "you", agent: "agent", tool: "tool", notice: "notice", question: "question" };

/** What Markdown puts between letters. */
const MARKS = /[*_`~]/g;

/** The words an item shows a reader. An agent's Markdown is read as plain words only when its raw text may hold them. */
function itemWords(item: ChatItem, find: ReturnType<typeof finder>): string | null {
  switch (item.kind) {
    case "you": case "notice": return item.text;
    case "agent": return find(item.text.replace(MARKS, "")) ? plainWords(item.text) : null;
    case "tool": case "question": return item.summary;
    default: return null;
  }
}

interface LaneRef { request: Request; laneName: string }

/** Which request and lane each thread belongs to. */
export function laneIndex(requests: Iterable<Request>): Map<string, LaneRef> {
  const index = new Map<string, LaneRef>();
  for (const request of requests) for (const lane of request.lanes) index.set(lane.threadId, { request, laneName: lane.name });
  return index;
}

function result(ref: LaneRef, threadId: string, item: { kind: string; id: string; at?: number }, said: { snippet: string; whole: boolean }, position?: number): ChatResult {
  return {
    requestId: ref.request.id, threadId, key: item.kind + item.id, kind: item.kind, who: WHO[item.kind] ?? "notice", ...said,
    ...(item.at !== undefined ? { at: item.at } : {}), ...(position !== undefined ? { position } : {}),
    requestTitle: ref.request.title || ref.request.instruction.slice(0, 80), laneName: ref.laneName, projectName: ref.request.projectName,
  };
}

/** How good a match is, 0 the best: the phrase before the words apart, then what was said before a tool's line or a notice. */
export const kindOf = (whole: boolean, kind: string): number => 2 * Number(!whole) + Number(kind !== "you" && kind !== "agent" && kind !== "question");

/** What narrows a search of the lanes: only these threads, only what was said since. */
export interface LaneScope { threads?: ReadonlySet<string>; since?: number }

/** The window's own lanes, newest lane first: up to `LINES_SHOWN` of each lane (its
 *  best, `kindOf`), at most `limit` in all. */
export function searchLoaded(requests: Iterable<Request>, threads: Record<string, Thread>, query: string, limit = SEARCH_LIMIT, scope: LaneScope = {}): ChatResult[] {
  const words = searchWords(query);
  if (!words) return [];
  const find = finder(words);
  const index = laneIndex(requests);
  const lanes = [...index.keys()].flatMap((id) => (threads[id] && (!scope.threads || scope.threads.has(id)) ? [threads[id]!] : []))
    .filter((thread) => !scope.since || thread.updatedAt >= scope.since).sort((a, b) => b.updatedAt - a.updatedAt);
  const found: ChatResult[] = [];
  let read = 0;
  for (const thread of lanes) {
    // The best of the lane, as lane_history.rs has it: the phrase before the words apart, and what was said before a
    // tool's line or a notice.
    const best: ChatResult[][] = [[], [], [], []];
    for (let at = thread.items.length - 1; at >= 0 && best[0]!.length < LINES_SHOWN && read < SCAN_LIMIT; at -= 1, read += 1) {
      const item = thread.items[at]!;
      if (scope.since && (("at" in item ? item.at : undefined) ?? thread.updatedAt) < scope.since) continue;
      const text = itemWords(item, find);
      const said = text ? find(text) : null;
      const list = said && best[kindOf(said.whole, item.kind)]!;
      if (list && list.length < LINES_SHOWN) list.push(result(index.get(thread.id)!, thread.id, item, said));
    }
    found.push(...best.flat().slice(0, LINES_SHOWN));
    if (found.length >= limit || read >= SCAN_LIMIT) break;
  }
  return found.slice(0, limit);
}

/** `requests_search`'s answer, checked: results of lanes that are still one of the window's requests. */
export function diskResults(answer: unknown, requests: Iterable<Request>): { results: ChatResult[]; truncated: boolean } {
  const raw = answer && typeof answer === "object" ? (answer as Record<string, unknown>) : {};
  const index = laneIndex(requests);
  const results = (Array.isArray(raw.results) ? raw.results : []).slice(0, SEARCH_LIMIT).flatMap((entry): ChatResult[] => {
    const hit = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : null;
    const thread = typeof hit?.thread === "string" ? hit.thread.toLowerCase() : "";
    const ref = index.get(thread);
    if (!hit || !ref || typeof hit.kind !== "string" || typeof hit.id !== "string" || typeof hit.snippet !== "string") return [];
    const position = typeof hit.position === "number" && Number.isSafeInteger(hit.position) && hit.position >= 0 ? hit.position : undefined;
    const at = typeof hit.at === "number" && Number.isSafeInteger(hit.at) && hit.at >= 0 ? hit.at : undefined;
    return [result(ref, thread, { kind: hit.kind.slice(0, 32), id: hit.id.slice(0, 200), ...(at !== undefined ? { at } : {}) }, { snippet: hit.snippet.slice(0, 400), whole: hit.whole !== false }, position)];
  });
  return { results, truncated: raw.truncated === true };
}

/** One list: the window's results, then disk's that the window doesn't hold, bounded. */
export function mergeResults(loaded: readonly ChatResult[], disk: readonly ChatResult[], limit = SEARCH_LIMIT): ChatResult[] {
  const seen = new Set(loaded.map((hit) => hit.threadId + "\u0000" + hit.key));
  const more = disk.filter((hit) => !seen.has(hit.threadId + "\u0000" + hit.key));
  return [...loaded, ...more].slice(0, limit);
}

/** The result's place in its lane's words: "You", "Claude Code", "Tool"… */
export const WHO_WORDS: Record<ChatResult["who"], string> = { you: "You", agent: "Agent", tool: "Tool", notice: "Notice", question: "Question" };
