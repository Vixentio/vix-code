// Talking with a bot (engine `botChatV1`; src-tauri/src/bot_chat.rs). Pure: what a conversation adds to a bot's messages,
// read once more after the engine and Rust, their order, their words, and the text of a coding request. What a bot wrote
// comes from a run that read other people's mail: a draft is only text for the person to send, a request is only text
// for a card, and neither ever becomes the person's own words.

import { agentProblem, parseWhy, type AgentWhy } from "./botAgents.ts";
import type { ModeID } from "./words.ts";

export const CHAT_LIMITS = { say: 4_000, address: 254, subject: 300, body: 10_000, waiting: 5 } as const;

/** What a suggestion is, from the engine's fixed set; an older digest's has none. */
export type SuggestionKind = "reply" | "prepare" | "look" | "code";
const SUGGESTION_KINDS: readonly string[] = ["reply", "prepare", "look", "code"];

export type ChatState = "waiting" | "reading" | "working" | "answered" | "failed" | "stopped";
const CHAT_STATES: readonly string[] = ["waiting", "reading", "working", "answered", "failed", "stopped"];

export interface MailDraft { to: string; subject: string; body: string }
/** Work on the project's code; `asked`: the person asked for it in their own words (the engine decides that from them). */
export interface CodeWork { text: string; asked: boolean }
export interface AboutSuggestion { message: string; suggestion: number; kind?: SuggestionKind }

/** What a conversation adds to a message; every part is absent when it has none. */
export interface ChatParts {
  /** The person's message: where it has come to, and why it got no answer. */
  state?: ChatState;
  problem?: string;
  why?: AgentWhy;
  /** The suggestion they pressed. */
  about?: AboutSuggestion;
  /** Their words were kept for the bot's later runs: in its memory, or as a note. */
  kept?: "memory" | "notes";
  /** The bot's answer: the message it answers, a mail to send, work on code. */
  reply?: string;
  draft?: MailDraft;
  request?: CodeWork;
  /** The addresses in its words that are a read item's own, whole (`shortAddress`). */
  addresses?: string[];
}

/** As much of a message as the order and the words here need (model/localBots.ts `BotMessage`). */
export interface ChatMessage extends ChatParts { id: string; at: number; from: "bot" | "person"; kind: string; text: string }

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);

export const suggestionKind = (value: unknown): SuggestionKind | undefined =>
  SUGGESTION_KINDS.includes(value as string) ? value as SuggestionKind : undefined;

/** One plain address, as Rust checks it before a draft is opened or saved. */
export function isAddress(text: string): boolean {
  return text.length <= CHAT_LIMITS.address && !text.includes("..")
    && /^[A-Za-z0-9_][A-Za-z0-9._%+'-]{0,63}@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,24}$/.test(text);
}

export function parseChatParts(value: Row): ChatParts {
  const parts: ChatParts = {};
  if (value.from === "person") {
    if (CHAT_STATES.includes(value.state as string)) parts.state = value.state as ChatState;
    if (typeof value.problem === "string") {
      parts.problem = value.problem;
      const why = parseWhy(value);
      if (Object.keys(why).length) parts.why = why;
    }
    if (value.kept === "memory" || value.kept === "notes") parts.kept = value.kept;
    const about = value.about;
    if (isRow(about) && typeof about.message === "string" && Number.isInteger(about.suggestion)) {
      const kind = suggestionKind(about.kind);
      parts.about = { message: about.message.toLowerCase(), suggestion: about.suggestion as number, ...(kind && { kind }) };
    }
    return parts;
  }
  if (Array.isArray(value.addresses)) {
    const addresses = value.addresses.filter((item): item is string => typeof item === "string" && item.startsWith("https://")).slice(0, 100);
    if (addresses.length) parts.addresses = addresses;
  }
  if (value.kind !== "answer" || typeof value.reply !== "string") return parts;
  parts.reply = value.reply.toLowerCase();
  const { draft, request } = value;
  if (isRow(draft) && typeof draft.to === "string" && typeof draft.subject === "string" && typeof draft.body === "string") {
    parts.draft = { to: isAddress(draft.to) ? draft.to : "", subject: draft.subject, body: draft.body };
  }
  if (isRow(request) && typeof request.text === "string") parts.request = { text: request.text, asked: request.asked === true };
  return parts;
}

// ---- Order ---------------------------------------------------------------------------------------------------------

/** The bot is on it. */
export const underWay = (message: ChatParts): boolean => message.state === "reading" || message.state === "working";
export const unanswered = (message: ChatParts): boolean => message.state === "waiting" || underWay(message);

/** The engine's order (oldest first, a message joins the end when its turn comes), with what still waits below it all. */
export const inThreadOrder = <M extends ChatParts>(messages: readonly M[]): M[] =>
  [...messages.filter((m) => m.state !== "waiting"), ...messages.filter((m) => m.state === "waiting")];

/**
 * The thread with a message put in: in its place, or at the end when its turn has just come (as the engine keeps it).
 * `answer`: the engine's answer to a press, which the notifications can overtake: it never takes a message back to where
 * it was.
 */
export function withMessage<M extends ChatMessage>(messages: readonly M[], message: M, answer = false): M[] {
  const at = messages.findIndex((m) => m.id === message.id);
  if (at < 0) {
    // The bot's answer can overtake what it answers: that still goes above it.
    const answered = messages.findIndex((m) => m.reply === message.id);
    return answered < 0 ? [...messages, message] : [...messages.slice(0, answered), message, ...messages.slice(answered)];
  }
  const old = messages[at]!;
  if (answer && old.at >= message.at) return [...messages];
  const joins = (message.state === "waiting" || message.state === "reading") && old.state !== message.state;
  if (joins) return [...messages.filter((m) => m.id !== message.id), message];
  return messages.map((m) => (m.id === message.id ? message : m));
}

const key = (message: string, index: number) => `${message}:${index}`;

/** The suggestions the bot was told to do, by `message:index`, and how that stands: a failed or stopped one is open again. */
export function suggestionStates(messages: readonly ChatParts[]): Record<string, "working" | "done"> {
  const states: Record<string, "working" | "done"> = {};
  for (const message of messages) {
    if (!message.about) continue;
    const at = key(message.about.message, message.about.suggestion);
    if (unanswered(message)) states[at] = "working";
    else if (message.state === "answered") states[at] = "done";
  }
  return states;
}

/** A later answer drafted the same mail again, so this one folds. */
export function replacedDraft(messages: readonly ChatMessage[], id: string): boolean {
  const at = messages.findIndex((m) => m.id === id);
  const draft = messages[at]?.draft;
  return !!draft && messages.slice(at + 1).some((m) => m.draft && m.draft.to === draft.to && (!!draft.to || m.draft.subject === draft.subject));
}

// ---- Words ---------------------------------------------------------------------------------------------------------

/** A suggestion's button, by what it is: never the bot's words. `short` is the narrow panel's. */
export function actionWord(kind: SuggestionKind | undefined, short = false): string {
  switch (kind) {
    case "reply": return short ? "Draft" : "Draft reply";
    case "prepare": return short ? "Prepare" : "Prepare notes";
    case "look": return short ? "Look" : "Look into it";
    case "code": return short ? "Request…" : "Make a request…";
    default: return "Do this";
  }
}

/** Where a question stands. `accounts` names the bot's connected accounts ("Gmail and Stripe"): reading them is the slow part. */
export function stateWord(state: ChatState, accounts: string | null = null): string {
  switch (state) {
    case "waiting": return "Waits for its turn";
    case "reading": return accounts ? `Reading ${accounts}. This can take a minute.` : "Reading its sources…";
    case "working": return "Working on it…";
    case "answered": return "Answered";
    case "failed": return "Not answered";
    case "stopped": return "Stopped";
  }
}

const PROBLEMS: Record<string, string> = {
  timedOut: "It took longer than five minutes, so it was stopped.",
  projectNotFound: "Its project isn’t on this computer any more. Choose another in Settings.",
  projectChanged: "Its project’s folder isn’t the one it was saved with. Choose it again in Settings.",
  interrupted: "Vix Code closed before it could answer.",
};

/** Why the bot failed, in a sentence that names the agent when it was the agent's; null when nothing is known. */
export const failureWord = (problem: string | undefined, agent = "Claude Code", why: AgentWhy = {}): string | null =>
  PROBLEMS[problem ?? ""] ?? agentProblem(problem ?? "", agent, why);
/** Why a message got no answer. */
export const problemWord = (problem: string | undefined, agent = "Claude Code", why: AgentWhy = {}): string => failureWord(problem, agent, why) ?? "Something went wrong, so there’s no answer.";

export const keptWord = (kept: "memory" | "notes"): string => (kept === "memory" ? "Kept in its memory" : "Kept for its next runs");

// ---- A draft -------------------------------------------------------------------------------------------------------

export type MailPlace = "gmail" | "mail";

/** `encodeURIComponent` leaves five characters Rust's builder encodes. */
const encoded = (text: string) => encodeURIComponent(text.replace(/[\ud800-\udfff]/gu, "\ufffd")).replace(/[!'()*]/g, "%00");

/** Whether a draft fits a link to that place (Rust builds it and has the last word): long ones are for copying. */
export function fitsLink(draft: MailDraft, place: MailPlace, windows = /Windows/i.test(globalThis.navigator?.userAgent ?? "")): boolean {
  const body = place === "gmail" ? draft.body : draft.body.replace(/\n/g, "\r\n");
  const fixed = place === "gmail" ? "https://mail.google.com/mail/?view=cm&fs=1&to=&su=&body=".length : "mailto:?subject=&body=".length;
  const length = fixed + encoded(draft.to).replace("%40", "@").length + encoded(draft.subject).length + encoded(body).length;
  return length <= (place === "gmail" ? 6_000 : windows ? 2_000 : 8_000);
}

/** The blanks the bot left for the person to fill in: [date], [link left out]. */
export const blanksOf = (text: string): string[] => [...new Set([...text.matchAll(/\[[^\][\n]{1,60}\]/g)].map((m) => m[0]))];

// ---- A coding request ----------------------------------------------------------------------------------------------

/** Where a request started from an answer is remembered (`LocalBots.started`). */
export const requestKey = (answer: string) => `${answer}:request`;

/** Whether a card starts by itself: the person asked for the change in their own words, and the agent will ask before it
 *  changes anything it shouldn't. In Never ask, and for a bot's own idea, they press Start. */
export const startsItself = (work: CodeWork, mode: ModeID): boolean => work.asked && mode !== "bypassPermissions";
