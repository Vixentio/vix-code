// Development only: Settings › Teams' people, as the `chat` function's `teams` and the `sharing` function's team actions
// answer them. ?preview=settings&section=teams opens the page; it answers only there, and remembers changes for the
// session (an invitation sent shows under Pending invites, a role changed or someone removed shows in Members).
//   &as=owner      (default) Ada owns Acme and is an editor of Northwind
//   &as=editor     Ada is an editor of Acme: members only
//   &as=viewer     Ada is a viewer of Acme: members only
//   &invited=1     two invitations addressed to Ada wait above her teams
//   &invited=only  Ada is in no team yet and has one invitation
//   &seats=full    every seat of Acme is taken (an editor's invitation is refused: team_seats_full)
//   &refuse=1      the next invitation is refused whatever its role (team_seats_full), to show the server's words
//   &asking=role   Jun's row asks to make him a commenter     &asking=remove   Jun's row asks to remove him
//   &sent=1        an invitation was just sent (no email went out)
//   &old=1         an older server without `invitations`
// Elsewhere &invited=1|only shows the card at the window's top right (InvitationNotice.tsx).

const ACME = "11111111-1111-4111-8111-111111111111";
const NORTHWIND = "11111111-1111-4111-8111-222222222222";
const BETA = "11111111-1111-4111-8111-333333333333";
const ada = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const jun = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const maya = "aaaa0000-aaaa-4aaa-8aaa-000000000003";
const mira = "aaaa0000-aaaa-4aaa-8aaa-000000000004";
const leo = "aaaa0000-aaaa-4aaa-8aaa-000000000005";
const invite = (n: number) => `c0ffee00-1111-4222-8333-0000000000${String(n).padStart(2, "0")}`;

const params = () => new URLSearchParams(globalThis.location?.search ?? "");
const daysAhead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

/** Whether these answers are on: Settings' Teams page only. */
export function teamPeoplePreview(): boolean {
  const p = params();
  return p.get("preview") === "settings" && (p.get("section") === "teams" || p.get("section") === "account");
}

/** Invitations wherever the person is, once `&invited` asks for them; Settings' own page answers for itself. */
export function previewInvitations(name: string, body: Record<string, unknown>): unknown {
  if (teamPeoplePreview() || name !== "sharing" || !params().get("invited")) return undefined;
  if (body.action === "invitations") return { invitations: invitations() };
  if (body.action !== "accept") return undefined;
  mine = invitations().filter((i) => i.invite !== body.invite);
  return { share: BETA, kind: "space" };
}

type Person = { user: string; name: string; email: string; role: string };
let acme: Person[] | null = null;
let pending: { id: string; email: string; role: string; expiresAt: string }[] | null = null;
let mine: Record<string, unknown>[] | null = null;
let refusedOnce = false;
let made = 10;

function people(): Person[] {
  if (acme) return acme;
  const as = params().get("as");
  const adaRole = as === "editor" ? "editor" : as === "viewer" ? "viewer" : "owner";
  acme = [
    { user: ada, name: "Ada Park", email: "ada@example.test", role: adaRole },
    ...(adaRole === "owner" ? [] : [{ user: leo, name: "Leo Brandt", email: "leo@example.test", role: "owner" }]),
    { user: jun, name: "Jun Ortiz", email: "jun@example.test", role: "editor" },
    { user: mira, name: "Mira Patel", email: "mira@example.test", role: "editor" },
    { user: maya, name: "Maya Singh", email: "maya@example.test", role: "commenter" },
  ];
  return acme;
}

function invites() {
  pending ??= [{ id: invite(1), email: "kai@example.test", role: "viewer", expiresAt: daysAhead(12) }];
  return pending;
}

function invitations() {
  const invited = params().get("invited");
  mine ??= invited === "only"
    ? [{ invite: invite(20), share: BETA, team: "Beta Labs", role: "editor", invitedByName: "Olive Kim", expiresAt: daysAhead(13) }]
    : invited === "1" ? [
      { invite: invite(20), share: BETA, team: "Beta Labs", role: "editor", invitedByName: "Olive Kim", expiresAt: daysAhead(13) },
      { invite: invite(21), share: "11111111-1111-4111-8111-444444444444", team: "Harbor", role: "commenter", invitedByName: "Sam Reyes", expiresAt: daysAhead(4) },
    ] : [];
  return mine;
}

const refuse = (reason: string) => { throw { reason, message: "Vixentio refused the request." }; };

function seats() {
  const editors = people().filter((p) => p.role === "owner" || p.role === "editor").length;
  const waiting = invites().filter((i) => i.role === "editor").length;
  const used = editors + waiting;
  return { used, limit: params().get("seats") === "full" ? used : used + 2, pending: waiting, paid: true };
}

/** The page's answers, or undefined for anything else. */
export function previewTeamPeople(fn: unknown, body: Record<string, unknown>): unknown {
  if (!teamPeoplePreview()) return undefined;
  const action = String(body.action ?? "");
  if (fn === "chat" && action === "teams") {
    if (params().get("invited") === "only") return { teams: [] };
    const role = people().find((p) => p.user === ada)!.role;
    return { teams: [{ share: ACME, title: "Acme", role }, { share: NORTHWIND, title: "Northwind", role: "editor" }] };
  }
  if (fn !== "sharing") return undefined;
  const share = String(body.share ?? "");
  switch (action) {
    case "teamMembers":
      if (share === NORTHWIND) return { members: [
        { user: leo, name: "Leo Brandt", role: "owner" }, { user: ada, name: "Ada Park", role: "editor" }, { user: jun, name: "Jun Ortiz", role: "viewer" },
      ] };
      return { members: people().map(({ user, name, role }) => ({ user, name, role, approver: role === "owner" })) };
    case "access":
      return { access: { members: people(), invites: invites() } };
    case "teamSeats":
      return seats();
    case "invite": {
      const email = String(body.email ?? "");
      const role = String(body.role ?? "commenter");
      if (params().get("refuse") === "1" && !refusedOnce) { refusedOnce = true; refuse("team_seats_full"); }
      if (role === "editor" && seats().used >= seats().limit) refuse("team_seats_full");
      invites().push({ id: invite(made++), email, role, expiresAt: daysAhead(14) });
      return { emailed: !email.endsWith(".test") };
    }
    case "revokeInvite":
      pending = invites().filter((i) => i.id !== body.invite);
      return { ok: true };
    case "role": {
      const person = people().find((p) => p.user === body.user);
      if (!person) refuse("member_not_found");
      if (body.role === "editor" && seats().used >= seats().limit) refuse("team_seats_full");
      person!.role = String(body.role);
      return { ok: true };
    }
    case "remove":
      acme = people().filter((p) => p.user !== body.user);
      return { ok: true };
    case "invitations":
      if (params().get("old") === "1") refuse("unknown_action");
      return { invitations: invitations() };
    case "accept":
      mine = invitations().filter((i) => i.invite !== body.invite);
      return { share: BETA, kind: "space" };
    default:
      return undefined;
  }
}
