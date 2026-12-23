// Team memory: what a team project's agents and people have taught each other, as the server's memory brain keeps it
// (`private.memory_items`; the `sharing` function's `memoryRead`, `memoryDecide` and `memoryPropose`; the Vixentio
// repository's docs/TEAM_MEMORY_AND_REVIEW_ARCHITECTURE.md § 12 and supabase/functions/_shared/sharing/memoryBrain.ts).
// Agents' items come from runs (a work log, and facts and rules a run's memory pass found); people's items are a team
// member's own facts and rules. The owner's words are saved at once; an editor's wait for an approver, who is never
// their author; the author may withdraw them. The server decides who may each time (`mayDecide`, `mayWithdraw`); this
// file reads answers defensively, groups them for the Memory page and says refusals in plain words.

import { registryEntry } from "./agentRegistry.ts";

type Row = Record<string, unknown>;

const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (value: unknown): string | null => (typeof value === "string" && ID.test(value) ? value.toLowerCase() : null);
const words = (value: unknown, most = 500): string | null =>
  typeof value === "string" && value.trim() && [...value].length <= most * 2 ? value.trim() : null;
const instant = (value: unknown): number | null => (typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null);

/** The server's capability word for people writing to team memory. */
export const MEMORY_WRITE = "teamMemoryWriteV1";

export type MemoryKind = "work_log" | "fact" | "rule";
export type MemoryTopic = "command" | "location" | "convention" | "pitfall";
export type MemoryState = "saved" | "asked" | "dismissed" | "undone" | "expired" | "superseded";
export type MemoryDecision = "save" | "dismiss" | "undo" | "redo" | "withdraw";

export const MEMORY_TOPICS: readonly MemoryTopic[] = ["command", "location", "convention", "pitfall"];
export const MEMORY_LIMITS = { text: 500, rationale: 500 } as const;

export interface MemoryAnchors { paths: string[]; components: string[]; routes: string[] }

export interface MemoryItem {
  id: string;
  kind: MemoryKind;
  topic: MemoryTopic | null;
  /** Null when this person may not read it in full (an agent's item about code they can't see). */
  text: string | null;
  rationale: string | null;
  anchors: MemoryAnchors | null;
  state: MemoryState;
  /** Why it was asked rather than saved (an agent's item), or `proposed`/`supersedes` for a person's. */
  reason: string | null;
  /** A team member wrote it, or the run's agent did. */
  author: "person" | "agent";
  /** The person who proposed it (people's items). */
  proposedBy: string | null;
  /** The agent that reported it (agents' items): its registry id when known, else the server's word. */
  agent: string | null;
  model: string | null;
  decidedBy: string | null;
  decidedAt: number | null;
  createdAt: number | null;
  expiresAt: number | null;
  /** The item this one changes, when it was proposed or saved as a change of a live one. */
  supersedes: string | null;
  /** Its author took it back. */
  withdrawn: boolean;
  seen: number;
  mayDecide: boolean;
  mayWithdraw: boolean;
}

export interface TeamMemory {
  items: MemoryItem[];
  /** Saved and waiting, over the whole project (the list may hold fewer). */
  counts: { saved: number; asked: number };
  /** Whether this person reads agents' items in full. */
  full: boolean;
  /** The server's capability words, from the answer's protocol. */
  capabilities: string[];
}

const KINDS: readonly MemoryKind[] = ["work_log", "fact", "rule"];
const STATES: readonly MemoryState[] = ["saved", "asked", "dismissed", "undone", "expired", "superseded"];

function anchors(value: unknown): MemoryAnchors | null {
  if (!isRow(value)) return null;
  const list = (key: string) => (Array.isArray(value[key])
    ? (value[key] as unknown[]).filter((v): v is string => typeof v === "string" && v.length > 0 && v.length <= 300).slice(0, 20) : []);
  const found = { paths: list("paths"), components: list("components"), routes: list("routes") };
  return found.paths.length + found.components.length + found.routes.length ? found : null;
}

function item(row: unknown): MemoryItem | null {
  if (!isRow(row)) return null;
  const key = id(row.id);
  const kind = KINDS.find((k) => k === row.kind) ?? null;
  const state = STATES.find((s) => s === row.state) ?? null;
  if (!key || !kind || !state) return null;
  const topic = kind === "fact" ? (MEMORY_TOPICS.find((t) => t === row.topic) ?? null) : null;
  const links = Array.isArray(row.links) ? row.links.filter(isRow) : [];
  const supersedes = links.map((link) => (link.relation === "supersedes" ? id(link.id) : null)).find((found) => found) ?? null;
  const agentWord = typeof row.agent === "string" && /^[a-z][a-z-]{0,30}$/.test(row.agent) ? row.agent : null;
  return {
    id: key, kind, topic, state,
    text: words(row.text), rationale: words(row.rationale), anchors: anchors(row.anchors),
    reason: typeof row.reason === "string" && /^[a-z_]{1,20}$/.test(row.reason) ? row.reason : null,
    author: row.author === "person" ? "person" : "agent",
    proposedBy: id(row.proposedBy),
    agent: agentWord ? (registryEntry(agentWord)?.id ?? agentWord) : null,
    model: typeof row.model === "string" && /^[A-Za-z0-9._:-]{1,80}$/.test(row.model) ? row.model : null,
    decidedBy: id(row.decidedBy), decidedAt: instant(row.decidedAt), createdAt: instant(row.createdAt), expiresAt: instant(row.expiresAt),
    supersedes, withdrawn: row.withdrawn === true,
    seen: typeof row.seen === "number" && Number.isSafeInteger(row.seen) && row.seen >= 0 ? row.seen : 0,
    mayDecide: row.mayDecide === true, mayWithdraw: row.mayWithdraw === true,
  };
}

/** The capability words an answer's `protocol` carries. */
export function capabilitiesOf(answer: unknown): string[] {
  const protocol = isRow(answer) && isRow(answer.protocol) ? answer.protocol : null;
  const list = protocol && Array.isArray(protocol.capabilities) ? protocol.capabilities : [];
  return list.filter((word): word is string => typeof word === "string" && /^[A-Za-z0-9]{1,40}$/.test(word)).slice(0, 60);
}

/** `memoryRead`: the project's items (newest first, each once), counts, whether they read in full, and the capability words. */
export function parseTeamMemory(answer: unknown): TeamMemory {
  const memory = isRow(answer) && isRow(answer.memory) ? answer.memory : {};
  const seen = new Set<string>();
  const items = (Array.isArray(memory.items) ? memory.items : []).slice(0, 500).flatMap((row) => {
    const found = item(row);
    if (!found || seen.has(found.id)) return [];
    seen.add(found.id);
    return [found];
  });
  const counts = isRow(memory.counts) ? memory.counts : {};
  const count = (value: unknown) => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0);
  return { items, counts: { saved: count(counts.saved), asked: count(counts.asked) }, full: memory.full === true, capabilities: capabilitiesOf(answer) };
}

/** One item as a decision or a proposal answers it (`{item}`), or null. */
export function parseMemoryItem(answer: unknown): MemoryItem | null {
  return isRow(answer) ? item(answer.item) : null;
}

/** The answer's item put in the list: replacing the one with its id, or first when it's new. A saved change retires the
 *  item it changes (the server's `memory_supersede_on_save`); an undone change brings it back, which a read shows. */
export function withItem(items: readonly MemoryItem[], changed: MemoryItem): MemoryItem[] {
  const next = items.some((each) => each.id === changed.id) ? items.map((each) => (each.id === changed.id ? changed : each)) : [changed, ...items];
  if (changed.state !== "saved" || !changed.supersedes) return next;
  return next.map((each) => (each.id === changed.supersedes && each.state === "saved" ? { ...each, state: "superseded" as const } : each));
}

export interface MemoryGroups {
  /** Waiting for a decision: asked, newest first. */
  waiting: MemoryItem[];
  /** The team's memory: saved facts and rules, rules first, then facts by topic, newest first within. */
  saved: MemoryItem[];
  /** What runs did: saved work logs, newest first. */
  logs: MemoryItem[];
  /** Retired, refused, withdrawn, changed or expired: for redo and the record. */
  earlier: MemoryItem[];
}

const TOPIC_ORDER: readonly (MemoryTopic | null)[] = ["convention", "command", "location", "pitfall", null];

export function memoryGroups(items: readonly MemoryItem[]): MemoryGroups {
  const newest = (a: MemoryItem, b: MemoryItem) => (b.createdAt ?? 0) - (a.createdAt ?? 0);
  const rank = (entry: MemoryItem) => (entry.kind === "rule" ? -1 : TOPIC_ORDER.indexOf(entry.topic));
  return {
    waiting: items.filter((entry) => entry.state === "asked").sort(newest),
    saved: items.filter((entry) => entry.state === "saved" && entry.kind !== "work_log").sort((a, b) => rank(a) - rank(b) || newest(a, b)),
    logs: items.filter((entry) => entry.state === "saved" && entry.kind === "work_log").sort(newest),
    earlier: items.filter((entry) => entry.state !== "saved" && entry.state !== "asked").sort(newest),
  };
}

/** What the item is, in a word: "Rule", "Command", "Location", "Convention", "Pitfall", "Fact", "Work log". */
export function kindWord(entry: Pick<MemoryItem, "kind" | "topic">): string {
  if (entry.kind === "rule") return "Rule";
  if (entry.kind === "work_log") return "Work log";
  return entry.topic ? entry.topic[0]!.toUpperCase() + entry.topic.slice(1) : "Fact";
}

/** Who wrote it, in words: "You", the person's name from the team's members, else "A teammate"; an agent's product name. */
export function authorWord(entry: MemoryItem, names: Readonly<Record<string, string>>, me: string | null): string {
  if (entry.author === "person") {
    if (entry.proposedBy && entry.proposedBy === me) return "You";
    return (entry.proposedBy && names[entry.proposedBy]) || "A teammate";
  }
  return (entry.agent && registryEntry(entry.agent)?.name) || "An agent";
}

/** Who decided it, in words, or null. */
export function deciderWord(entry: MemoryItem, names: Readonly<Record<string, string>>, me: string | null): string | null {
  if (!entry.decidedBy) return null;
  return entry.decidedBy === me ? "you" : names[entry.decidedBy] ?? "a teammate";
}

/** Why an item waits, in a few words; null when there's nothing worth saying. */
export function reasonWord(entry: MemoryItem): string | null {
  switch (entry.reason) {
    case "rule": return "Rules wait for a person";
    case "long": return "Long";
    case "broad": return "Applies broadly";
    case "contradicts": return "Disagrees with a saved item";
    case "supersedes": return "Changes a saved item";
    case "command": return "Reads like a command";
    default: return null;
  }
}

/** Where an earlier item went, in a word. */
export function earlierWord(entry: MemoryItem): string {
  if (entry.withdrawn) return "Withdrawn";
  switch (entry.state) {
    case "dismissed": return "Refused";
    case "undone": return "Retired";
    case "superseded": return "Changed";
    case "expired": return "Expired";
    default: return entry.state === "saved" ? "Saved" : "Waiting";
  }
}

/** The person's own fact or rule, before it's sent. */
export interface MemoryDraft {
  kind: "fact" | "rule";
  topic: MemoryTopic | null;
  text: string;
  rationale: string;
  /** The live item this changes (Edit). */
  supersedes: string | null;
}

export const EMPTY_DRAFT: MemoryDraft = { kind: "fact", topic: null, text: "", rationale: "", supersedes: null };

// eslint-disable-next-line no-control-regex
const oneLine = (value: string) => value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ").replace(/\s+/g, " ").trim();

/** What's wrong with a draft, in plain words; null when it may be sent. */
export function draftProblem(draft: MemoryDraft): string | null {
  const text = oneLine(draft.text), rationale = oneLine(draft.rationale);
  if (!text) return draft.kind === "rule" ? "Write the rule." : "Write the fact.";
  if ([...text].length > MEMORY_LIMITS.text) return "Keep it to 500 characters.";
  if ([...rationale].length > MEMORY_LIMITS.rationale) return "Keep the reason to 500 characters.";
  return null;
}

/** The `memoryPropose` body for a draft (Rust checks its form again). */
export function proposeBody(draft: MemoryDraft, item: string, share: string, project: string): Record<string, unknown> {
  const rationale = oneLine(draft.rationale);
  return {
    item, share, project, kind: draft.kind, text: oneLine(draft.text),
    ...(draft.kind === "fact" && draft.topic ? { topic: draft.topic } : {}),
    ...(rationale ? { rationale } : {}),
    ...(draft.supersedes ? { supersedes: draft.supersedes } : {}),
  };
}

/** A draft that changes a saved item: its words and kind, superseding it. */
export function editDraft(entry: MemoryItem): MemoryDraft {
  return { kind: entry.kind === "rule" ? "rule" : "fact", topic: entry.kind === "fact" ? entry.topic : null, text: entry.text ?? "",
    rationale: entry.rationale ?? "", supersedes: entry.id };
}

/** What happens to the person's words when they propose, in a line: an owner's are saved, an editor's wait. */
export function proposeOutcome(role: string | null): string {
  return role === "owner" ? "Saved for the team at once." : "Waits for an approver to save it for the team.";
}

/** May this person write to the project's memory: the server says it can, team memory is on for them (`feature`: the
 *  rollout's answer, null when it can't say), and they're its owner or an editor. */
export function mayWrite(memory: Pick<TeamMemory, "capabilities"> | null, role: string | null, feature: boolean | null = null): boolean {
  return feature !== false && !!memory?.capabilities.includes(MEMORY_WRITE) && (role === "owner" || role === "editor");
}

/** Whether team memory is on for the signed-in person (Rust's `memory_feature_read`, the server's staged rollout): on,
 *  off, or null when the server can't say. */
export function parseMemoryFeature(answer: unknown): boolean | null {
  return isRow(answer) && typeof answer.on === "boolean" ? answer.on : null;
}

/**
 * What the person doesn't read in full, by its real reason, or null when nothing is held back. The server reads items in
 * full only with code access (`private.memory_code_access`: the project shares code with the team, and the person is its
 * owner or an editor); the owner reads every item in full anyway, people's own words are everyone's, and each person reads
 * what their own runs learned. Without it, facts and rules from teammates' runs are left out of the list and run logs come
 * without their files and reasons.
 */
export function hiddenNote(memory: Pick<TeamMemory, "full"> | null, role: string | null): string | null {
  if (!memory || memory.full || role === "owner") return null;
  const because = role === "editor" ? "because this project doesn’t share code with the team" : "because your role doesn’t include the project’s code";
  return `Facts and rules from teammates’ runs are left out, and run logs show without their files, ${because}.`;
}

/** A refusal in words, for the codes team memory answers; never the server's message. */
export function memoryWords(error: unknown): string {
  const reason = error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : error;
  switch (reason) {
    case "invalid_memory": return "Vixentio didn’t take that. Check the words, then try again.";
    case "memory_secret": return "This looks like it holds a secret. Take it out, then try again.";
    case "too_many_proposals": return "The team has 200 items waiting already. Decide some first.";
    case "feature_off": return "Team memory isn’t on for your account yet.";
    case "memory_not_found": return "This item is gone. Refresh to see the team’s memory.";
    case "memory_not_allowed": return "Only an approver decides this, and never on their own item.";
    case "memory_state": return "Someone decided this meanwhile. Refresh to see where it is now.";
    case "memory_duplicate": return "The team’s memory already says this.";
    case "team_role_not_allowed": return "Only the team’s editors and owner add to its memory.";
    case "rate_limited": case "rateLimited": return "Too many changes for now. Wait a few minutes, then try again.";
    case "team_agents_paused": case "feature_paused": return "The team is paused for now. Try again once it’s back on.";
    case "not_in_team": case "not_a_member": return "You’re no longer in this team. Refresh to see your teams.";
    case "update_required": case "updateRequired": return "Vixentio needs a newer Vix Code. Update it to continue.";
    case "unknown_action": case "invalid_action": case "notAllowed": return "Team memory needs a newer Vixentio server.";
    case "sessionEnded": case "signedOut": return "You were signed out. Sign in again.";
    default: return "Vixentio couldn’t answer right now. Try again in a moment.";
  }
}

/** Whether a refusal says the server has no team memory at all (an older Vixentio): the page and its row are left out. */
export function memoryNotOnServer(error: unknown): boolean {
  const reason = error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : error;
  return reason === "unknown_action" || reason === "invalid_action" || reason === "notAllowed";
}

/**
 * The saved facts and rules as the planner's context (`buildPlanContext`'s memory): rules first, words only, with the
 * components and routes they apply to (never paths), at most `most`. Items whose words this person can't read are left
 * out.
 */
export function planMemoryLines(items: readonly MemoryItem[], most = 60): { category: string; text: string; components: string[]; routes: string[] }[] {
  return memoryGroups(items).saved.flatMap((entry) => entry.text
    ? [{ category: kindWord(entry).toLowerCase(), text: entry.text, components: entry.anchors?.components ?? [], routes: entry.anchors?.routes ?? [] }]
    : []).slice(0, most);
}
