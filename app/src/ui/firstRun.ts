// The first minutes in the window (no project, the first request, no agent CLI): what they show, derived from state
// only. Pure, so the words and states are tested without a window.

import type { Tone } from "@vixentio/ui";

import { LEVELS, agentGroups, agentState, agentStatus, listedAgents, type AgentInfo, type AgentKind, type AgentStatus } from "../model/agents.ts";
import { registryEntry } from "../model/agentRegistry.ts";
import { THIS_HOST, type ModeID } from "../model/words.ts";

/** One agent as the New request page lists it: its name, the version this computer reported, and a dot and a word. */
export interface AgentRow {
  kind: AgentKind;
  name: string;
  version: string | null;
  tone: Tone;
  word: string;
  /** The picker's own line: what it can't do, or why it can't be chosen. */
  note: string | null;
  /** The picker's install line, as text to copy; only when the agent isn't installed. */
  installHint: string | null;
  /** The picker's update line, as text to copy; only when this computer's copy is too old. */
  updateHint: string | null;
  /** What holds it back: its word and what the word means (the engine's `level`). */
  level: { word: string; detail: string } | null;
  /** How to sign in to it here: the words before its command, and the command itself, to copy. */
  signIn: { words: string; command: string | null } | null;
  /** Where to get it, when the engine has no install line for it. */
  website: string | null;
  /** The person added it, with this command. */
  command: string | null;
}

/** Signing in to an agent (Settings › Agents). Its usual sign-in, where Vix Code can lend it to the sandbox; otherwise one
 *  made here, since a sandboxed agent can't read the rest of the person's files, or anything in the Keychain. */
function signInStep(info: AgentInfo | undefined): AgentRow["signIn"] {
  if (!info || info.status !== "runs" || info.level === null || !(info.signIn || info.command)) return null;
  if (info.signIn && info.usualSignIn) return { words: "Sign in once in Terminal with", command: info.signIn };
  if (info.level === "asksFirst") return null;
  return { words: "To sign in, add a sign-in under AI accounts.", command: null };
}

/** Every agent the list shows, in Vixentio's order, with what this computer said about it. `agents` null: the engine hasn't answered. */
export function agentRows(agents: readonly AgentInfo[] | null): AgentRow[] {
  return rowsOf(listedAgents(agents), agents);
}

/** The rows under their quiet headings: "Runs here" first (always: what's installed, and the four Vix Code suggests), then
 *  the others, found here, not installed or not offered. */
export interface AgentRowGroup {
  status: AgentStatus;
  title: string;
  rows: AgentRow[];
}

export function agentRowGroups(agents: readonly AgentInfo[] | null): AgentRowGroup[] {
  return agentGroups(agents).map((group) => ({ status: group.status, title: group.title, rows: rowsOf(group.kinds, agents) }));
}

/** The agents Vix Code runs, as a sentence: "Claude Code, Codex or Gemini CLI". */
export function runnableNames(agents: readonly AgentInfo[] | null): string {
  const names = (agentRowGroups(agents)[0]?.rows ?? []).filter((row) => registryEntry(row.kind)?.offered).map((row) => row.name);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
}

function rowsOf(kinds: readonly AgentKind[], agents: readonly AgentInfo[] | null): AgentRow[] {
  return kinds.map((kind) => {
    const state = agentState(kind, agents);
    const info = agents?.find((agent) => agent.kind === kind);
    const base = {
      kind, name: state.name, version: info?.installed ? info.version : null, installHint: state.installHint, updateHint: state.updateHint,
      level: info?.level ? LEVELS[info.level] : null, signIn: signInStep(info), command: info?.command ?? null,
      website: info && !info.installed && !state.installHint ? info.website : null,
    };
    if (state.tone === "checking") return { ...base, tone: "draft", word: "Checking", note: null };
    // The agents Vix Code lists but doesn't run: never "Found" in the ready sense; their note says what Vix Code needs.
    const status = agentStatus(kind, agents);
    if (status === "found") return { ...base, tone: "draft", word: "Not run here yet", note: state.note };
    if (status === "notInstalled") return { ...base, tone: "draft", word: "Not installed", note: state.note };
    if (status === "notOffered") return { ...base, tone: "draft", word: "Not offered", note: state.note };
    if (state.usable) return { ...base, tone: "review", word: "Found", note: state.note };
    if (info && !info.installed) return { ...base, tone: "waiting", word: "Not installed", note: null };
    if (info && !info.supported) return { ...base, tone: "waiting", word: "Needs an update", note: state.note };
    return { ...base, tone: "waiting", word: "Not available", note: state.note };
  });
}

/** The engine named its agents and none can run here: nothing can start until one is installed or updated. An empty
 *  answer says nothing about this computer, so it never counts. */
export function noAgentReady(agents: readonly AgentInfo[] | null): boolean {
  return !!agents?.length && listedAgents(agents).every((kind) => !agentState(kind, agents).usable);
}

/** Nothing has been asked in this window yet: the New request page is the home and explains itself. */
export function isFirstRequest(order: readonly string[]): boolean {
  return order.length === 0;
}

/** A request to try, about the person's own code. Clicking one only fills the field; nothing is sent. `text` is what
 *  goes in the field and `caret` where typing continues (a blank the person completes). */
export interface RequestExample {
  label: string;
  text: string;
  caret: number;
}

const example = (label: string, before: string, after = ""): RequestExample => ({ label, text: before + after, caret: before.length });

export const REQUEST_EXAMPLES: readonly RequestExample[] = [
  example("Explain this project", "Explain how this project is organised and where its main parts live."),
  example("Add tests for…", "Add tests for "),
  example("Fix the failing test in…", "Fix the failing test in "),
  example("Explain how … works", "Explain how ", " works"),
];

/** What a click on an example leaves in the field. Words the person already typed are never replaced. */
export function fillExample(chosen: RequestExample, current: string): { text: string; caret: number } {
  if (current.trim()) return { text: current, caret: current.length };
  return { text: chosen.text, caret: chosen.caret };
}

/** The app's preferences (the store's `preferences` port: main.tsx passes the webview's storage). */
export type Preferences = Pick<Storage, "getItem" | "setItem">;

/** Where the pickers' first-run lines are remembered as seen. */
export const PICKER_HINTS_KEY = "firstRun.pickerHints";

/** The lines under the composer that say what Agent, Model and Mode mean: shown until the first request is sent. */
export function pickerHints(preferences: Preferences | undefined): boolean {
  try {
    return preferences?.getItem(PICKER_HINTS_KEY) !== "seen";
  } catch {
    return true;
  }
}

export function rememberPickerHints(preferences: Preferences | undefined): void {
  try {
    preferences?.setItem(PICKER_HINTS_KEY, "seen");
  } catch {
    // Unremembered, the lines show again next time: harmless.
  }
}

/** The model picker's line, for the chosen agent: Vixentio routes Claude Code's models; other agents choose their own. */
export function modelHint(kind: AgentKind): string {
  if (registryEntry(kind)?.models === "router") return "Auto picks a Claude model for each step. Choose one to use it throughout.";
  return `Uses ${registryEntry(kind)?.name ?? "the agent"}'s own default. Choose a model to use it throughout.`;
}

export const AGENT_HINT = `Which coding agent does the work. Each runs on ${THIS_HOST.inSentence} with its own sign-in.`;
export const MODE_HINT = "What the agent may do without asking you. Each mode is described below.";

/** What Send does, said before the first one. `planned`: something can say how to split the request (Vixentio's planner,
 *  or Claude Code here); without it one agent starts at once. */
export function whatHappensNext({ planned, project, mode = "auto" }: { planned: boolean; project: string; mode?: ModeID }): string {
  if (planned) {
    const several = mode === "alwaysAsk" ? "you approve the split before several start" : "a request with separate parts gets an agent for each";
    return `Say what you want. One agent takes it, and ${several}. Each works in its own copy of ${project}, and you can stop any of them at any time.`;
  }
  return `One agent starts at once in its own copy of ${project}, so your folder stays unchanged. You can stop it at any time.`;
}

/** Said once, signed out, where the account's features would be. */
export const signedOutNote = "Team work, team bots and cloud runs come with a Vixentio account.";

const SIGN_IN_WORDS: Record<string, string> = {
  invalidCredentials: "That email and password don't match an account.",
  offline: "Vix Code can't reach Vixentio. Check the connection and try again.",
  rateLimited: "Too many tries. Wait a minute, then try again.",
};

/** A refused password sign-in in plain words: Rust's own sentence when it sent one, else one for its reason. */
export function signInFailure(error: unknown): string {
  const refused = (error && typeof error === "object" ? error : {}) as { reason?: unknown; message?: unknown };
  if (typeof refused.message === "string" && refused.message.trim() && typeof refused.reason === "string") return refused.message;
  const reason = typeof refused.reason === "string" ? refused.reason : "";
  return SIGN_IN_WORDS[reason] ?? "Vixentio didn't accept the sign-in just now. Try again in a moment.";
}
