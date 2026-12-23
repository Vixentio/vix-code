// Assigning a team request's work: who does the next step and who owns the outcome (`workSetResponsibility`), and the
// "Assigned to you" notifications the server writes when someone is newly made responsible (`work_assigned`, needs-you
// family, in-app only). The server decides every rule again (roles, the team, the revision); this only builds the one
// change the person picked and reads the answers.
import type { Member } from "./team.ts";
import type { WorkItem } from "./work.ts";

type Row = Record<string, unknown>;
const uuid = (value: unknown) =>
  typeof value === "string" && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value) ? value.toLowerCase() : null;
const line = (value: unknown, limit: number) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, limit) : "";

/** Who does what on a request, as its latest snapshot says. */
export interface Responsibility {
  revision: number;
  outcomeOwner: string | null;
  nextActionOwner: string | null;
  /** The next step's own words (a person's, up to 200 characters); kept as they are when only a person changes. */
  nextAction: string;
}

/** The two roles a person can be given. */
export type AssignRole = "next" | "outcome";

/** `workSnapshot`'s answer (`{work}`), for the request named. Throws `invalid_answer` for anything else. */
export function responsibilityOf(answer: unknown, work: string): Responsibility {
  const value = ((answer as Row | null)?.work ?? null) as Row | null;
  const revision = value?.revision;
  if (!value || uuid(value.id) !== work || typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
    throw { reason: "invalid_answer" };
  }
  return {
    revision,
    outcomeOwner: uuid(value.outcomeOwner),
    nextActionOwner: uuid(value.nextActionOwner),
    nextAction: line(value.nextAction, 200),
  };
}

/**
 * The `workSetResponsibility` body for one change: the role picked set to `person` (null clears it), the other role and
 * the next step's words sent back as they are (the server treats a missing one as cleared). Null when nothing changes.
 */
export function responsibilityBody(work: string, current: Responsibility, role: AssignRole, person: string | null, operation: string): Row | null {
  const next = role === "next" ? person : current.nextActionOwner;
  const outcome = role === "outcome" ? person : current.outcomeOwner;
  if (next === current.nextActionOwner && outcome === current.outcomeOwner) return null;
  return {
    work, operation, expected: current.revision, schema: 1,
    ...(outcome ? { outcomeOwner: outcome } : {}),
    ...(current.nextAction ? { nextAction: current.nextAction } : {}),
    ...(next ? { nextActionOwner: next } : {}),
  };
}

/** Who can take a role, as the server checks it: the next step goes to a commenter or above, the outcome to an editor
 *  or above. The person themselves first ("Me"), then the team by name. */
export function assignChoices(members: readonly Member[], role: AssignRole, me: string | null): { user: string; name: string; you: boolean }[] {
  const allowed = role === "outcome" ? ["owner", "editor"] : ["owner", "editor", "commenter"];
  const people = members.filter((member) => member.role ? allowed.includes(member.role) : role === "outcome" ? member.eligible : true);
  const unique = [...new Map(people.map((member) => [member.user, member])).values()];
  return unique
    .map((member) => ({ user: member.user, name: member.name, you: member.user === me }))
    .sort((a, b) => Number(b.you) - Number(a.you) || a.name.localeCompare(b.name));
}

/** The person a role shows: "You", the teammate's name, or null for nobody. */
export function ownerLabel(id: string | null | undefined, name: string | null | undefined, me: string | null, members: readonly Member[]): string | null {
  if (!id) return name?.trim() || null;
  if (id === me) return "You";
  return members.find((member) => member.user === id)?.name || name?.trim() || "A teammate";
}

/** One unread "assigned to you" notification. */
export interface AssignedNote {
  id: string;
  share: string;
  work: string;
  /** Who assigned it, by name; empty when the server didn't say. */
  actor: string;
  /** The request's title, as the server wrote it into the notification. */
  title: string;
  createdAt: string;
}

/** Rust's `assigned_read` answer (already narrowed there), checked again: newest first, at most 20. */
export function assignedNotes(answer: unknown): AssignedNote[] {
  const list = (answer as Row | null)?.notifications;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  return list.slice(0, 20).flatMap((raw): AssignedNote[] => {
    const row = (raw ?? {}) as Row;
    const id = uuid(row.id), share = uuid(row.share), work = uuid(row.work);
    const createdAt = typeof row.createdAt === "string" && Number.isFinite(Date.parse(row.createdAt)) ? row.createdAt : "";
    if (!id || !share || !work || seen.has(id)) return [];
    seen.add(id);
    return [{ id, share, work, actor: line(row.actorName, 100), title: line(row.detail, 200), createdAt }];
  });
}

/** What isn't waiting on anyone any more: a request in one of these states leaves "Assigned to you". */
const SETTLED = new Set(["accepted", "delivered", "closed", "cancelled"]);

/**
 * "Assigned to you": the team's requests whose next step or outcome is the person's, that haven't settled, newest
 * first. From the work list (durable), so it stays until someone changes it; an unread notification marks it new.
 */
export function assignedToMe(items: readonly WorkItem[], me: string | null): WorkItem[] {
  if (!me) return [];
  const time = (item: WorkItem) => Date.parse(item.updatedAt || "0") || 0;
  return items
    .filter((item) => !SETTLED.has(item.state) && (item.nextActionOwnerId === me || item.outcomeOwnerId === me))
    .sort((a, b) => time(b) - time(a));
}

/** What the person is responsible for on a request: the next step, the outcome or both. */
export function assignedAs(item: WorkItem, me: string | null): string {
  const next = !!me && item.nextActionOwnerId === me, outcome = !!me && item.outcomeOwnerId === me;
  return next && outcome ? "Next step and outcome" : next ? "Next step" : outcome ? "Outcome" : "";
}
