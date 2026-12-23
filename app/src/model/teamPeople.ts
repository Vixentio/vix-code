// A team's people, as Settings › Teams shows them: the teams the person is in (Team Chat's `teams`, with their role),
// each team's members (`teamMembers`: names and roles), and for its owner the members' addresses and open invitations
// (`access`) and its seats (`teamSeats`); the invitations addressed to the person (`invitations`). Only a team's owner
// invites, withdraws an invitation, changes a role or removes someone; the server asks for the caller's role again on
// every request (`require_share_owner`), so what this page offers is never the check. Answers are read defensively:
// anything malformed is dropped, an unknown role reads as the lowest. The same actions and words as the web's
// (website `src/editor/settings/teams.ts`).

export type Role = "owner" | "editor" | "commenter" | "viewer";
export type InviteRole = Exclude<Role, "owner">;

/** The roles an owner gives, most to least. */
export const INVITE_ROLES: readonly InviteRole[] = ["editor", "commenter", "viewer"];
/** A new invitation's role: a commenter takes no seat. */
export const DEFAULT_INVITE_ROLE: InviteRole = "commenter";
export const ROLE_TITLES: Readonly<Record<Role, string>> = { owner: "Owner", editor: "Editor", commenter: "Commenter", viewer: "Viewer" };
/** What each role does and whether it uses a seat, beside the role picker. */
export const ROLE_NOTES: Readonly<Record<InviteRole, string>> = {
  editor: "Uses a paid seat. Gives agents tasks and starts runs.",
  commenter: "Free. Guides agents and comments on reviews.",
  viewer: "Free. Follows the team’s work and reviews.",
};
/** The one line about seats every invite form says. */
export const SEATS_RULE = "Editors use a paid seat; commenters and viewers are free.";
const ROLE_WORDS: Readonly<Record<InviteRole, string>> = { editor: "an editor", commenter: "a commenter", viewer: "a viewer" };
const RANK: Readonly<Record<Role, number>> = { owner: 0, editor: 1, commenter: 2, viewer: 3 };

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const id = (value: unknown): string | null => (typeof value === "string" && ID.test(value) ? value.toLowerCase() : null);
/** One line of at most `limit` characters, control characters flattened to a space. */
const text = (value: unknown, limit: number): string =>
  typeof value === "string" ? [...value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim()].slice(0, limit).join("") : "";
const rows = (value: unknown, limit: number): unknown[] => (Array.isArray(value) ? value.slice(0, limit) : []);
const role = (value: unknown): Role => (value === "owner" || value === "editor" || value === "commenter" || value === "viewer" ? value : "viewer");
const inviteRole = (value: unknown): InviteRole | null => (value === "editor" || value === "commenter" || value === "viewer" ? value : null);
const whole = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100_000 ? value : null;
const date = (value: unknown): string | null => (typeof value === "string" && !Number.isNaN(Date.parse(value)) ? value : null);

// MARK: - Answers

export interface Team { share: string; title: string; role: Role }

/** `chat` › `teams`: the teams the person is in, each once, with their role; the ones they own first. */
export function parseTeams(answer: unknown): Team[] {
  const seen = new Set<string>();
  const teams = rows(isRow(answer) ? answer.teams : null, 200).flatMap((row): Team[] => {
    if (!isRow(row)) return [];
    const share = id(row.share);
    if (!share || seen.has(share)) return [];
    seen.add(share);
    return [{ share, title: text(row.title, 200) || "Untitled team", role: role(row.role) }];
  });
  return teams.sort((a, b) => Number(b.role === "owner") - Number(a.role === "owner"));
}

export interface Member {
  user: string;
  name: string;
  /** Only in the owner's list (`access`). */
  email: string | null;
  role: Role;
}

/** Owner first, then editors, commenters and viewers, each by name. */
export function sortMembers<T extends { role: Role; name: string; email?: string | null }>(members: readonly T[]): T[] {
  const key = (member: T) => (member.name || member.email || "").toLocaleLowerCase();
  return [...members].sort((a, b) => RANK[a.role] - RANK[b.role] || key(a).localeCompare(key(b)));
}

/** `teamMembers`: names and roles, the owner included (no addresses). */
export function parseMembers(answer: unknown): Member[] {
  const seen = new Set<string>();
  return sortMembers(rows(isRow(answer) ? answer.members : null, 500).flatMap((row): Member[] => {
    if (!isRow(row)) return [];
    const user = id(row.user);
    if (!user || seen.has(user)) return [];
    seen.add(user);
    return [{ user, name: text(row.name, 100), email: null, role: role(row.role) }];
  }));
}

export interface PendingInvite { id: string; email: string; role: InviteRole; expiresAt: string | null }
export interface Access { members: Member[]; invites: PendingInvite[] }

/** `access` (the owner's): members with their addresses, and the invitations nobody accepted yet. */
export function parseAccess(answer: unknown): Access {
  const access = isRow(answer) && isRow(answer.access) ? answer.access : {};
  const seen = new Set<string>();
  const members = sortMembers(rows(access.members, 500).flatMap((row): Member[] => {
    if (!isRow(row)) return [];
    const user = id(row.user);
    if (!user || seen.has(user)) return [];
    seen.add(user);
    return [{ user, name: text(row.name, 100), email: text(row.email, 320) || null, role: role(row.role) }];
  }));
  const invites = rows(access.invites, 500).flatMap((row): PendingInvite[] => {
    if (!isRow(row)) return [];
    const invite = id(row.id), email = text(row.email, 320), given = inviteRole(row.role);
    return invite && email && given ? [{ id: invite, email, role: given, expiresAt: date(row.expiresAt) }] : [];
  });
  return { members, invites };
}

export interface Seats {
  /** Seats in use: the owner, editors and editor invitations not yet answered. */
  used: number;
  limit: number;
  /** Editor invitations not yet answered (each holds a seat); null from a server that doesn't say. */
  pending: number | null;
}

/** `teamSeats`, or null when the answer doesn't say. */
export function parseSeats(answer: unknown): Seats | null {
  if (!isRow(answer)) return null;
  const used = whole(answer.used), limit = whole(answer.limit);
  if (used === null || limit === null || limit < 1) return null;
  return { used, limit, pending: whole(answer.pending) };
}

/** "2 of 3 seats used, 1 by an invitation". Only the server's numbers. */
export function seatsLine(seats: Seats): string {
  const invited = seats.pending ? `, ${seats.pending} by ${seats.pending === 1 ? "an invitation" : "invitations"}` : "";
  return `${seats.used} of ${seats.limit} ${seats.limit === 1 ? "seat" : "seats"} used${invited}`;
}

/** Whether every seat is taken, so the server would refuse an editor (it decides; this only says so beforehand). */
export function seatsFull(seats: Seats | null): boolean {
  return seats !== null && seats.used >= seats.limit;
}

export interface Invitation {
  invite: string;
  share: string;
  team: string;
  role: InviteRole;
  invitedByName: string | null;
  expiresAt: string | null;
}

/** `invitations`: the open team invitations addressed to the person's confirmed address. */
export function parseInvitations(answer: unknown): Invitation[] {
  const seen = new Set<string>();
  return rows(isRow(answer) ? answer.invitations : null, 20).flatMap((row): Invitation[] => {
    if (!isRow(row)) return [];
    const invite = id(row.invite), share = id(row.share), given = inviteRole(row.role);
    if (!invite || !share || !given || seen.has(invite)) return [];
    seen.add(invite);
    return [{ invite, share, team: text(row.team, 200) || "A team", role: given, invitedByName: text(row.invitedByName, 100) || null,
      expiresAt: date(row.expiresAt) }];
  });
}

/** "Olive Park invited you to Acme as an editor." */
export function invitationLine(invitation: Invitation): string {
  return `${invitation.invitedByName ?? "Its owner"} invited you to ${invitation.team} as ${ROLE_WORDS[invitation.role]}.`;
}

/** What the role gives there, under the invitation. */
export function invitationDetail(invitation: Invitation): string {
  if (invitation.role === "editor") return "You’ll give agents tasks and use one of the team’s paid seats.";
  return invitation.role === "commenter" ? "You’ll guide agents and comment on reviews. It’s free." : "You’ll follow the team’s work and reviews. It’s free.";
}

// MARK: - Checks before a round trip

/** The server's shape of an address: one @ with something before it, a dot inside the part after it, no spaces. */
export function isEmail(value: string): boolean {
  const address = value.trim();
  if (address.length === 0 || [...address].length > 320 || /[\s\u0000-\u001f\u007f]/.test(address)) return false;
  const parts = address.split("@");
  if (parts.length !== 2 || !parts[0]) return false;
  const domain = parts[1]!;
  return [...domain].some((c, at) => c === "." && at > 0 && at < domain.length - 1);
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Why this address can't be invited yet, or null. The server checks again. */
export function inviteProblem(email: string, members: readonly Member[], invites: readonly PendingInvite[]): string | null {
  const address = email.trim();
  if (!address) return "Enter an email address.";
  if (!isEmail(address)) return "That isn’t an email address.";
  if (members.some((member) => member.email && same(member.email, address))) return `${address} is already in the team.`;
  if (invites.some((invite) => same(invite.email, address))) return `${address} already has an invitation. Withdraw it first to send another.`;
  return null;
}

/** "Make Jun a commenter?" and what it changes, for a role change's confirmation. */
export function roleChangeWords(name: string, from: Role, to: InviteRole): { question: string; detail: string } {
  const question = `Make ${name} ${ROLE_WORDS[to]}?`;
  if (to === "editor") return { question, detail: "Editors use a paid seat. The server refuses it when every seat is taken." };
  if (from === "editor") return { question, detail: "Their paid seat is freed. They can no longer give agents tasks or start runs." };
  return { question, detail: to === "commenter" ? "They can guide agents and comment on reviews." : "They can follow the team’s work and reviews only." };
}

/** What an invitation sent here says, from the server's answer (`emailed`). */
export function sentLine(email: string, emailed: boolean): string {
  return emailed
    ? `Invitation emailed to ${email}.`
    : `Invitation saved for ${email}. No email went out: they see it in Vix Code or on the web once signed in with that address.`;
}

// MARK: - Refusals in words

/** A refusal in words, for the codes these actions answer; null for one they don't. Never the server's message. */
export function teamPeopleWords(error: unknown): string | null {
  const reason = error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : error;
  switch (reason) {
    case "team_seats_full": return "All of this team’s seats are taken. Editors use a paid seat; invite them as a commenter or viewer, or add seats on the web.";
    case "team_seats_no_team": return "This team has no seats for editors. Invite them as a commenter or viewer.";
    case "invalid_email": return "That isn’t an email address.";
    case "invalid_role": case "role_not_allowed_for_scope": return "That role isn’t available for this team.";
    case "not_share_owner": return "Only the team’s owner changes who’s in it.";
    case "share_revoked": return "This team isn’t shared any more.";
    case "target_not_found": return "The team isn’t on the server yet. Try again in a moment.";
    case "invite_not_found": return "This invitation isn’t valid any more. Ask the team’s owner for a new one.";
    case "member_not_found": return "That person isn’t in the team any more.";
    case "already_member": case "already_shared": return "They’re already in the team.";
    case "invite_for_another_account": return "This invitation is for another email address. Sign in with that address to accept it.";
    case "email_required": return "This account has no email address. Sign in with the address the invitation went to.";
    case "email_not_confirmed": return "Confirm your email address first: open the link Vixentio sent you, then try again.";
    case "not_in_team": case "not_a_member": return "You’re no longer in this team.";
    case "team_role_not_allowed": return "Your role in this team doesn’t allow that.";
    case "rate_limited": case "rateLimited": return "Too many requests in a short time. Try again in a few minutes.";
    case "feature_paused": return "Team work is paused for maintenance. Try again later.";
    case "sessionEnded": return "You were signed out. Sign in again.";
    case "offline": return "Vix Code couldn’t reach Vixentio. Check your connection and try again.";
    case "server": case "busy": case "unavailable": return "Vixentio couldn’t answer right now. Try again in a moment.";
    case "invalidInput": return "Vix Code didn’t send that: check the address and the role.";
    default: return null;
  }
}

/** Any refusal in words: the known ones, else a plain line that sends the person to try again. */
export function peopleWords(error: unknown): string {
  return teamPeopleWords(error) ?? "That didn’t go through. Try again.";
}

/** Whether a refusal says the server doesn't have this action (an older Vixentio). */
export function notOnServer(error: unknown): boolean {
  const reason = error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : error;
  return reason === "unknown_action" || reason === "invalid_action" || reason === "notAllowed";
}

/** The invitations still to show: those not declined on this computer. */
export function shownInvitations(invitations: readonly Invitation[], declined: readonly string[]): Invitation[] {
  return invitations.filter((invitation) => !declined.includes(invitation.invite));
}

/** Declined invitations' ids as kept on this computer: ids only, the newest 50. */
export function cleanDeclined(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : [];
  const kept: string[] = [];
  for (const item of list) {
    const invite = id(item);
    if (invite && !kept.includes(invite)) kept.push(invite);
  }
  return kept.slice(-50);
}
