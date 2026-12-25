// A lane's model and how hard its agent works (engine `laneOptionsV1`, gaps 2.6 and 2.7), the person's sign-ins per
// agent (`agentProfilesV1`, gap 2.13), and resuming a lane when its agent's usage limit resets (gap 2.14). Pure: the
// store calls the engine and keeps what it answered; views read from here. Nothing is chosen for the person: an absent
// choice is the agent's own default (Auto for Claude Code), and only what the engine says an agent takes is offered.

import type { AgentInfo, AgentKind } from "./agents.ts";

/** What the person chose for a lane besides its agent. null: the default. */
export interface LaneChoice {
  model: string | null;
  effort: string | null;
  thinking: boolean | null;
  fast: boolean | null;
}

export const DEFAULT_CHOICE: LaneChoice = { model: null, effort: null, thinking: null, fast: null };

/** What an agent takes besides its model, as the engine reported it (`agents.list`'s efforts, thinking, fast). */
export interface OptionSupport {
  efforts: string[];
  thinking: boolean;
  fast: boolean;
}

const WORD = /^[a-z]{1,16}$/;
const flag = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);

/** `agents.list`'s option fields for one agent, read defensively (an older engine: none). */
export function optionSupport(item: Record<string, unknown>): OptionSupport {
  const efforts = Array.isArray(item.efforts) ? [...new Set(item.efforts.filter((word): word is string => typeof word === "string" && WORD.test(word)))].slice(0, 8) : [];
  return { efforts, thinking: item.thinking === true, fast: item.fast === true };
}

export const NO_OPTIONS: OptionSupport = { efforts: [], thinking: false, fast: false };

/** The agent's option support from the engine's last list. */
export function supportFor(kind: AgentKind, agents: readonly AgentInfo[] | null | undefined): OptionSupport {
  return agents?.find((agent) => agent.kind === kind)?.options ?? NO_OPTIONS;
}

/** The engine can change a lane's model and options mid-chat (`laneOptionsV1`): it said what each agent takes. */
export const canConfigure = (agents: readonly AgentInfo[] | null | undefined): boolean => !!agents?.some((agent) => agent.laneOptions);

/** Whether the agent takes anything besides its model (the lane shows the options control only then). */
export const hasOptions = (support: OptionSupport): boolean => support.efforts.length > 0 || support.thinking || support.fast;

const EFFORT_WORDS: Record<string, string> = { minimal: "Minimal", low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };

/** An effort word as the menu shows it; an unknown word as itself, capitalized. */
export function effortLabel(word: string): string {
  return EFFORT_WORDS[word] ?? word.charAt(0).toUpperCase() + word.slice(1);
}

/** The choice with only what the agent takes (a model is the menu's to check): an effort it doesn't list and switches it
 *  doesn't have become the default, so a stale choice is never sent. */
export function fitChoice(choice: LaneChoice, support: OptionSupport): LaneChoice {
  return {
    model: choice.model || null,
    effort: choice.effort && support.efforts.includes(choice.effort) ? choice.effort : null,
    thinking: support.thinking ? choice.thinking : null,
    fast: support.fast ? choice.fast : null,
  };
}

/** The options as `thread_start` and `thread_configure` take them; null when there's nothing to send. */
export function optionsParam(choice: LaneChoice): { effort: string | null; thinking: boolean | null; fast: boolean | null } | null {
  return choice.effort || choice.thinking !== null || choice.fast !== null ? { effort: choice.effort, thinking: choice.thinking, fast: choice.fast } : null;
}

/** A lane's choice as `thread.list` or `thread.configure` answered it. */
export function parseChoice(model: unknown, options: unknown): LaneChoice {
  const raw = options && typeof options === "object" ? (options as Record<string, unknown>) : {};
  return {
    model: typeof model === "string" && model.trim() && model.length <= 100 ? model.trim() : null,
    effort: typeof raw.effort === "string" && WORD.test(raw.effort) ? raw.effort : null,
    thinking: flag(raw.thinking),
    fast: flag(raw.fast),
  };
}

/** The short words beside the lane's model: its effort, then thinking and fast mode when on. Empty: all defaults. */
export function choiceSummary(choice: LaneChoice): string {
  return [choice.effort ? effortLabel(choice.effort) : null, choice.thinking ? "Thinking" : null, choice.fast ? "Fast" : null].filter(Boolean).join(" · ");
}

export const sameChoice = (a: LaneChoice, b: LaneChoice): boolean =>
  a.model === b.model && a.effort === b.effort && a.thinking === b.thinking && a.fast === b.fast;

// MARK: Sign-ins

export interface Profile {
  /** "default" (the person's usual sign-in) or the engine's id. */
  id: string;
  /** null for "default". */
  name: string | null;
  signedIn: boolean;
  /** The sign-in is there, and the last run on it was refused, as the engine's word. */
  refused?: "notSignedIn" | "accountUnsupported";
  /** An earlier one signed in to the same account (Claude Code says so): a lane never moves between the two. */
  sameAccountAs?: string;
  /** Claude Code on a company's cloud (`claudeProvidersV1`): its names and the command the person signs in with. Or through
   *  a gateway (`claudeGatewaysV1`): its address, its names for the models and whether this computer has the token. */
  provider?: (CloudNames & { signIn: string }) | (GatewayNames & { kind: "gateway"; hasToken: boolean });
  /** What its last Check found; absent until the person asks. */
  check?: { state: CheckState; message: string };
}

export type CloudKind = "bedrock" | "vertex";
/** What a company cloud sign-in is made of: names, never a key. The core and the engine check them. */
export interface CloudNames {
  kind: CloudKind;
  region: string;
  /** The AWS profile's name, or the Google Cloud project's ID. */
  name: string;
}
export const CLOUD_NAMES: Record<CloudKind, string> = { bedrock: "Amazon Bedrock", vertex: "Google Vertex AI" };

/** What a gateway sign-in is made of besides its token, which only the core's credential store has. */
export interface GatewayNames {
  address: string;
  /** What the gateway calls Claude's small, middle and large model. */
  small: string;
  middle: string;
  large: string;
}
/** openrouter.ai/docs/cookbook/coding-agents/claude-code-integration, read 2026-12-21. */
export const OPENROUTER: GatewayNames = {
  address: "https://openrouter.ai/api",
  small: "~anthropic/claude-haiku-latest",
  middle: "~anthropic/claude-sonnet-latest[1m]",
  large: "~anthropic/claude-opus-latest[1m]",
};
/** "OpenRouter", or the address's host. */
export const gatewayName = (address: string): string =>
  address === OPENROUTER.address ? "OpenRouter" : address.replace(/^[a-z]+:\/\//, "").replace(/\/.*$/, "") || "Gateway";
/** Whether a typed address is this computer's own; those may do without https. */
export const isThisComputer = (address: string): boolean => /^https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(address.trim());

const CHECK_STATES = ["ready", "signIn", "refused", "model", "failed"] as const;
export type CheckState = (typeof CHECK_STATES)[number];

export interface AgentProfiles {
  agent: AgentKind;
  profiles: Profile[];
}

export const DEFAULT_PROFILE = "default";
const PROFILE_ID = /^(default|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

const line = (value: unknown, limit: number): string =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, limit) : "";

function cloudOf(item: Record<string, unknown>): Pick<Profile, "provider" | "check"> {
  const raw = item.provider as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw !== "object" || (raw.kind !== "bedrock" && raw.kind !== "vertex" && raw.kind !== "gateway")) return {};
  const models = (raw.models ?? {}) as Record<string, unknown>;
  const provider: NonNullable<Profile["provider"]> = raw.kind === "gateway"
    ? { kind: raw.kind, address: line(raw.address, 300), small: line(models.small, 200), middle: line(models.middle, 200), large: line(models.large, 200), hasToken: raw.hasToken === true }
    : { kind: raw.kind, region: line(raw.region, 32), name: line(raw.name, 140), signIn: line(raw.signIn, 240) };
  const found = item.check as Record<string, unknown> | null | undefined;
  const state = CHECK_STATES.find((each) => each === found?.state);
  return { provider, ...(state ? { check: { state, message: line(found?.message, 600) } } : {}) };
}

function profilesOf(raw: unknown): Profile[] {
  const list = Array.isArray(raw) ? raw : [];
  const seen = new Set<string>();
  return list.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id.toLowerCase() : "";
    if (!PROFILE_ID.test(id) || seen.has(id)) return [];
    seen.add(id);
    const name = typeof item.name === "string" ? item.name.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 40) : "";
    const same = typeof item.sameAccountAs === "string" ? item.sameAccountAs.toLowerCase() : "";
    const refused: Profile["refused"] = item.refused === "notSignedIn" || item.refused === "accountUnsupported" ? item.refused : undefined;
    return [{ id, name: id === DEFAULT_PROFILE ? null : name || "Sign-in", signedIn: item.signedIn === true,
      ...(item.signedIn !== true && refused ? { refused } : {}),
      ...(item.signedIn === true && same !== id && PROFILE_ID.test(same) ? { sameAccountAs: same } : {}), ...cloudOf(item) }];
  }).slice(0, 8);
}

/** One agent's profiles as `agents.addProfile`/`removeProfile`/`orderProfiles` answer them. */
export function parseAgentProfiles(raw: unknown): AgentProfiles | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  if (typeof item.agent !== "string" || !/^[a-z][a-zA-Z0-9]{1,31}$/.test(item.agent)) return null;
  return { agent: item.agent, profiles: profilesOf(item.profiles) };
}

/** `agents.profiles`' answer. */
export function parseProfiles(raw: unknown): AgentProfiles[] {
  const list = raw && typeof raw === "object" && Array.isArray((raw as { agents?: unknown }).agents) ? (raw as { agents: unknown[] }).agents : [];
  return list.flatMap((entry) => parseAgentProfiles(entry) ?? []);
}

/** The order with one profile moved up (-1) or down (+1); unchanged at an end. */
export function moveProfile(order: readonly string[], id: string, by: -1 | 1): string[] {
  const index = order.indexOf(id);
  const to = index + by;
  if (index < 0 || to < 0 || to >= order.length) return [...order];
  const next = [...order];
  next.splice(to, 0, ...next.splice(index, 1));
  return next;
}

/** A profile's name as rows show it. */
export const profileName = (profile: Profile): string => profile.name ?? "Your usual sign-in";

// MARK: Usage limits

/** What a sign-in in Settings › AI accounts would change about a lane's failure: its agent has none, or none for the
 *  chosen model; null for any other. */
export function signInMissing(failure: { code: string; message: string } | null | undefined): "agent" | "model" | null {
  if (failure?.code === "notSignedIn") return "agent";
  return failure?.code === "modelUnavailable" && failure.message.includes("Settings › AI accounts") ? "model" : null;
}

/** Its agent's sign-in couldn't be renewed just then: the person's sign-in is fine, and another try is all it takes. */
export const renewalFailed = (task: { status: string; failure?: { code: string } | null } | null | undefined): boolean =>
  task?.status === "failed" && task.failure?.code === "signInNotSaved";

/** When a lane stopped on its agent's usage limit: the reset the agent gave (ms), or null when it gave none. Undefined
 *  when the lane didn't stop on a usage limit. */
export function usageLimitReset(task: { status: string; failure: { code: string; resetsAt?: number } | null } | null | undefined): number | null | undefined {
  if (!task || task.status !== "failed" || task.failure?.code !== "usageLimited") return undefined;
  return task.failure.resetsAt ?? null;
}

/** "5:00 AM" today, "Mon 5:00 AM" within a week, a date after that. */
export function resetWords(at: number, now: number, locale?: string): string {
  const date = new Date(at);
  const time = date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" });
  const sameDay = new Date(now).toDateString() === date.toDateString();
  if (sameDay) return time;
  if (at - now < 6 * 24 * 3600_000) return `${date.toLocaleDateString(locale, { weekday: "short" })} ${time}`;
  return `${date.toLocaleDateString(locale, { month: "short", day: "numeric" })} ${time}`;
}

/** How long until a scheduled resume fires; never negative, and a minute's slack after the reset so the agent's limit has
 *  really reset when the turn runs again. */
export const resumeDelay = (at: number, now: number): number => Math.max(0, at - now + 60_000);
