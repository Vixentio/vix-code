// The session search (ui/ChatSearch.tsx): one list of sessions that say the words, from three places: Vix Code's own
// lanes (chatSearch.ts), requests that have no lane yet, and the Claude Code and Codex sessions the person had outside
// Vix Code, once they turned that on (src-tauri/src/session_index.rs). Pure: Rust's answers in, checked; the list out.

import { agentKindOf, type AgentKind } from "./agents.ts";
import { finder, kindOf, LINES_SHOWN, searchWords, type ChatResult } from "./chatSearch.ts";
import { blockQuote, quotedWords } from "./quote.ts";
import { laneAgent, requestAgentChoice, type Request } from "./request.ts";
import type { Thread } from "./thread.ts";
import { ago } from "./words.ts";

export type SearchScope = "request" | "project" | "all";
/** The date filter: today, the last days, or any time. */
export type SearchSince = "any" | "day" | "week" | "month" | "year";

export interface SearchFilter {
  scope: SearchScope;
  /** The request the search was opened from. */
  request?: string;
  project?: string;
  agent: AgentKind | "any";
  since: SearchSince;
}

export const SINCE_WORDS: Record<SearchSince, string> = { any: "Any time", day: "Last 24 hours", week: "Last 7 days", month: "Last 30 days", year: "Last year" };
const DAYS: Record<Exclude<SearchSince, "any">, number> = { day: 1, week: 7, month: 30, year: 365 };

export function sinceTime(since: SearchSince, now: number): number | undefined {
  return since === "any" ? undefined : now - DAYS[since] * 86_400_000;
}

export interface SessionLine { key: string; who: ChatResult["who"]; snippet: string; at?: number }

interface HitBase {
  id: string;
  agent: AgentKind;
  title: string;
  /** The project's name; for a session outside every project, its folder's. */
  place: string;
  updated: number;
  /** Some line says the words as one phrase. */
  whole: boolean;
  lines: SessionLine[];
}
/** A lane of Vix Code's, or a request that has none yet (still planning, or never started). */
export interface LaneHit extends HitBase { source: "lane"; request: string; laneName: string | null; results: ChatResult[]; messages: number; more: boolean }
/** A session from outside Vix Code. */
export interface OutsideHit extends HitBase { source: "outside"; session: string; project: string | null; messages: number }
export type SessionHit = LaneHit | OutsideHit;

// MARK: Vix Code's own

/** The requests a search may read, for its scope and agent. */
export function requestsIn(requests: Iterable<Request>, filter: SearchFilter): Request[] {
  return [...requests].filter((request) => filter.scope === "all"
    || (filter.scope === "request" ? request.id === filter.request : request.projectId === filter.project));
}

const agentsOf = (request: Request): AgentKind[] => request.lanes.length ? request.lanes.map(laneAgent) : [requestAgentChoice(request).agent];

/** The lanes a search may read. */
export function threadsIn(requests: readonly Request[], agent: SearchFilter["agent"]): Set<string> {
  return new Set(requests.flatMap((request) => request.lanes.filter((lane) => agent === "any" || laneAgent(lane) === agent).map((lane) => lane.threadId)));
}

/** The lanes' results as sessions, and the requests whose own words match though none of their lanes does. */
export function laneHits(results: readonly ChatResult[], requests: readonly Request[], threads: Readonly<Record<string, Thread>>, query: string,
  filter: Pick<SearchFilter, "agent">, since?: number): LaneHit[] {
  const byThread = new Map<string, ChatResult[]>();
  for (const result of results) byThread.set(result.threadId, [...(byThread.get(result.threadId) ?? []), result]);
  const hits: LaneHit[] = [];
  const words = searchWords(query);
  const find = words ? finder(words) : null;
  for (const request of requests) {
    const many = request.lanes.length > 1;
    const title = request.title || request.instruction.slice(0, 80);
    let listed = false;
    for (const lane of request.lanes) {
      const found = byThread.get(lane.threadId);
      if (!found || (filter.agent !== "any" && laneAgent(lane) !== filter.agent)) continue;
      listed = true;
      const thread = threads[lane.threadId];
      const best = [...found].sort((a, b) => kindOf(a.whole, a.kind) - kindOf(b.whole, b.kind)).slice(0, LINES_SHOWN);
      hits.push({
        source: "lane", id: `lane:${lane.threadId}`, request: request.id, agent: laneAgent(lane), title, laneName: many ? lane.name : null,
        place: request.projectName, updated: thread?.updatedAt ?? request.updatedAt, whole: best.some((result) => result.whole), results: best,
        lines: best.map(({ key, who, snippet, at }) => ({ key, who, snippet, ...(at === undefined ? {} : { at }) })),
        messages: thread?.items.filter((item) => item.kind === "you" || item.kind === "agent").length ?? 0, more: !!thread?.earlier,
      });
    }
    if (listed || !find || (since && request.updatedAt < since) || (filter.agent !== "any" && !agentsOf(request).includes(filter.agent))) continue;
    // A request that is still being planned has no lane: what was asked for is all it says so far.
    const asked = find(request.instruction);
    const named = find(request.title);
    if (!asked && !named) continue;
    hits.push({
      source: "lane", id: `request:${request.id}`, request: request.id, agent: agentsOf(request)[0]!, title, laneName: null, place: request.projectName,
      updated: request.updatedAt, whole: !!(asked?.whole || named?.whole), results: [], messages: 0, more: false,
      lines: asked ? [{ key: "asked", who: "you", snippet: asked.snippet }] : [],
    });
  }
  return hits;
}

// MARK: Outside sessions

/** A project's id, compared with the window's own. */
const ID = /^[\w-]{1,64}$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
type Raw = Record<string, unknown>;
const object = (value: unknown): Raw | null => value && typeof value === "object" && !Array.isArray(value) ? value as Raw : null;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const words = (value: unknown, limit: number): string => typeof value === "string" ? value.slice(0, limit) : "";
const count = (value: unknown): number | undefined => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

/** One outside session, as Rust names it. */
export interface OutsideSession { agent: AgentKind; session: string; title: string; project: string | null; place: string; messages: number; updated: number }

function outsideSession(value: unknown): OutsideSession | null {
  const raw = object(value);
  const agent = agentKindOf(raw?.agent);
  if (!raw || !agent || typeof raw.session !== "string" || !UUID.test(raw.session)) return null;
  return {
    agent, session: raw.session, title: words(raw.title, 200) || "Untitled session", place: words(raw.place, 200),
    project: typeof raw.project === "string" && ID.test(raw.project) ? raw.project : null, messages: count(raw.messages) ?? 0, updated: count(raw.updated) ?? 0,
  };
}

/** `session_search`'s answer. */
export function outsideHits(answer: unknown): { hits: OutsideHit[]; truncated: boolean } {
  const raw = object(answer);
  const hits = list(raw?.sessions).slice(0, 200).flatMap((entry): OutsideHit[] => {
    const session = outsideSession(entry);
    const hit = object(entry);
    if (!session || !hit) return [];
    const lines = list(hit.lines).slice(0, LINES_SHOWN).flatMap((value): SessionLine[] => {
      const line = object(value);
      const n = count(line?.n);
      const at = count(line?.at);
      return line && n !== undefined ? [{ key: String(n), who: line.you === true ? "you" : "agent", snippet: words(line.snippet, 400), ...(at === undefined ? {} : { at }) }] : [];
    });
    return [{ source: "outside", id: `${session.agent}:${session.session}`, ...session, whole: hit.whole === true, lines }];
  });
  return { hits, truncated: raw?.truncated === true };
}

export interface OutsideMessage { n: number; you: boolean; at?: number; text: string; cut: boolean }
export interface OutsidePage { session: OutsideSession; items: OutsideMessage[]; first: number; last: number }

/** `session_read`'s answer; null when it isn't one. */
export function outsidePage(answer: unknown): OutsidePage | null {
  const raw = object(answer);
  const session = outsideSession(answer);
  const first = count(raw?.first);
  const last = count(raw?.last);
  if (!raw || !session || first === undefined || last === undefined) return null;
  const items = list(raw.items).slice(0, 500).flatMap((value): OutsideMessage[] => {
    const item = object(value);
    const n = count(item?.n);
    const at = count(item?.at);
    return item && n !== undefined ? [{ n, you: item.you === true, text: words(item.text, 20_000), cut: item.cut === true, ...(at === undefined ? {} : { at }) }] : [];
  });
  return { session, items, first, last };
}

/** Two pages of a session as one, in order, without a repeat. */
export function joinPages(shown: readonly OutsideMessage[], more: readonly OutsideMessage[]): OutsideMessage[] {
  const by = new Map([...shown, ...more].map((item) => [item.n, item]));
  return [...by.values()].sort((a, b) => a.n - b.n);
}

// MARK: The list

/** Every session found: those with the phrase first, newest first, then those with the words apart. */
export function rankHits(hits: readonly SessionHit[], limit: number): SessionHit[] {
  return [...hits].sort((a, b) => Number(b.whole) - Number(a.whole) || b.updated - a.updated || (a.id < b.id ? -1 : 1)).slice(0, limit);
}

/** "128 messages", "400+ messages" for a lane whose earlier ones are on disk, nothing for a request without a lane. */
export function messageWords(hit: Pick<SessionHit, "messages"> & { more?: boolean }): string {
  if (!hit.messages) return "";
  return `${hit.messages.toLocaleString("en-US")}${hit.more ? "+" : ""} ${hit.messages === 1 && !hit.more ? "message" : "messages"}`;
}

// MARK: The index

export interface IndexState {
  outside: boolean;
  agents: boolean;
  /** The agents that keep sessions on this computer. */
  found: AgentKind[];
  sessions: number;
  messages: number;
  bytes: number;
  readAt: number | null;
  reading: { done: number; of: number } | null;
  unreadable: number;
  failed: boolean;
}

/** `session_search_state`'s answer; null when it isn't one (an older core). */
export function indexState(answer: unknown): IndexState | null {
  const raw = object(answer);
  if (!raw || typeof raw.outside !== "boolean") return null;
  const [done, of] = list(raw.reading).map(count);
  return {
    outside: raw.outside, agents: raw.agents === true, found: list(raw.found).flatMap((kind) => agentKindOf(kind) ?? []),
    sessions: count(raw.sessions) ?? 0, messages: count(raw.messages) ?? 0, bytes: count(raw.bytes) ?? 0, readAt: count(raw.readAt) ?? null,
    reading: done !== undefined && of ? { done, of } : null, unreadable: count(raw.unreadable) ?? 0, failed: raw.failed === true,
  };
}

/** The first reading isn't done: what is found so far isn't everything. */
export const firstReading = (state: IndexState): boolean => state.outside && state.readAt === null && !state.failed;

// MARK: Going on elsewhere

/** New request's words from a session that can't go on in place: which one, what was asked and where it ended. */
export function requestFromSession(session: Pick<OutsideSession, "title">, agentName: string, asked: string | null, ended: string | null): string {
  const said = [asked && quotedWords(asked, 600), ended && quotedWords(ended, 900)].filter((part): part is string => !!part);
  return [`Continue from an earlier ${agentName} session, “${session.title}”.`, ...said.map(blockQuote), ""].join("\n\n");
}

/** What a refusal to go on in place offers besides a new request. */
export function refusalOffers(reason: string): "addProject" | null {
  return reason === "projectNotFound" ? "addProject" : null;
}

/** What the index is doing, as a dot and a word beside its switch; nothing when it's off or simply up to date. */
export function indexWords(state: IndexState): { tone: "running" | "failed"; word: string } | null {
  if (!state.outside) return null;
  if (state.failed) return { tone: "failed", word: "Couldn’t be read" };
  if (state.reading) return { tone: "running", word: `Reading ${state.reading.done.toLocaleString("en-US")} of ${state.reading.of.toLocaleString("en-US")}` };
  return state.readAt === null ? { tone: "running", word: "Reading" } : null;
}

/** "412 sessions", "18,204 messages", "24 MB", "read 2 min ago", and how many files couldn't be read. */
export function indexCounts(state: IndexState, size: string, now = Date.now()): string[] {
  const many = (value: number, one: string) => `${value.toLocaleString("en-US")} ${value === 1 ? one : `${one}s`}`;
  return [many(state.sessions, "session"), many(state.messages, "message"), size,
    ...(state.readAt === null ? [] : [`read ${ago(state.readAt, now)}`]), ...(state.unreadable ? [`${many(state.unreadable, "file")} couldn’t be read`] : [])];
}

/** A text cut where it says the words: each place of the phrase, or, where it isn't there, of every word. */
export function markedParts(text: string, words: string): { text: string; hit: boolean }[] {
  const lower = text.toLocaleLowerCase();
  const phrase = words.toLocaleLowerCase();
  // Lowercasing changed the length (İ): the places wouldn't line up, so nothing is marked.
  if (!phrase || lower.length !== text.length) return text ? [{ text, hit: false }] : [];
  const looked = lower.includes(phrase) ? [phrase] : phrase.split(" ").filter(Boolean);
  const hit = new Array<boolean>(text.length).fill(false);
  for (const word of looked) for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + word.length)) hit.fill(true, at, at + word.length);
  const parts: { text: string; hit: boolean }[] = [];
  for (let from = 0, at = 1; at <= text.length; at += 1) {
    if (at < text.length && hit[at] === hit[from]) continue;
    if (from < text.length) parts.push({ text: text.slice(from, at), hit: hit[from]! });
    from = at;
  }
  return parts;
}
