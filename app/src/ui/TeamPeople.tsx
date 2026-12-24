// Settings › Teams below the account: the invitations addressed to the person (Accept, Decline), the teams they're in
// with their role, and the chosen team's people. A team's owner sees addresses, open invitations (Revoke) and the seats,
// invites by address with a role, and changes a role or removes someone after an inline question; anyone else sees the
// members only. Who may is the server's (teamPeopleStore.ts); every name, number and role here is what it answered.

import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { Button, FIELD, ICON_TRIGGER, Select } from "@vixentio/ui";
import { Check, ChevronRight, Trash2, UserPlus, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";

import {
  DEFAULT_INVITE_ROLE, INVITE_ROLES, invitationDetail, invitationLine, ROLE_NOTES, ROLE_TITLES, roleChangeWords, SEATS_RULE, seatsFull, seatsLine,
  sentLine, shownInvitations, type InviteRole, type Member, type PendingInvite, type Team,
} from "../model/teamPeople.ts";
import { AgentAudit } from "./AgentAudit.tsx";
import { META, SETTING, SettingsGroup } from "./SettingsRows.tsx";
import { Face } from "./Team.tsx";
import { useStore } from "./useStore.ts";

const ROLE_OPTIONS = INVITE_ROLES.map((role) => ({ value: role, label: ROLE_TITLES[role] }));
const ROLE_TERMS = ["Members", "Invite", "Pending invites", "Revoke", "Editor", "Commenter", "Viewer", "Seats", "Remove", "Role"];

/** "3 Jan": when an invitation stops working. */
function day(iso: string | null): string | null {
  if (!iso) return null;
  const when = new Date(iso);
  return Number.isNaN(when.getTime()) ? null : when.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function TeamPeople() {
  const [state, store] = useStore();
  const { teams } = state.teamPeople;
  const list = teams.list ?? [];
  const [chosen, setChosen] = useState<string | null>(null);
  const team = list.find((each) => each.share === chosen) ?? list[0] ?? null;
  useEffect(() => { void store.teamPeople.open(); }, [store]);

  return <>
    <Invitations />
    <SettingsGroup title="Your teams" note={list.length || undefined} terms={["Your teams", "Owner", ...list.map((each) => each.title)]}>
      {!teams.list
        ? <p className="px-4 py-4 text-fg-secondary">{teams.failure ?? "Reading your teams…"}</p>
        : list.length === 0
        ? <p className="px-4 py-4 text-fg-secondary">You’re not in a team yet. Accept an invitation above, or create a team on the web.</p>
        : <ul className="divide-y divide-hairline [&>li:first-child>button]:rounded-t-card [&>li:last-child>button]:rounded-b-card">
          {list.map((each) => {
            const current = each.share === team?.share;
            return (
              <li key={each.share}>
                <button type="button" aria-pressed={current} onClick={() => setChosen(each.share)}
                  className={`${SETTING} min-h-11! w-full text-left ${current ? "bg-selection" : "hover:bg-hover"}`}>
                  <span className="min-w-0 flex-1 truncate font-medium text-fg">{each.title}</span>
                  <span className="text-xs text-fg-secondary">{ROLE_TITLES[each.role]}</span>
                  <ChevronRight size={14} aria-hidden className={current ? "text-fg" : "text-fg-tertiary"} />
                </button>
              </li>
            );
          })}
        </ul>}
    </SettingsGroup>
    {team && <TeamSection key={team.share} team={team} />}
  </>;
}

function Invitations() {
  const [state, store] = useStore();
  const { invitations, declined } = state.teamPeople;
  if (invitations.unavailable) return null;
  const shown = shownInvitations(invitations.list ?? [], declined);
  if (!shown.length && !invitations.joined && !invitations.failure) return null;
  return (
    <SettingsGroup title="Invitations" note={shown.length || undefined} terms={["Invitations", "Accept", "Decline", ...shown.map((each) => each.team)]}
      footer={shown.length ? "Declining only hides it here. Its owner sees it until it expires or they withdraw it." : undefined}>
      {invitations.joined && <p role="status" className="px-4 py-3 text-fg">You joined {invitations.joined}.</p>}
      {invitations.failure && !shown.length && <p className="px-4 py-4 text-fg-secondary">{invitations.failure}</p>}
      {shown.length > 0 && <ul className="divide-y divide-hairline">
        {shown.map((invitation) => {
          const busy = invitations.pending === invitation.invite;
          const until = day(invitation.expiresAt);
          return (
            <li key={invitation.invite} className={SETTING}>
              <div className="min-w-48 flex-1">
                <p className="font-medium text-fg">{invitationLine(invitation)}</p>
                <p className="mt-0.5 text-xs text-fg-secondary">{invitationDetail(invitation)}{until ? ` Open until ${until}.` : ""}</p>
                {invitations.problem?.id === invitation.invite && <p role="alert" className="mt-1 text-xs text-danger">{invitations.problem.words}</p>}
              </div>
              <Button disabled={!!invitations.pending} onClick={() => void store.teamPeople.accept(invitation.invite)}>
                <Check size={14} />{busy ? "Joining…" : `Join ${invitation.team}`}
              </Button>
              <Button variant="plain" disabled={!!invitations.pending} onClick={() => store.teamPeople.decline(invitation.invite)}>Decline</Button>
            </li>
          );
        })}
      </ul>}
    </SettingsGroup>
  );
}

type Asking = { kind: "role"; user: string; role: InviteRole } | { kind: "remove"; user: string };

function TeamSection({ team }: { team: Team }) {
  const [state, store] = useStore();
  const people = state.teamPeople.people[team.share];
  const me = state.account?.userId ?? null;
  const owner = team.role === "owner";
  const [asking, setAsking] = useState<Asking | null>(null);
  useEffect(() => { void store.teamPeople.loadTeam(team.share); }, [team.share, store]);

  const members = people?.members ?? null;
  const busy = people?.pending ?? null;
  const problemOf = (id: string) => (people?.problem?.id === id ? people.problem.words : null);
  return <>
    <SettingsGroup title="Members" note={members ? `${team.title} · ${members.length}` : team.title} terms={[team.title, ...ROLE_TERMS, ...(members ?? []).map((m) => m.name)]}
      action={owner && people?.seats && (
        <span className="flex shrink-0 items-center gap-2.5 text-xs text-fg-secondary">
          <meter aria-hidden className="vix-meter" min={0} max={people.seats.limit} value={people.seats.used} />{seatsLine(people.seats)}
        </span>
      )}
      footer={owner ? SEATS_RULE : "Only the team’s owner invites people and changes roles."}>
      {!members
        ? <p className="px-4 py-4 text-fg-secondary">{people?.failure ?? "Reading the team’s members…"}</p>
        : <ul className="divide-y divide-hairline">
          {members.map((member) => (
            <MemberRow key={member.user} member={member} you={member.user === me} manage={owner && member.role !== "owner" && member.user !== me}
              busy={busy} problem={problemOf(member.user)} asking={asking?.user === member.user ? asking : null} setAsking={setAsking}
              onConfirm={async (ask) => {
                const done = ask.kind === "role"
                  ? await store.teamPeople.setRole(team.share, ask.user, ask.role)
                  : await store.teamPeople.remove(team.share, ask.user);
                if (done) setAsking(null);
              }} />
          ))}
        </ul>}
    </SettingsGroup>
    {owner && people?.invites && <PendingInvites share={team.share} invites={people.invites} busy={busy} problemOf={problemOf} />}
    {owner && members && <InviteForm team={team} />}
    <AgentAudit share={team.share} owner={owner} />
  </>;
}

function MemberRow({ member, you, manage, busy, problem, asking, setAsking, onConfirm }: {
  member: Member; you: boolean; manage: boolean; busy: string | null; problem: string | null; asking: Asking | null;
  setAsking: (asking: Asking | null) => void; onConfirm: (asking: Asking) => void;
}) {
  const name = member.name || member.email || "A teammate";
  const working = busy === member.user;
  const words = asking?.kind === "role" ? roleChangeWords(name, member.role, asking.role)
    : asking ? { question: `Remove ${name} from the team?`, detail: "They lose access to the team’s projects, requests and reviews at once. Their own work stays theirs." }
    : null;
  return (
    <li className={`${SETTING} min-h-12!`}>
      <Face name={name} />
      <div className="min-w-44 flex-1">
        <p className="flex min-w-0 items-baseline gap-2">
          <span className="truncate font-medium text-fg">{name}</span>
          {you && <span className="text-xs text-fg-tertiary">you</span>}
        </p>
        {member.email && member.name && <p className={`mt-0.5 truncate ${META} selectable`}>{member.email}</p>}
      </div>
      {manage && !asking
        ? <>
          <Select size="sm" label={`${name}’s role`} value={member.role as InviteRole} options={ROLE_OPTIONS} disabled={!!busy}
            onChange={(role) => { if (role !== member.role) setAsking({ kind: "role", user: member.user, role }); }} />
          <Tooltip content="Remove"><button type="button" className={ICON_TRIGGER} disabled={!!busy} aria-label={`Remove ${name}`} onClick={() => setAsking({ kind: "remove", user: member.user })}>
            <Trash2 size={14} aria-hidden />
          </button></Tooltip>
        </>
        : !asking && <span className="text-xs text-fg-secondary">{ROLE_TITLES[member.role]}</span>}
      {asking && words && (
        <div role="group" aria-label={words.question} className="flex basis-full flex-wrap items-center gap-2 rounded-control bg-surface-content px-3 py-2">
          <div className="min-w-48 flex-1">
            <p className="text-fg">{words.question}</p>
            <p className="mt-0.5 text-xs text-fg-secondary">{words.detail}</p>
          </div>
          <Button size="sm" variant={asking.kind === "remove" ? "destructive" : "quiet"} disabled={!!busy} onClick={() => onConfirm(asking)}>
            {working ? (asking.kind === "remove" ? "Removing…" : "Changing…") : asking.kind === "remove" ? "Remove" : `Make ${ROLE_TITLES[asking.role].toLowerCase()}`}
          </Button>
          <Button size="sm" variant="plain" disabled={working} autoFocus onClick={() => setAsking(null)}>Cancel</Button>
        </div>
      )}
      {problem && <p role="alert" className="basis-full text-xs text-danger">{problem}</p>}
    </li>
  );
}

function PendingInvites({ share, invites, busy, problemOf }: {
  share: string; invites: PendingInvite[]; busy: string | null; problemOf: (id: string) => string | null;
}) {
  const [, store] = useStore();
  return (
    <SettingsGroup title="Pending invites" note={invites.length || undefined} terms={["Pending invites", "Revoke", ...invites.map((each) => each.email)]}>
      {invites.length === 0
        ? <p className="px-4 py-4 text-fg-secondary">No invitations waiting.</p>
        : <ul className="divide-y divide-hairline">
          {invites.map((invite) => {
            const until = day(invite.expiresAt);
            return (
              <li key={invite.id} className={`${SETTING} min-h-12!`}>
                <div className="min-w-48 flex-1">
                  <p className="truncate font-mono text-[12px] text-fg selectable">{invite.email}</p>
                  <p className="mt-0.5 text-xs text-fg-secondary">{ROLE_TITLES[invite.role]}{until ? ` · open until ${until}` : ""}</p>
                </div>
                <Button size="sm" variant="plain" disabled={!!busy} aria-label={`Revoke the invitation to ${invite.email}`}
                  onClick={() => void store.teamPeople.revoke(share, invite.id)}><X size={13} />{busy === invite.id ? "Revoking…" : "Revoke"}</Button>
                {problemOf(invite.id) && <p role="alert" className="basis-full text-xs text-danger">{problemOf(invite.id)}</p>}
              </li>
            );
          })}
        </ul>}
    </SettingsGroup>
  );
}

function InviteForm({ team }: { team: Team }) {
  const [state, store] = useStore();
  const people = state.teamPeople.people[team.share];
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<InviteRole>(DEFAULT_INVITE_ROLE);
  const busy = people?.pending ?? null;
  const sending = busy === "invite";
  const problem = people?.problem?.id === "invite" ? people.problem.words : null;
  const full = role === "editor" && seatsFull(people?.seats ?? null);
  async function send(event: FormEvent) {
    event.preventDefault();
    if (busy || !email.trim()) return;
    if (await store.teamPeople.invite(team.share, email, role)) setEmail("");
  }
  return (
    <SettingsGroup title="Invite" terms={["Invite", "Email", "Editor", "Commenter", "Viewer", "Seats"]}
      description={`They join ${team.title} once they accept.`}>
      <form aria-label={`Invite to ${team.title}`} className={SETTING} onSubmit={(event) => void send(event)}>
        <input aria-label="Email address" type="email" inputMode="email" autoComplete="off" spellCheck={false} className={`${FIELD} min-w-48 flex-1`}
          placeholder="name@example.com" value={email} maxLength={320} disabled={sending}
          onChange={(event) => { setEmail(event.target.value); if (problem) store.teamPeople.clearProblem(team.share); }} />
        <Select size="md" label="Role" value={role} options={ROLE_OPTIONS} disabled={sending} onChange={setRole} />
        <Button type="submit" variant="primary" disabled={!!busy || !email.trim()}><UserPlus size={14} />{sending ? "Inviting…" : "Invite"}</Button>
        <p className="basis-full text-xs text-fg-secondary">
          {ROLE_NOTES[role]}{full && !problem ? " Every seat is taken, so Vixentio will refuse an editor. Add seats on the web, or invite them as a commenter." : ""}
        </p>
        {problem && <p role="alert" className="basis-full text-xs text-danger">{problem}</p>}
        {!problem && people?.sent && <p role="status" className="basis-full text-xs text-success">{sentLine(people.sent.email, people.sent.emailed)}</p>}
      </form>
    </SettingsGroup>
  );
}
