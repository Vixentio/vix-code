// Team setup: a team's saved prompts and standing instructions, and a team project's non-secret variables, as the
// server keeps them (the `sharing` function's `teamPrompts*` and `teamEnv*` actions; the Vixentio repository's
// docs/plans/2026-12-19-team-setup-prompts-env.md and supabase/functions/_shared/sharing/teamSetup.ts). Every member
// reads both; editors propose prompts, approvers save them and decide proposals (never their own); only approvers set
// variables. The server decides each time; this file reads answers defensively, checks words before a round trip with
// the server's own bounds and name rule, and says each refusal in plain words. Anything malformed is dropped.

import type { TeamProject } from "./cloud.ts";

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (value: unknown): string | null => (typeof value === "string" && ID.test(value) ? value.toLowerCase() : null);
const length = (value: string) => [...value].length;

export type PromptKind = "prompt" | "instruction";
export const PROMPT_LIMITS = { name: 80, body: 4_000 } as const;

/** A team prompt at its latest version. `instruction`s go to every agent run of the team; `prompt`s are picked in the composer. */
export interface TeamPrompt {
  id: string;
  kind: PromptKind;
  name: string;
  body: string;
  /** Its latest version (1 and up); a proposal or a save names it as its base. */
  latest: number;
  authorName: string | null;
  approvedByName: string | null;
  savedAt: string | null;
}

export type ProposalState = "open" | "accepted" | "declined" | "withdrawn";

/** A proposed new prompt, or a change to one (`prompt` is the prompt it changes, or a new prompt's id). */
export interface PromptProposal {
  id: string;
  prompt: string;
  base: number;
  kind: PromptKind;
  name: string;
  body: string;
  state: ProposalState;
  proposedBy: string | null;
  proposedByName: string | null;
  createdAt: string | null;
}

export interface TeamPrompts {
  prompts: TeamPrompt[];
  /** Open proposals: editors and approvers see them, viewers get none. */
  proposals: PromptProposal[];
  canPropose: boolean;
  canSave: boolean;
}

const kind = (value: unknown): PromptKind | null => (value === "prompt" || value === "instruction" ? value : null);
const whole = (value: unknown, low: number, high: number): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= high ? value : null;

function prompt(row: unknown): TeamPrompt | null {
  if (!isRow(row) || row.archived === true) return null;
  const key = id(row.id), k = kind(row.kind), name = text(row.name), body = text(row.body), latest = whole(row.latest, 1, 200);
  if (!key || !k || !name?.trim() || body === null || latest === null) return null;
  return { id: key, kind: k, name: name.trim(), body, latest, authorName: text(row.authorName), approvedByName: text(row.approvedByName),
    savedAt: text(row.savedAt) };
}

function proposal(row: unknown): PromptProposal | null {
  if (!isRow(row)) return null;
  const key = id(row.id), target = id(row.prompt), k = kind(row.kind), name = text(row.name), body = text(row.body), base = whole(row.base, 0, 200);
  const state = row.state === "open" || row.state === "accepted" || row.state === "declined" || row.state === "withdrawn" ? row.state : null;
  if (!key || !target || !k || !name?.trim() || body === null || base === null || !state) return null;
  return { id: key, prompt: target, base, kind: k, name: name.trim(), body, state, proposedBy: id(row.proposedBy),
    proposedByName: text(row.proposedByName), createdAt: text(row.createdAt) };
}

/** `teamPrompts`: the live prompts (instructions first, as the server orders them), open proposals and what the person may do. */
export function parseTeamPrompts(answer: unknown): TeamPrompts {
  const row = isRow(answer) ? answer : {};
  const list = <T>(value: unknown, read: (item: unknown) => T | null) => (Array.isArray(value) ? value.map(read).filter((item): item is T => item !== null) : []);
  return {
    prompts: list(row.prompts, prompt).slice(0, 50),
    proposals: list(row.proposals, proposal).filter((item) => item.state === "open").slice(0, 50),
    canPropose: row.canPropose === true,
    canSave: row.canSave === true,
  };
}

/** A prompt as a save or a decision answers it (`{prompt}`), or null. */
export function parseSavedPrompt(answer: unknown): TeamPrompt | null {
  return isRow(answer) ? prompt(answer.prompt) : null;
}

/** A proposal as a proposal, decision or withdrawal answers it (`{proposal}`), or null. */
export function parseProposal(answer: unknown): PromptProposal | null {
  return isRow(answer) ? proposal(answer.proposal) : null;
}

/** What's wrong with a prompt's words before it's sent, in plain words; null when they fit. */
export function promptProblem(name: string, body: string): string | null {
  const one = name.replace(/\s+/g, " ").trim();
  if (!one) return "Give the prompt a name.";
  if (length(one) > PROMPT_LIMITS.name) return `Keep the name to ${PROMPT_LIMITS.name} characters.`;
  if (!body.trim()) return "Write what the prompt says.";
  if (length(body) > PROMPT_LIMITS.body) return `Keep the prompt to ${PROMPT_LIMITS.body.toLocaleString("en-US")} characters.`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b-\u001f\u007f]/.test(body.replace(/\r\n?/g, "\n"))) return "Take out the special characters, then try again.";
  return null;
}

/** The name and body as they are sent: the name on one line, the body's line breaks as `\n`. */
export function promptWords(name: string, body: string): { name: string; body: string } {
  return { name: name.replace(/\s+/g, " ").trim(), body: body.replace(/\r\n?/g, "\n").trim() };
}

/** The team's prompts a composer's `/` offers for a query: `prompt`s only, by name (starts first, then contains), at most 8. */
export function slashPrompts(prompts: readonly TeamPrompt[], query: string): TeamPrompt[] {
  const q = query.trim().toLowerCase();
  const offered = prompts.filter((item) => item.kind === "prompt");
  if (!q) return offered.slice(0, 8);
  const starts = offered.filter((item) => item.name.toLowerCase().startsWith(q));
  const contains = offered.filter((item) => !starts.includes(item) && item.name.toLowerCase().includes(q));
  return [...starts, ...contains].slice(0, 8);
}

/**
 * The `/` the composer offers prompts for: a `/` at the start of the text or after a space or line break, followed by
 * the word typed so far, with the caret right after it. Null when the caret isn't in one.
 */
export function slashAt(value: string, caret: number): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const match = /(^|\s)\/([^\s/]{0,40})$/.exec(before);
  if (!match) return null;
  return { start: caret - match[2]!.length - 1, query: match[2]! };
}

/** The text with the `/word` at `start` replaced by the prompt's body. */
export function insertPrompt(value: string, slash: { start: number; query: string; caret?: number }, body: string): { value: string; caret: number } {
  const end = slash.start + 1 + slash.query.length;
  const next = value.slice(0, slash.start) + body + value.slice(end);
  return { value: next, caret: slash.start + (slash.caret ?? body.length) };
}

// MARK: - Environment variables

/** The exact names a team variable may have, besides the public prefixes (the server's `teamEnvExactNames`). */
export const ENV_EXACT_NAMES: readonly string[] = ["NODE_ENV", "PORT", "HOST", "TZ", "LOG_LEVEL"];
/** Apps' public prefixes (the server's `teamEnvPublicPrefixes`). All but `APP_` go to a browser bundle. */
export const ENV_PUBLIC_PREFIXES: readonly string[] = ["NEXT_PUBLIC_", "VITE_", "EXPO_PUBLIC_", "REACT_APP_", "PUBLIC_", "NUXT_PUBLIC_",
  "VUE_APP_", "GATSBY_", "STORYBOOK_", "APP_"];
const envName = /^[A-Z_][A-Z0-9_]{0,63}$/;
const browserPrefix = /^(NEXT_PUBLIC_|VITE_|EXPO_PUBLIC_|REACT_APP_|PUBLIC_|NUXT_PUBLIC_|VUE_APP_|GATSBY_|STORYBOOK_)/;
export const ENV_LIMITS = { value: 1_000, perProject: 50 } as const;

/**
 * Whether a name may be a team variable: the server's rule, copied exactly (`envNameAllowed` in teamSetup.ts,
 * `private.team_env_name_ok` in SQL). One of the exact names, or a public prefix and something after it; never a name
 * that reads as a secret's.
 */
export function envNameAllowed(name: string): boolean {
  if (!envName.test(name)) return false;
  const listed = ENV_EXACT_NAMES.includes(name)
    || ENV_PUBLIC_PREFIXES.some((prefix) => name.startsWith(prefix) && name.length > prefix.length);
  if (!listed) return false;
  if (/(PASSWORD|PASSWD|_PWD$|SECRET|TOKEN|CREDENTIAL|PRIVATE|COOKIE)/.test(name)) return false;
  return browserPrefix.test(name) || !/(API_?KEY|ACCESS_?KEY|_KEY$|^KEY$)/.test(name);
}

/** The rule in words, for the editor. */
export const ENV_RULE = "Only app settings can be shared: NODE_ENV, PORT, HOST, TZ, LOG_LEVEL, or names starting with VITE_, NEXT_PUBLIC_, APP_ and the like.";

/** Why a name can't be a team variable, in plain words; null when it may. */
export function envNameProblem(name: string): string | null {
  if (!name) return "Name the variable.";
  if (!envName.test(name)) return "Use capital letters, digits and underscores, starting with a letter or underscore, up to 64 characters.";
  if (/(PASSWORD|PASSWD|_PWD$|SECRET|TOKEN|CREDENTIAL|PRIVATE|COOKIE|API_?KEY|ACCESS_?KEY|_KEY$|^KEY$)/.test(name) && !envNameAllowed(name)) {
    return "That name reads as a secret’s. Use project secrets for secret values.";
  }
  if (ENV_PUBLIC_PREFIXES.includes(name)) return "Add a name after the prefix.";
  return envNameAllowed(name) ? null : ENV_RULE;
}

/** A long unbroken run of token characters mixing lower case, upper case and digits (the server's `looksLikeToken`). */
function looksLikeToken(value: string): boolean {
  return (value.match(/[A-Za-z0-9+/=_-]{32,}/g) ?? []).some((run) => /[a-z]/.test(run) && /[A-Z]/.test(run) && /[0-9]/.test(run));
}

/**
 * Why a value can't be shared, in plain words; null when it may. One line of at most 1,000 characters; a password in an
 * address or a key-like run is refused here before a round trip (the server also scans it for every known secret).
 */
export function envValueProblem(value: string): string | null {
  if (length(value) > ENV_LIMITS.value) return "Keep the value to 1,000 characters.";
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(value)) return "Keep the value on one line.";
  if (/:\/\/[^/\s@]*:[^/\s@]+@/.test(value) || looksLikeToken(value)) return "This looks like a secret. Use project secrets for secret values.";
  return null;
}

export interface TeamVariable {
  name: string;
  value: string;
  setByName: string | null;
  updatedAt: string | null;
  /** Set before the names became an allowlist: still listed and deletable, never given to a dev server. */
  retired: boolean;
}

export interface TeamEnv {
  variables: TeamVariable[];
  /** Approvers only. */
  canEdit: boolean;
  revision: string | null;
}

/** `teamEnv`: the project's variables, by name, and whether the person may change them. */
export function parseTeamEnv(answer: unknown): TeamEnv {
  const row = isRow(answer) ? answer : {};
  const seen = new Set<string>();
  const variables = (Array.isArray(row.variables) ? row.variables : []).flatMap((item): TeamVariable[] => {
    if (!isRow(item)) return [];
    const name = text(item.name), value = text(item.value);
    if (!name || !envName.test(name) || value === null || seen.has(name)) return [];
    seen.add(name);
    return [{ name, value, setByName: text(item.setByName), updatedAt: text(item.updatedAt), retired: !envNameAllowed(name) }];
  });
  return { variables: variables.slice(0, ENV_LIMITS.perProject), canEdit: row.canEdit === true,
    revision: typeof row.revision === "string" ? row.revision : null };
}

/** A refusal in words, for the codes team setup answers; null for one it doesn't. Never the server's message. */
export function teamSetupWords(error: unknown): string | null {
  const reason = error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : error;
  switch (reason) {
    case "invalid_team_prompt": return "Vixentio didn’t take that prompt. Check its name and words, then try again.";
    case "team_prompt_not_found": return "This prompt is gone. Refresh to see the team’s prompts.";
    case "team_prompt_approvers_only": return "Only the team’s owner and the approvers they named save prompts. Propose it instead.";
    case "team_prompt_editors_only": return "Only the team’s editors and owner propose prompts.";
    case "team_prompt_changed": return "Someone changed this prompt meanwhile. Refresh, then make your change again.";
    case "too_many_team_prompts": return "The team has 50 prompts or proposals already. Archive or decide one first.";
    case "too_many_team_prompt_versions": return "This prompt has 200 versions. Save it as a new prompt instead.";
    case "team_prompt_name_taken": return "The team already has a prompt with that name. Choose another name.";
    case "team_prompt_proposal_not_found": return "This proposal is gone. Refresh to see what’s open.";
    case "team_prompt_own_proposal": return "Someone else decides your own proposal.";
    case "team_prompt_proposal_closed": return "This proposal was already decided or withdrawn.";
    case "team_prompt_archived": return "This prompt was archived. Refresh to see the team’s prompts.";
    case "secret_in_text": return "This looks like it holds a secret. Take it out, then try again.";
    case "invalid_team_env": return "Use a name in capital letters and a value on one line of at most 1,000 characters.";
    case "team_env_approvers_only": return "Only the team’s owner and the approvers they named change variables.";
    case "too_many_team_env": return "This project has 50 variables already. Delete one first.";
    case "team_env_name_reserved": return ENV_RULE;
    case "team_env_project_not_found": return "That project isn’t in the team any more. Refresh and choose another.";
    case "team_env_secret_name": return "The project already has a secret with that name, and the secret always wins. Choose another name.";
    case "secret_in_value": return "This looks like a secret. Use project secrets for secret values.";
    case "rate_limited": case "rateLimited": return "Too many changes for now. Wait a few minutes, then try again.";
    case "team_role_not_allowed": return "Only the team’s editors and owner do that.";
    case "not_in_team": case "not_a_member": return "You’re no longer in this team. Refresh to see your teams.";
    case "team_paused": case "team_agents_paused": case "feature_paused": return "The team is paused for now. Try again once it’s back on.";
    default: return null;
  }
}

/** Whether a refusal says the server doesn't have these actions at all (an older Vixentio): the feature is left out. */
export function notOnServer(error: unknown): boolean {
  const reason = error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : error;
  return reason === "unknown_action" || reason === "invalid_action" || reason === "notAllowed";
}

/** The teams the person is in, each once, from the team projects they can see. */
export function teamsOf(links: readonly TeamProject[]): { share: string; title: string; projects: TeamProject[] }[] {
  const teams = new Map<string, { share: string; title: string; projects: TeamProject[] }>();
  for (const link of links) {
    const team = teams.get(link.share) ?? { share: link.share, title: link.teamTitle || "Team", projects: [] };
    team.projects.push(link);
    teams.set(link.share, team);
  }
  return [...teams.values()];
}
