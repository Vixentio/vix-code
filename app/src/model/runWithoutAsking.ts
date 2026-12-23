// Never ask as a default (the owner's requests of 2026-12-19 and 2026-12-21): one switch in Settings › Agents under which
// this computer's agents start in Never ask, and the projects and agents with their own default instead. Rust keeps it
// and owns the trust boundary (src-tauri/src/projects.rs and confirm.rs: turning it on is a native yes, and the
// per-project question isn't asked for what follows it); this file only chooses a new request's default.

import type { ModeID } from "./words.ts";

/** A project's or an agent's own default instead of the switch. Only a project's can be Never ask; an agent's only ever asks
 *  more. */
export type Override = "alwaysAsk" | "auto" | "bypassPermissions";
/** What Settings shows for a project or an agent: its own default, or "follow" (the switch). */
export type OverrideChoice = Override | "follow";

export interface RunWithoutAsking {
  on: boolean;
  /** By project id. */
  projects: Record<string, Override>;
  /** By agent id (`claudeCode`, `codex`, …). */
  agents: Record<string, Override>;
}

export const OFF: RunWithoutAsking = { on: false, projects: {}, agents: {} };

export const OVERRIDE_CHOICES: { value: OverrideChoice; label: string }[] = [
  { value: "follow", label: "Default" },
  { value: "alwaysAsk", label: "Always ask" },
  { value: "auto", label: "Auto" },
];

/** A project's choices: Never ask too, which Rust confirms natively when it's chosen. */
export const PROJECT_OVERRIDE_CHOICES: typeof OVERRIDE_CHOICES = [...OVERRIDE_CHOICES, { value: "bypassPermissions", label: "Never ask" }];

/**
 * A new request's permission mode, in this order: the request's own pick, the project's own setting, the agent's own
 * setting, the switch (Never ask while it's on), then Auto. A team request never takes Never ask
 * from the switch (it keeps its own rules); its own pick and the project's and agent's settings still apply. Follow-ups and
 * existing lanes keep their own mode and never come here.
 */
export function newRequestMode({ pick, project, agent, settings, team = false }: {
  pick?: ModeID | null;
  project: string | null;
  agent: string | null;
  settings: RunWithoutAsking;
  team?: boolean;
}): ModeID {
  if (pick) return pick;
  const own = (project ? settings.projects[project] : undefined) ?? (agent ? settings.agents[agent] : undefined);
  if (own) return own;
  return settings.on && !team ? "bypassPermissions" : "auto";
}

/** A further project's mode in a change across repositories: as above, but a pick made for the change never loosens the
 *  project's own setting. */
export function alsoChangeMode(about: Parameters<typeof newRequestMode>[0]): ModeID {
  const strictness: ModeID[] = ["bypassPermissions", "auto", "alwaysAsk"];
  const mode = newRequestMode(about);
  const own = about.project ? about.settings.projects[about.project] : undefined;
  return own && strictness.indexOf(own) > strictness.indexOf(mode) ? own : mode;
}

export function overrideOf(settings: RunWithoutAsking, kind: "project" | "agent", id: string): OverrideChoice {
  return (kind === "project" ? settings.projects[id] : settings.agents[id]) ?? "follow";
}

function overrides(value: unknown, words: readonly unknown[]): Record<string, Override> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, Override] => words.includes(entry[1])));
}

/** Rust's answer (`run_without_asking_state`), read defensively: anything unexpected is off. */
export function parseRunWithoutAsking(value: unknown): RunWithoutAsking {
  if (!value || typeof value !== "object") return OFF;
  const raw = value as { on?: unknown; projects?: unknown; agents?: unknown };
  if (typeof raw.on !== "boolean") return OFF;
  return { on: raw.on, projects: overrides(raw.projects, ["alwaysAsk", "auto", "bypassPermissions"]), agents: overrides(raw.agents, ["alwaysAsk", "auto"]) };
}
