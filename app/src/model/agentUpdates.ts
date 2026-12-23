// The coding agents' own command lines and their newer versions (src-tauri/src/agent_updates.rs): what the core found on
// this computer, read defensively, and the few words Settings › Agents and the card by the agent picker say about it.
// The core decides everything; the page can name an agent and turn a switch.

export type AgentUpdateState = "upToDate" | "available" | "waiting" | "queued" | "updating" | "updated" | "failed" | "unknown";

export interface AgentUpdate {
  agent: string;
  installed: string | null;
  newest: string | null;
  state: AgentUpdateState;
  /** Why it failed, or why Vix Code doesn't update this copy. */
  why: string | null;
  canUpdate: boolean;
  /** Its own settings turn its automatic updates off. */
  selfOff: boolean;
  /** The line to copy. */
  command: string;
}

export interface AgentUpdates {
  automatic: boolean;
  seen: boolean;
  checking: boolean;
  checkedAt: number | null;
  agents: AgentUpdate[];
}

const STATES: readonly AgentUpdateState[] = ["upToDate", "available", "waiting", "queued", "updating", "updated", "failed", "unknown"];
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/;
const version = (value: unknown) => (typeof value === "string" && value.length <= 48 && VERSION.test(value) ? value : null);

export function parseAgentUpdates(value: unknown): AgentUpdates | null {
  const answer = value as Record<string, unknown> | null;
  if (typeof answer?.automatic !== "boolean" || typeof answer.seen !== "boolean" || !Array.isArray(answer.agents)) return null;
  return {
    automatic: answer.automatic, seen: answer.seen, checking: answer.checking === true,
    checkedAt: typeof answer.checkedAt === "number" ? answer.checkedAt : null,
    agents: answer.agents.flatMap((item: Record<string, unknown> | null) => {
      const state = STATES.find((each) => each === item?.state);
      if (!item || typeof item.agent !== "string" || !state || typeof item.command !== "string") return [];
      return [{
        agent: item.agent, installed: version(item.installed), newest: version(item.newest), state, why: typeof item.why === "string" ? item.why : null,
        canUpdate: item.canUpdate === true, selfOff: item.selfOff === true, command: item.command,
      }];
    }),
  };
}

export interface AgentUpdateWords {
  /** Where it stands, a few words beside its version; empty when `line` says it all. */
  state: string;
  /** What a person has to know or do about it, on a line of its own; most have nothing. */
  line: string | null;
  tone: "quiet" | "busy" | "danger";
  /** Whether Update shows. */
  button: boolean;
  /** Shown to copy, when Vix Code can't run it or its run failed. */
  command: string | null;
}

/** Why Vix Code leaves a copy alone. Each reads before the command to copy. */
const CANT: Record<string, string> = {
  unknownInstall: "Vix Code can’t tell how it was installed. Update it the same way, for example with",
  unsafePlace: "This copy is in a project or a folder that anyone can change, so Vix Code doesn’t update it.",
  managerNotRun: "Update it with the tool that installed it:",
  notWritable: "Its folder belongs to an administrator, so Vix Code leaves it alone. Update it yourself with",
  toolMissing: "The tool that installed it wasn’t found. Update it yourself with",
  updatesOff: "Its own settings turn all updates off.",
};
const FAILED: Record<string, string> = {
  timedOut: "It took too long and was stopped.",
  unchanged: "Its installer has nothing newer yet.",
  unreadable: "It stopped partway, and the agent doesn’t answer. Finish it with",
};

export function agentUpdateWords(update: AgentUpdate): AgentUpdateWords {
  const { state, why, newest, canUpdate, command } = update;
  const quiet = (state: string, line: string | null = null): AgentUpdateWords => ({ state, line, tone: "quiet", button: false, command: null });
  const out = newest ? `${newest} is out` : "";
  if (state === "queued") return { ...quiet("Waiting for another update to finish"), tone: "busy" };
  if (state === "updating") return { ...quiet(newest ? `Updating to ${newest}…` : "Updating…"), tone: "busy" };
  if (state === "updated") return quiet(`Updated to ${update.installed}`);
  if (state === "upToDate") return quiet("Up to date");
  if (state === "failed") {
    const nothing = why === "unchanged";
    return { state: nothing ? out : "Update failed", line: FAILED[why ?? ""] ?? "You can still use the version you have.", tone: nothing ? "quiet" : "danger", button: canUpdate && why !== "unreadable", command };
  }
  if (!canUpdate && (state === "available" || why === "unsafePlace")) {
    return { ...quiet(out, CANT[why ?? ""] ?? CANT.unknownInstall!), command: why === "unsafePlace" || why === "updatesOff" ? null : command };
  }
  if (state === "unknown") return quiet("Couldn’t check for a newer version");
  if (state === "waiting") return { ...quiet(`${newest} waits until nothing is using it`), button: true };
  return { ...quiet(out, update.selfOff ? "Its own settings turn automatic updates off, so it waits for you." : null), button: true };
}

/** The agents the one-time card names, or none when it shouldn't show: it was seen, the switch is off, or there's
 *  nothing here Vix Code would update. */
export function cardAgents(updates: AgentUpdates | null): string[] {
  if (!updates || updates.seen || !updates.automatic) return [];
  return updates.agents.filter((each) => each.canUpdate && !each.selfOff).map((each) => each.agent);
}

/** "Claude Code, Codex and Gemini CLI"; past three, "Claude Code, Codex and 3 more". */
export function namesList(names: readonly string[]): string {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : [...names];
  return shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}
