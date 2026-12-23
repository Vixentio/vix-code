// What agents did for a team, from the server's append-only record (`agentAuditRead`; the Vixentio repository's
// docs/platform/team-access.md § 6): who for, which agent, the action, what was decided and where it ran. The record
// never has code, output, a path or a command beyond its first word. The server decides whose rows a member reads: the
// owner everyone's, a group's manager their people's, anyone else their own. The words are the web app's (`audit.ts`).

import { agentName } from "./agents.ts";
import type { WorkItem } from "./work.ts";

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const word = (value: unknown, shape: RegExp): string | null => (typeof value === "string" && shape.test(value) ? value : null);
const name = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim().slice(0, 100) : null);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The agents the record names, as the filter offers them. */
export const AUDIT_AGENTS: readonly { value: string; label: string }[] = [
  ...["claude-code", "codex", "gemini", "opencode", "hermes"].map((value) => ({ value, label: agentName(value) })), { value: "other", label: "Other agents" }];
export const AUDIT_PAGE = 50;

export interface AuditRow {
  /** Its place in the record; older rows are asked for before it. */
  seq: number;
  at: number;
  /** Whom it was done for, or who did it. */
  actor: string | null;
  /** The agent; null for a person's own step. */
  agent: string | null;
  /** One of the team's named agents. */
  teamAgent: string | null;
  work: string | null;
  action: string;
  command: string | null;
  decision: string;
  subject: string | null;
  sessionOwner: string | null;
  source: string | null;
}

export interface Audit { rows: AuditRow[]; next: number | null }

function row(value: unknown): AuditRow | null {
  if (!isRow(value)) return null;
  const at = typeof value.at === "string" ? Date.parse(value.at) : NaN;
  const action = word(value.action, /^[a-z][a-z0-9_]{0,39}$/), decision = word(value.decision, /^[a-z_]{1,20}$/);
  if (typeof value.seq !== "number" || !Number.isSafeInteger(value.seq) || value.seq < 1 || Number.isNaN(at) || !action || !decision) return null;
  return { seq: value.seq, at, action, decision, actor: name(value.actorName), agent: word(value.agent, /^[a-z0-9-]{1,32}$/), teamAgent: name(value.teamAgentName),
    work: word(value.work, ID)?.toLowerCase() ?? null, command: word(value.command, /^[A-Za-z0-9._+-]{1,40}$/), subject: name(value.subjectName),
    sessionOwner: name(value.sessionOwnerName), source: word(value.source, /^[a-z]{1,16}$/) };
}

/** A page of the record, newest first; null for an answer that isn't one. */
export function parseAudit(answer: unknown): Audit | null {
  if (!isRow(answer) || !Array.isArray(answer.rows)) return null;
  const rows = answer.rows.map(row).filter((each): each is AuditRow => each !== null).sort((a, b) => b.seq - a.seq);
  const next = typeof answer.next === "number" && Number.isSafeInteger(answer.next) && answer.next > 0 ? answer.next : null;
  return { rows, next };
}

/** Older rows after the ones read, each once. */
export function withOlder(read: Audit, older: Audit): Audit {
  const known = new Set(read.rows.map((each) => each.seq));
  return { rows: [...read.rows, ...older.rows.filter((each) => !known.has(each.seq))], next: older.next };
}

/** The rows of one project: the record names a request, not its project, so only requests this person can see count. */
export function ofProject(rows: readonly AuditRow[], project: string | null, works: readonly Pick<WorkItem, "id" | "project">[]): AuditRow[] {
  if (!project) return [...rows];
  const inside = new Set(works.filter((work) => work.project === project.toLowerCase()).map((work) => work.id.toLowerCase()));
  return rows.filter((each) => each.work !== null && inside.has(each.work));
}

const ACTIONS: Record<string, string> = {
  token_issued: "started on a task", token_renewed: "kept working on a task", token_revoked: "stopped", token_check: "checked what it may do",
  audience_changed: "changed who sees a request", group_member_added: "added someone to a group", group_member_removed: "took someone out of a group",
  group_manager_added: "named a group’s manager", group_manager_removed: "removed a group’s manager", group_deleted: "deleted a group",
  member_limit_set: "set someone’s limits", access_requested: "asked for access", access_approved: "approved access", access_declined: "declined access",
  access_revoked: "took access back", work_grant_set: "gave someone access to a request", work_grant_revoked: "took back access to a request",
  progress: "reported progress", steer: "took guidance", publish: "published its result", session_share: "shared a session", access_request: "asked for access",
  bash: "ran a command", command: "ran a command", edit: "edited a file", write: "wrote a file", mcp: "used a connected tool",
  team_agent_created: "added a team agent", team_agent_changed: "changed a team agent", team_agent_removed: "removed a team agent",
  team_agent_key_rotated: "made a new key for a team agent", team_agent_key_revoked: "turned off a team agent’s key",
  team_agent_access_requested: "asked for more access for a team agent", team_agent_access_approved: "approved more access for a team agent",
  team_agent_access_declined: "declined more access for a team agent", team_agent_access_narrowed: "narrowed a team agent’s access",
  agent_self: "checked who it is", agent_requests_read: "read a project’s requests", agent_request_created: "wrote a draft request", agent_memory_read: "read a project’s memory",
  outbound_set: "set what a routine drafts", outbound_draft_reported: "drafted a post for approval", outbound_edited: "edited a draft", outbound_approved: "approved a draft",
  outbound_declined: "declined a draft", outbound_published: "published an approved draft", outbound_publish_failed: "couldn’t publish an approved draft",
  connection_read: "read through a connector", connection_write: "wrote through a connector", connection_write_held: "asked to write through a connector",
  connection_action_approved: "approved a write through a connector", connection_action_declined: "declined a write through a connector",
  skill_imported: "imported a skill", skill_attached: "gave an agent a skill", skill_detached: "took a skill from an agent", skill_removed: "removed a skill",
  team_secret_set: "set a team secret", team_secret_removed: "deleted a team secret", team_secret_computers_on: "let editors’ computers have a team secret",
  team_secret_computers_off: "kept a team secret from computers", team_secret_released: "was allowed a team secret on a computer", team_secrets_to_run: "gave a cloud run its secrets",
  change_taken: "took a result’s change to their computer",
};

/** Who did it: a team's named agent, the agent, or the person themselves. */
export function doer(each: AuditRow): string {
  if (each.teamAgent) return each.teamAgent;
  if (each.agent) return each.agent === "other" ? "An agent" : agentName(each.agent);
  return each.actor ?? "Someone";
}

/** A tool's step that didn't simply go ahead, as what it wanted to do. */
const WANTED: Record<string, string> = { bash: "run a command", command: "run a command", edit: "edit a file", write: "write a file", mcp: "use a connected tool" };

/** What was done, to read after the doer: "ran git", or "tried to run git" when it was refused. An action this app doesn't know reads as its own words. */
export function didWhat(each: AuditRow): string {
  if (each.decision !== "allowed" && Object.hasOwn(WANTED, each.action)) {
    const wanted = each.command && (each.action === "bash" || each.action === "command") ? `run ${each.command}` : WANTED[each.action];
    return `${each.decision === "denied" ? "tried" : "asked"} to ${wanted}`;
  }
  if (each.command && (each.action === "bash" || each.action === "command")) return `ran ${each.command}`;
  const words = Object.hasOwn(ACTIONS, each.action) ? ACTIONS[each.action]! : each.action.replace(/_/g, " ");
  return each.command ? `${words} (${each.command})` : words;
}

export function decided(decision: string): { word: string; tone: "review" | "needs-you" | "failed" | "waiting" } {
  switch (decision) {
    case "allowed": return { word: "Allowed", tone: "review" };
    case "asked": return { word: "Asked", tone: "needs-you" };
    case "denied": return { word: "Refused", tone: "failed" };
    default: return { word: decision.replace(/_/g, " ").replace(/^./, (first) => first.toUpperCase()), tone: "waiting" };
  }
}

const PLACES: Record<string, string> = { mac: "on a computer", cloud: "in the cloud", mcp: "from a connected assistant" };

/** The rest of a row in one line: for whom, about whom and where. */
export function auditDetail(each: AuditRow): string {
  const agent = !!(each.agent || each.teamAgent);
  return [agent && each.actor && `for ${each.actor}`, each.subject && `about ${each.subject}`, each.source && PLACES[each.source],
    each.sessionOwner && each.sessionOwner !== each.actor && `hosted by ${each.sessionOwner}`].filter(Boolean).join(" · ");
}
