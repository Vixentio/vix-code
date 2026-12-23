import type { Tone } from "@vixentio/ui";

import type { AgentInfo, AgentKind } from "../model/agents.ts";
import { agentProblem } from "../model/botAgents.ts";
import { CLOUD_NAMES, DEFAULT_PROFILE, gatewayName, type CheckState, type CloudKind, type Profile } from "../model/laneOptions.ts";
import { dollarWords, durationWords, type AgentWindow, type EngineUsage } from "../model/usage.ts";
import { THIS_HOST } from "../model/words.ts";
import { agentRowGroups } from "./firstRun.ts";

// Settings › AI accounts (AiAccounts.tsx): what Vix Code knows about each agent's account, which is only what the agent
// reports. Pure, for the tests.

/** An agent's month on this computer, as its lanes reported it: "3 h 10 min · $12.40 reported", or null when it reported
 *  nothing (never an estimate, a plan or a limit: no agent reports those to Vix Code). */
export function monthWords(window: Pick<AgentWindow, "activeMs" | "costUSD"> | undefined): string | null {
  if (!window) return null;
  const parts = [
    window.activeMs !== null ? durationWords(window.activeMs) : null,
    window.costUSD !== null ? `${dollarWords(window.costUSD)} reported` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

/** One agent Vix Code runs, as the page lists it: the sign-in it uses and what it reported this month. */
export interface AccountRow {
  kind: AgentKind;
  name: string;
  /** Its sign-in, in a few words: its own, or why there is none to speak of here. */
  signIn: string;
  /** It can't use the person's usual sign-in: it needs one added here. */
  added: boolean;
  /** Not installed here (or not reported): the row reads quiet. */
  quiet: boolean;
  /** What it reported this month, or the plain reason there is nothing; null until the usage has been read. */
  month: string | null;
  /** `month` is a reported figure, not a reason. */
  reported: boolean;
}

/** The engine's usage read, as far as this page needs it. */
export interface MonthRead {
  loaded: boolean;
  engine: EngineUsage;
  windows: readonly AgentWindow[];
}

/** The agents Vix Code runs, in Vixentio's order, each with only what this computer and its lanes reported. */
export function accountRows(agents: readonly AgentInfo[] | null, read: MonthRead): AccountRow[] {
  return (agentRowGroups(agents)[0]?.rows ?? []).map((row) => {
    const info = agents?.find((agent) => agent.kind === row.kind);
    const added = !!info?.installed && ((info.level === "sandboxed" && !info.usualSignIn) || usualNote(info) !== null);
    const signIn = !agents ? `Checking ${THIS_HOST.inSentence}…` : info?.installed ? (added ? "A sign-in added here" : "Its own sign-in")
      : info ? `Not installed on ${THIS_HOST.inSentence}` : "Not reported by this engine";
    const figure = read.loaded ? monthWords(read.windows.find((each) => each.agent === row.kind)) : null;
    const month = !read.loaded ? null : figure ?? (read.engine === "older" ? "Needs a newer engine"
      : read.engine === "unavailable" ? "The engine didn’t answer" : "Nothing reported");
    return { kind: row.kind, name: row.name, signIn, added, quiet: !!agents && !info?.installed, month, reported: figure !== null };
  });
}

/** Why a sign-in that is there can't be used: its last run was refused. */
export const refusedWords = (refused: NonNullable<Profile["refused"]>, agent: string): string =>
  refused === "accountUnsupported" ? agentProblem(refused, agent)! : `${agent} didn’t accept this sign-in the last time it ran. Sign in again.`;

/** Whether a sign-in can be used, as far as Vix Code knows; null when a cloud or gateway hasn't been checked. */
function signedIn({ provider, check, signedIn }: Profile): boolean | null {
  if (!provider) return signedIn;
  if (provider.kind === "gateway" && !provider.hasToken) return false;
  return check ? check.state === "ready" || check.state === "model" : null;
}

/** Why the usual sign-in isn't used here; null when it is. OpenCode 2 keeps the sign-ins made with it in one file with the
 *  person's sessions, which the engine never opens. */
export function usualNote(info: Pick<AgentInfo, "kind" | "version"> | undefined): string | null {
  const major = Number(/^v?(\d+)\./.exec(info?.version ?? "")?.[1]);
  return info?.kind === "opencode" && major >= 2
    ? "Vix Code doesn’t open this one: OpenCode keeps it with your history." : null;
}

/** The name a sign-in gets when nobody is asked for one: "Vix Code", then "Vix Code 2". */
export function nextSignInName(profiles: readonly Pick<Profile, "name">[]): string {
  const taken = new Set(profiles.map((profile) => profile.name));
  let name = "Vix Code";
  for (let n = 2; taken.has(name); n += 1) name = `Vix Code ${n}`;
  return name;
}

/** "a Codex", "an OpenCode". */
export const withArticle = (name: string): string => `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;

/** An agent's row over its sign-ins: "Signed in", "2 of 3 signed in", "1 of 3 signed in · 2 not checked". */
export function signInWords(row: Pick<AccountRow, "signIn" | "added" | "quiet">, profiles: readonly Profile[]): string {
  if (row.quiet || !profiles.length) return row.signIn;
  // A usual one that can't be used here isn't one of them.
  const used = row.added ? profiles.filter((profile) => profile.id !== DEFAULT_PROFILE) : profiles;
  if (!used.length) return "Needs a sign-in added here";
  const states = used.map(signedIn);
  const ready = states.filter((state) => state === true).length, unknown = states.filter((state) => state === null).length;
  const words = used.length === 1 ? (unknown ? "Not checked" : ready ? "Signed in" : used[0]!.refused ? "Sign-in refused" : "Not signed in") : `${ready} of ${used.length} signed in`;
  return unknown && used.length > 1 ? `${words} · ${unknown} not checked` : words;
}

/** Said once beside the heading when no agent reported anything this month, instead of on every row. */
export function monthNote(rows: readonly AccountRow[]): string | undefined {
  const month = rows[0]?.month;
  if (!month || rows.some((row) => row.reported || row.month !== month)) return undefined;
  return month === "Nothing reported" ? "Nothing reported this month" : `This month: ${month[0]!.toLowerCase()}${month.slice(1)}`;
}

const CHECKED: Record<CheckState, { word: string; tone: Tone }> = {
  ready: { word: "Ready", tone: "done" },
  signIn: { word: "Sign in needed", tone: "waiting" },
  refused: { word: "Refused", tone: "failed" },
  model: { word: "Signed in", tone: "done" },
  failed: { word: "Check failed", tone: "failed" },
};

/** A company cloud's or a gateway's row: which one, how the last Check went and what to do about it. */
export function cloudRow(profile: Profile): { cloud: string; word: string; tone: Tone; detail: string | null } | null {
  const { provider, check } = profile;
  if (!provider) return null;
  if (provider.kind === "gateway") {
    const cloud = gatewayName(provider.address);
    if (!provider.hasToken) return { cloud, word: "Token needed", tone: "waiting", detail: "This Mac doesn’t have its token any more. Choose Replace token." };
    if (!check) return { cloud, word: "Not checked", tone: "draft", detail: null };
    return { cloud, ...(check.state === "ready" ? { word: "Token accepted", tone: "done" as const } : CHECKED[check.state]), detail: check.message || null };
  }
  const cloud = CLOUD_NAMES[provider.kind];
  if (!check) return { cloud, word: "Not checked", tone: "draft", detail: `Sign in with ${provider.signIn} in a terminal, then check.` };
  return { cloud, ...CHECKED[check.state], detail: check.state === "ready" ? null : check.message || null };
}

/** What the add form says about a gateway's token, address and cost. */
export const GATEWAY_WORDS = {
  token: "The token goes into this Mac’s keychain and isn’t shown again. Only Claude Code gets it, once as it starts; the commands the agent runs can’t see it.",
  models: "The names the gateway uses for Claude’s three sizes: Haiku, Sonnet and Opus. A request for a name it doesn’t have stops; no other model or sign-in runs instead.",
  cost: "Costs are what Claude Code counts. A gateway may charge differently.",
  trust: "Use only a gateway you trust. It gets the token and everything Claude Code reads, and if it redirects a request, Claude Code sends the token there too.",
  local: "This address is on this Mac. A program running here gets the token.",
} as const;

/** What the add form asks for each cloud: names, never a key. */
export const CLOUD_FIELDS: Record<CloudKind, { region: string; regionHint: string; name: string; nameHint: string; note: string }> = {
  bedrock: { region: "AWS region", regionHint: "us-east-1", name: "AWS profile", nameHint: "default",
    note: "Names only, never a key. Claude Code signs in with the credentials your aws command keeps; Vix Code doesn’t read them, and the commands the agent runs can’t." },
  vertex: { region: "Region", regionHint: "global", name: "Google Cloud project ID", nameHint: "acme-dev",
    note: "Names only, never a key. Claude Code signs in with the credentials your gcloud command keeps; Vix Code doesn’t read them, and the commands the agent runs can’t." },
};
