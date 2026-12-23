// Getting started: the sidebar's short list of what blocks a new window (a coding agent installed and signed in, a
// project folder, GitHub CLI installed and signed in for Publish), then the workflow steps (a request, a review, a
// bot) and optional team setup (sign in, invite your team when signed in and owning a team). Every step is done only
// when the window's own state says so; nothing is ticked by a click, and no new probe spends tokens. Hiding the list,
// and the list finishing, are remembered in the app's preferences (the webview's storage, as the other UI preferences
// are), never in Rust. Pure, so the steps and their words are tested without a window.

import type { AgentInfo } from "./agents.ts";
import type { AgentProfiles } from "./laneOptions.ts";
import { reviewable } from "./publication.ts";
import type { Request } from "./request.ts";
import { THIS_HOST } from "./words.ts";

export type AgentReadiness = "checking" | "ready" | "notInstalled" | "needsUpdate" | "notSignedIn";
export type GitHubReadiness = "checking" | "ready" | "missing" | "signedOut";

/** What the window holds, as the list reads it. */
export interface OnboardingFacts {
  /** Whether a runnable coding agent is installed and signed in (from Settings › Agents and AI accounts); null to omit. */
  agent?: AgentReadiness | null;
  /** The agent that needs an update or sign-in, when known. */
  agentName?: string | null;
  /** Project folders on this computer. */
  projects: number;
  /** Whether `gh` is installed and signed in for Publish; null when Publish isn't available here or unchecked. */
  github?: GitHubReadiness | null;
  /** Requests in this window, in any state. */
  requests: number;
  /** A request's change has been taken to Review (or published from it). */
  reviewed: boolean;
  /** The newest request whose change waits for review and hasn't been taken there yet; null when none does. */
  toReview: string | null;
  /** Bots on this computer; null when this engine doesn't run bots, so the step can't be done here. */
  bots: number | null;
  /** Signed in to Vixentio; null until the core has said. */
  signedIn: boolean | null;
  /** Signed in and owning at least one team. */
  ownsTeam?: boolean;
  /** An owned team already has another member or a pending invitation. */
  teamInvited?: boolean;
}

export type OnboardingAction =
  | { kind: "openSettings"; section: "agents" | "accounts" | "account" }
  | { kind: "githubRecover"; action: "installCli" | "signIn" }
  | { kind: "addProject" }
  | { kind: "newRequest" }
  | { kind: "review"; request: string }
  | { kind: "newBot" }
  | { kind: "signIn" };

export interface OnboardingStep {
  id: "agent" | "project" | "github" | "request" | "review" | "bot" | "account" | "inviteTeam";
  title: string;
  /** One line under the title: what is wrong, or what it is. */
  detail: string;
  done: boolean;
  /** Listed, but never counted and never holding the list open. */
  optional: boolean;
  /** The one thing that fixes or does it; none once done, or while there's nothing to act on. */
  action: OnboardingAction | null;
}

export interface Checklist {
  steps: OnboardingStep[];
  /** Counted steps done, and how many are counted (the optional ones aren't). */
  done: number;
  total: number;
  complete: boolean;
}

/**
 * Coding agent readiness from what Settings › Agents (`agents.list`) and Settings › AI accounts (`agents.profiles`)
 * already know. Never probes any agent with tokens: an agent that doesn't report profiles (Claude Code today) counts
 * as ready once installed and supported.
 */
export function agentReadiness(
  agents: readonly AgentInfo[] | null | undefined,
  profiles: readonly AgentProfiles[] | null | undefined,
): { state: AgentReadiness; name: string | null } {
  if (!agents) return { state: "checking", name: null };
  const runnable = agents.filter((agent) => (agent.status ?? "runs") === "runs");
  const usable = runnable.filter((agent) => agent.installed && agent.supported);
  if (!usable.length) {
    const outdated = runnable.find((agent) => agent.installed && !agent.supported);
    if (outdated) return { state: "needsUpdate", name: outdated.name };
    return { state: "notInstalled", name: null };
  }
  const signedIn = usable.some((agent) => {
    const list = profiles?.find((entry) => entry.agent === agent.kind);
    // A company's cloud counts until a check says otherwise: only the person asks for one.
    return !list || list.profiles.some((profile) => profile.signedIn || (profile.provider && !profile.check));
  });
  if (signedIn) return { state: "ready", name: null };
  return { state: "notSignedIn", name: usable[0]!.name };
}

/** The facts from the window's state. `projects` and `requests` are what the store holds; `order` is newest first. */
export function onboardingFacts(input: {
  agents?: readonly AgentInfo[] | null;
  profiles?: readonly AgentProfiles[] | null;
  github?: GitHubReadiness | null;
  projects: readonly unknown[];
  order: readonly string[];
  requests: Readonly<Record<string, Request>>;
  bots: { available: boolean; count: number };
  signedIn: boolean | null;
  ownsTeam?: boolean;
  teamInvited?: boolean;
}): OnboardingFacts {
  const requests = input.order.map((id) => input.requests[id]).filter((request): request is Request => !!request);
  const agent = input.agents === undefined ? undefined : agentReadiness(input.agents, input.profiles);
  return {
    ...(agent ? { agent: agent.state, agentName: agent.name } : {}),
    projects: input.projects.length,
    ...(input.github !== undefined ? { github: input.github } : {}),
    requests: requests.length,
    reviewed: requests.some((request) => !!request.publication),
    toReview: requests.find((request) => !request.publication && reviewable(request))?.id ?? null,
    bots: input.bots.available ? input.bots.count : null,
    signedIn: input.signedIn,
    ...(input.ownsTeam !== undefined ? { ownsTeam: input.ownsTeam } : {}),
    ...(input.teamInvited !== undefined ? { teamInvited: input.teamInvited } : {}),
  };
}

function agentStep(state: AgentReadiness, name: string | null | undefined): OnboardingStep {
  switch (state) {
    case "ready":
      return { id: "agent", title: "Coding agent ready", detail: `A coding agent is installed and ready on ${THIS_HOST.inSentence}.`, done: true, optional: false, action: null };
    case "notInstalled":
      return { id: "agent", title: "Install a coding agent", detail: `No coding agent was found on ${THIS_HOST.inSentence}. Open Settings to install Claude Code, Codex, Gemini CLI or OpenCode.`, done: false, optional: false, action: { kind: "openSettings", section: "agents" } };
    case "needsUpdate":
      return { id: "agent", title: name ? `Update ${name}` : "Update a coding agent", detail: `${name ?? "Your coding agent"} on ${THIS_HOST.inSentence} is too old for Vix Code. Open Settings to update it.`, done: false, optional: false, action: { kind: "openSettings", section: "agents" } };
    case "notSignedIn":
      return { id: "agent", title: name ? `Sign in to ${name}` : "Sign in to a coding agent", detail: `${name ?? "Your coding agent"} is installed but not signed in. Open AI accounts to check its sign-in.`, done: false, optional: false, action: { kind: "openSettings", section: "accounts" } };
    case "checking":
      return { id: "agent", title: "Check coding agent", detail: `Checking which coding agents are installed on ${THIS_HOST.inSentence}.`, done: false, optional: false, action: null };
  }
}

function githubStep(state: GitHubReadiness): OnboardingStep {
  switch (state) {
    case "ready":
      return { id: "github", title: "GitHub CLI ready", detail: "gh is installed and signed in for Publish.", done: true, optional: false, action: null };
    case "missing":
      return { id: "github", title: "Install GitHub CLI", detail: "Publish needs gh to open pull requests. Open Terminal to install it.", done: false, optional: false, action: { kind: "githubRecover", action: "installCli" } };
    case "signedOut":
      return { id: "github", title: "Sign in to GitHub", detail: "gh isn’t signed in, so Publish can’t open pull requests. Open Terminal to run gh auth login.", done: false, optional: false, action: { kind: "githubRecover", action: "signIn" } };
    case "checking":
      return { id: "github", title: "Check GitHub CLI", detail: "Checking whether gh is installed and signed in for Publish.", done: false, optional: false, action: null };
  }
}

export function checklist(facts: OnboardingFacts): Checklist {
  const step = (id: OnboardingStep["id"], title: string, detail: string, done: boolean, action: OnboardingAction | null, optional = false): OnboardingStep =>
    ({ id, title, detail, done, optional, action: done ? null : action });
  const steps: OnboardingStep[] = [];
  if (facts.agent !== undefined && facts.agent !== null) {
    steps.push(agentStep(facts.agent, facts.agentName));
  }
  steps.push(
    step("project", "Add a project", "Make a new one, clone a repository, or open a folder.", facts.projects > 0, { kind: "addProject" }),
  );
  if (facts.github !== undefined && facts.github !== null) {
    steps.push(githubStep(facts.github));
  }
  steps.push(
    step("request", "Start a request", "Ask an agent for a change; it works in its own copy.", facts.requests > 0, { kind: "newRequest" }),
    step("review", "Review a change",
      facts.toReview ? "A change is ready. Read it, then publish it or ask for more." : "When an agent finishes a change, it waits here for you.",
      facts.reviewed, facts.toReview ? { kind: "review", request: facts.toReview } : null),
  );
  if (facts.bots !== null) steps.push(step("bot", "Make a bot", "It reads what you choose and writes you one message.", facts.bots > 0, { kind: "newBot" }));
  if (facts.signedIn !== null) steps.push(step("account", "Sign in to Vixentio", "For team work, team bots and cloud runs.", facts.signedIn, { kind: "signIn" }, true));
  if (facts.signedIn === true && facts.ownsTeam === true) {
    steps.push(step("inviteTeam", "Invite your team", "Add teammates in Settings › Teams to share work, reviews and team memory.", Boolean(facts.teamInvited), { kind: "openSettings", section: "account" }, true));
  }
  const counted = steps.filter((each) => !each.optional);
  const done = counted.filter((each) => each.done).length;
  return { steps, done, total: counted.length, complete: done === counted.length };
}

/** The app's preferences (main.tsx passes the webview's storage). */
export type Preferences = Pick<Storage, "getItem" | "setItem">;

export const CHECKLIST_KEY = "onboarding.checklist";
export const BOTS_CARD_KEY = "onboarding.botsCard";
export const HOSTING_TEAM_KEY = "hosting.team";

export function rememberedHostingTeam(preferences: Preferences | undefined): string {
  const value = read(preferences, HOSTING_TEAM_KEY)?.trim() ?? "";
  return value && value.length <= 128 ? value : "";
}

export function rememberHostingTeam(preferences: Preferences | undefined, team: string): void {
  const value = team.trim();
  if (value && value.length <= 128) write(preferences, HOSTING_TEAM_KEY, value);
}

/** Picks the shown hosting team: the chosen or remembered one while it is in `teams`, else the fallback or earliest entry. */
export function pickHostingTeam(
  teams: ReadonlyMap<string, string>,
  selected: string,
  fallback: string | undefined,
): string | undefined {
  if (selected && teams.has(selected)) return selected;
  if (fallback && teams.has(fallback)) return fallback;
  return teams.keys().next().value;
}

export type ChecklistPreference = "hidden" | "done" | "shown" | null;

export function checklistPreference(preferences: Preferences | undefined): ChecklistPreference {
  const value = read(preferences, CHECKLIST_KEY);
  return value === "hidden" || value === "done" || value === "shown" ? value : null;
}

export function checklistHidden(preference: ChecklistPreference | undefined): boolean {
  return preference === "hidden" || preference === "done";
}

export function checklistShown(list: Checklist, preference: ChecklistPreference): boolean {
  return list.total > 0 && (preference === "shown" || (preference === null && !list.complete));
}

/** An unfinished list resumes automatic dismissal. Keep an already finished list visible until Hide. */
export function showChecklist(preferences: Preferences | undefined, list: Checklist | null): ChecklistPreference {
  const preference = !list || list.complete ? "shown" : null;
  write(preferences, CHECKLIST_KEY, preference ?? "");
  return preference;
}

export function hideChecklist(preferences: Preferences | undefined): void {
  write(preferences, CHECKLIST_KEY, "hidden");
}

/** Called once every counted step is done, so the list doesn't come back when a request is removed later. */
export function rememberChecklistDone(preferences: Preferences | undefined): void {
  write(preferences, CHECKLIST_KEY, "done");
}

/** The empty Bots section's card, until Skip. */
export function botsCardShown(preferences: Preferences | undefined): boolean {
  return read(preferences, BOTS_CARD_KEY) !== "skipped";
}

export function skipBotsCard(preferences: Preferences | undefined): void {
  write(preferences, BOTS_CARD_KEY, "skipped");
}

function read(preferences: Preferences | undefined, key: string): string | null {
  try {
    return preferences?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(preferences: Preferences | undefined, key: string, value: string): void {
  try {
    preferences?.setItem(key, value);
  } catch {
    // Unremembered, the list or card shows again next launch: harmless.
  }
}
