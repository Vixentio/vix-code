// A lane's side chats, fork (and reassign) and pause (engine protocol 1.10; design § 3 and § 6.2). Pure: the engine's
// answers and notifications in, what the window shows out. Words the engine sends are content: they're shown through
// the safe Markdown components, never as HTML.

import { agentWords } from "./agentWords.ts";
import { agentName, agentProblem, type AgentKind } from "./agents.ts";
import { idOf, timestamp } from "./thread.ts";

type Raw = Record<string, unknown>;
const object = (value: unknown): Raw | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null);
const words = (value: unknown, limit: number) => (typeof value === "string" ? value.slice(0, limit) : "");
/** A thread id as the engine makes them: a UUID, lowercase. */
const uuid = (value: unknown): string => {
  const id = idOf(value);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(id) ? id : "";
};

interface Refusal {
  reason: string;
  message: string;
}

// Side chats

/** One question and its answer. `side` is the engine's id once it started answering. */
export interface SideExchange {
  id: string;
  question: string;
  answer: string;
  side: string | null;
  /** asking: sent, not started yet; answering: the answer streams; then how it ended. */
  status: "asking" | "answering" | "answered" | "stopped" | "failed" | "refused";
  /** Why it was refused or didn't finish, in plain words; null otherwise. */
  problem: string | null;
  at: number;
}

/** A lane's side chat for this session: never saved (the engine keeps none across a restart either). */
export interface SideChat {
  open: boolean;
  exchanges: SideExchange[];
}

export const SIDE_NOT_SAVED = "Not saved.";
/** A side chat on its way when the engine stopped. */
export const SIDE_ENGINE_STOPPED = "The engine stopped, so this side chat ended. Ask again once it’s running.";
export const SIDE_PLACEHOLDER = "Ask about this work…";
/** The engine's own bound for a question. */
export const SIDE_QUESTION_LIMIT = 4_000;
/** Exchanges kept per lane for the session. */
const KEPT = 20;

export const emptySideChat: SideChat = { open: false, exchanges: [] };

/** The exchange that's still on its way, if any: one per lane at a time, as the engine allows. */
export function sideInFlight(chat: SideChat | undefined): SideExchange | null {
  return chat?.exchanges.find((exchange) => exchange.status === "asking" || exchange.status === "answering") ?? null;
}

export function sideAsked(chat: SideChat | undefined, id: string, question: string, now: number): SideChat {
  const exchange: SideExchange = { id, question: question.trim(), answer: "", side: null, status: "asking", problem: null, at: now };
  return { open: true, exchanges: [...(chat?.exchanges ?? []), exchange].slice(-KEPT) };
}

const change = (chat: SideChat, match: (exchange: SideExchange) => boolean, edit: (exchange: SideExchange) => SideExchange): SideChat => {
  const index = chat.exchanges.findIndex(match);
  if (index < 0) return chat;
  const before = chat.exchanges[index]!;
  const after = edit(before);
  if (after === before) return chat;
  const exchanges = chat.exchanges.slice();
  exchanges[index] = after;
  return { ...chat, exchanges };
};

/** `thread.side` answered with the side chat's id: the answer streams from here. */
export function sideStarted(chat: SideChat, id: string, side: string): SideChat {
  return change(chat, (exchange) => exchange.id === id, (exchange) =>
    exchange.status === "asking" ? { ...exchange, side, status: "answering" } : { ...exchange, side });
}

export function sideRefused(chat: SideChat, id: string, refusal: Refusal): SideChat {
  return change(chat, (exchange) => exchange.id === id, (exchange) => ({ ...exchange, status: "refused", problem: sideRefusalWords(refusal) }));
}

export interface SideActivity {
  thread: string;
  side: string;
  kind: "message" | "end";
  text: string;
  succeeded: boolean;
  reason: string | null;
  at?: number;
}

/** `thread.sideActivity`, checked; null when it isn't one. */
export function parseSideActivity(params: Raw): SideActivity | null {
  const thread = idOf(params.thread);
  const side = idOf(params.side);
  const kind = params.kind;
  if (!thread || !side || (kind !== "message" && kind !== "end")) return null;
  return {
    thread, side, kind, ...timestamp(params.at),
    text: agentWords(params.text),
    succeeded: params.succeeded === true,
    reason: typeof params.reason === "string" ? params.reason.slice(0, 64) : null,
  };
}

/** A piece of the answer, or its end. Activity for a side chat this window didn't ask about changes nothing. The
 * engine answers `thread.side` before the answer streams, but the two reach the window on different paths: activity
 * that arrives first belongs to the one question still waiting for its id (one per lane at a time). */
export function sideActivity(chat: SideChat, activity: SideActivity): SideChat {
  const known = chat.exchanges.some((exchange) => exchange.side === activity.side);
  const match = (exchange: SideExchange) => known ? exchange.side === activity.side : exchange.side === null && exchange.status === "asking";
  return change(chat, match, (found) => {
    const exchange = { ...found, side: activity.side };
    if (exchange.status !== "asking" && exchange.status !== "answering") return found;
    if (activity.kind === "message") {
      const piece = activity.text.trim();
      if (!piece) return exchange;
      const answer = agentWords(exchange.answer ? `${exchange.answer}\n\n${piece}` : piece);
      return { ...exchange, answer, status: "answering" };
    }
    if (activity.succeeded) return { ...exchange, status: "answered", problem: null };
    if (activity.reason === "stopped") return { ...exchange, status: "stopped", problem: null };
    return { ...exchange, status: "failed", problem: sideEndWords(activity.reason) };
  });
}

/** Why a side chat couldn't start, in plain words. */
export function sideRefusalWords(refusal: Refusal): string {
  switch (refusal.reason) {
    case "sideChatUnavailable": return "Side chats work with Claude Code lanes.";
    case "sideChatBusy": return "A side chat is already answering in this lane. Stop it or wait for its answer.";
    case "threadNotFound": return "This lane isn’t running in the engine any more, so it can’t answer a side chat.";
    case "invalidInput":
    case "invalidParams": return `Ask in ${SIDE_QUESTION_LIMIT.toLocaleString("en-US")} characters or fewer.`;
    default: return refusal.message || "The side chat couldn’t start.";
  }
}

/** Why an answer didn't finish (the engine's fixed words), or null when it was stopped on purpose or finished. */
export function sideEndWords(reason: string | null): string {
  switch (reason) {
    case "timedOut": return "The answer took too long, so it stopped. Ask something narrower.";
    case "notSignedIn": return "Claude Code isn’t signed in on this computer. Check its sign-in in Settings › AI accounts, then ask again.";
    case "usageLimited": return "Claude Code reached its usage limit. Ask again when it resets.";
    case "modelUnavailable": return "The lane’s model isn’t available to Claude Code right now.";
    case "guardViolation": return "The answer stopped: a side chat may only read the lane’s copy.";
    case "agentUnavailable": return "Claude Code couldn’t start for the side chat.";
    default: return "The side chat couldn’t finish.";
  }
}

/** What "Send to the agent" puts in the lane's composer: the answer as written, for the person to edit and send. */
export function sideDraft(exchange: SideExchange, current: string): string {
  const answer = exchange.answer.trim();
  if (!answer) return current;
  return current.trim() ? `${current.trimEnd()}\n\n${answer}` : answer;
}

/** `/side ` typed at the start of a lane's composer opens its side chat; what follows is the question so far. */
export function sideCommand(text: string): string | null {
  return /^\/side(\s|$)/u.test(text) && text.length >= 6 ? text.slice(6) : null;
}

// Pause

/** As `thread.list` and `thread.pause` say it. `none` reads as no pause. */
export type PauseWord = "requested" | "held" | "expired";

export function parsePause(value: unknown): PauseWord | null {
  return value === "requested" || value === "held" || value === "expired" ? value : null;
}

/** `thread.pause`'s and `thread.continue`'s answer: the state after it; null when unreadable. */
export function parsePauseAnswer(value: unknown): PauseWord | "none" | null {
  const state = object(value)?.state;
  return state === "none" ? "none" : parsePause(state);
}

export const PAUSING = "Pausing after this step…";
export const PAUSED = "Paused";
/** The engine gives no time the hold began, so the window says only how long a hold may last (its 540 s). */
export const PAUSE_LIMIT = "It stops by itself after 9 minutes.";

/** Whether the window should keep reading the engine's list for this pause (a request or a hold). */
export const pauseWatched = (pause: PauseWord | null | undefined) => pause === "requested" || pause === "held";

export function pauseRefusalWords(refusal: Refusal): string {
  switch (refusal.reason) {
    case "notRunning":
    case "wrongState": return "The agent isn’t working, so there’s nothing to pause.";
    default: return refusal.message || "The lane couldn’t be paused.";
  }
}

// Fork and reassign

/** Where a forked request came from, kept in the saved request so its line survives a restart. */
export interface ForkedFrom {
  thread: string;
  turn: number;
  /** The source request's title when the fork was made. */
  title: string;
}

export function parseForkedFrom(value: unknown): ForkedFrom | null {
  const raw = object(value);
  const thread = uuid(raw?.thread);
  const turn = raw?.turn;
  if (!raw || !thread || typeof turn !== "number" || !Number.isSafeInteger(turn) || turn < 0) return null;
  return { thread, turn, title: words(raw.title, 400) };
}

/** "Forked from Tidy the parser, turn 3"; turn 0 is the request's start. */
export function forkLine(from: ForkedFrom): string {
  const title = from.title.trim() || "an earlier request";
  return from.turn === 0 ? `Forked from ${title}, at its start` : `Forked from ${title}, turn ${from.turn}`;
}

export interface ForkResult {
  thread: string;
  task: string;
  copy: string;
  branch?: string;
  agent: AgentKind | null;
  forkedFrom: { thread: string; turn: number };
}

/** `thread.fork`'s answer, checked; null when it isn't one. */
export function parseForkResult(value: unknown): ForkResult | null {
  const raw = object(value);
  const thread = uuid(raw?.thread);
  const from = object(raw?.forkedFrom);
  const source = uuid(from?.thread);
  const turn = from?.turn;
  if (!raw || !thread || !source || typeof turn !== "number" || !Number.isSafeInteger(turn) || turn < 0) return null;
  const branch = typeof raw.branch === "string" && raw.branch.length <= 1024 ? { branch: raw.branch } : {};
  return {
    thread, task: idOf(raw.task), copy: words(raw.copy, 4096), ...branch,
    agent: typeof raw.agent === "string" && raw.agent ? raw.agent.slice(0, 32) : null,
    forkedFrom: { thread: source, turn },
  };
}

/** What a reassign's first message says until the person changes it. */
export const CONTINUE_MESSAGE = "Continue from here.";

/**
 * The model `thread.fork` gets: absent keeps the source's (only with the source's agent), `auto` is Auto. The sheet
 * starts at the source's model, so leaving it is sending nothing.
 */
export function forkModel(source: { agent: AgentKind; model: string | null }, agent: AgentKind, chosen: string): string | null {
  const model = chosen.trim();
  if (agent !== source.agent) return model || null;
  if (model === (source.model ?? "")) return null;
  return model || "auto";
}

export function forkRefusalWords(refusal: Refusal, agent: AgentKind): string {
  switch (refusal.reason) {
    case "teamLane": return "A team request can’t be forked here: its review is the team’s.";
    case "checkpointNotFound": return "That turn’s checkpoint isn’t kept any more. Choose a later turn.";
    case "checkpointsUnavailable": return "This lane has no checkpoints to fork from.";
    case "forkTooLarge": return "That turn changed too much to start a new request from.";
    case "copyFailed": return "Vix Code couldn’t make a copy of the lane for the fork.";
    case "threadNotFound": return "This lane isn’t running in the engine any more.";
    case "agentNotInstalled":
    case "agentNeedsUpdate":
    case "agentNeverAsks":
    case "agentUnavailable": return agentProblem(refusal.reason, agent) ?? refusal.message;
    default: return refusal.message || `The fork couldn’t be made with ${agentName(agent)}.`;
  }
}
