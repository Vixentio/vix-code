import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cleanDeclined, DEFAULT_INVITE_ROLE, INVITE_ROLES, invitationDetail, invitationLine, inviteProblem, isEmail, notOnServer, parseAccess,
  parseInvitations, parseMembers, parseSeats, parseTeams, peopleWords, ROLE_NOTES, roleChangeWords, SEATS_RULE, seatsFull, seatsLine, sentLine,
  shownInvitations, teamPeopleWords,
} from "../src/model/teamPeople.ts";
import { createTeamPeople, DECLINED_KEY, emptyTeamPeople, PEOPLE_FRESH, type TeamPeopleState } from "../src/teamPeopleStore.ts";

const ACME = "11111111-1111-4111-8111-111111111111";
const BETA = "22222222-2222-4222-8222-222222222222";
const ADA = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const JUN = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const MAYA = "aaaa0000-aaaa-4aaa-8aaa-000000000003";
const INV1 = "c0ffee00-1111-4222-8333-000000000001";
const INV2 = "c0ffee00-1111-4222-8333-000000000002";

test("teams read once each with their role, the ones the person owns first, unknown roles as the lowest", () => {
  const teams = parseTeams({ teams: [
    { share: BETA, title: "Beta", role: "editor" },
    { share: ACME.toUpperCase(), title: "  Acme\n", role: "owner" },
    { share: ACME, title: "Acme again", role: "owner" },
    { share: "acme", title: "No id", role: "owner" },
    { share: "33333333-3333-4333-8333-333333333333", title: "", role: "admin" },
    "nope",
  ] });
  assert.deepEqual(teams, [
    { share: ACME, title: "Acme", role: "owner" },
    { share: BETA, title: "Beta", role: "editor" },
    { share: "33333333-3333-4333-8333-333333333333", title: "Untitled team", role: "viewer" },
  ]);
  assert.deepEqual(parseTeams(null), []);
  assert.deepEqual(parseTeams({ teams: "x" }), []);
});

test("members read owner first, then by role and name; the owner's list keeps addresses and open invitations", () => {
  const members = parseMembers({ members: [
    { user: MAYA, name: "Maya Singh", role: "commenter" },
    { user: JUN, name: "Jun Ortiz", role: "editor", approver: true },
    { user: ADA, name: "Ada Park", role: "owner" },
    { user: JUN, name: "Jun twice", role: "viewer" },
    { user: "x", name: "Nobody", role: "editor" },
  ] });
  assert.deepEqual(members.map((m) => [m.name, m.role, m.email]), [["Ada Park", "owner", null], ["Jun Ortiz", "editor", null], ["Maya Singh", "commenter", null]]);

  const access = parseAccess({ access: {
    members: [{ user: JUN, name: "Jun Ortiz", email: "jun@example.test", role: "editor" }, { user: ADA, name: "Ada Park", email: "ada@example.test", role: "owner" }],
    invites: [
      { id: INV1, email: "kai@example.test", role: "viewer", expiresAt: "2027-01-03T00:00:00Z" },
      { id: INV2, email: "lee@example.test", role: "owner" },
      { id: "bad", email: "x@example.test", role: "editor" },
      { id: "c0ffee00-1111-4222-8333-000000000003", email: "", role: "editor" },
    ],
  } });
  assert.deepEqual(access.members.map((m) => m.email), ["ada@example.test", "jun@example.test"]);
  assert.deepEqual(access.invites, [{ id: INV1, email: "kai@example.test", role: "viewer", expiresAt: "2027-01-03T00:00:00Z" }]);
  assert.deepEqual(parseAccess({}), { members: [], invites: [] });
});

test("seats are only the server's numbers, and say when every seat is taken", () => {
  const seats = parseSeats({ used: 3, limit: 3, pending: 1, paid: true })!;
  assert.deepEqual(seats, { used: 3, limit: 3, pending: 1 });
  assert.equal(seatsLine(seats), "3 of 3 seats used, 1 by an invitation");
  assert.equal(seatsLine({ used: 1, limit: 1, pending: 0 }), "1 of 1 seat used");
  assert.equal(seatsLine({ used: 2, limit: 5, pending: 2 }), "2 of 5 seats used, 2 by invitations");
  assert.ok(seatsFull(seats));
  assert.ok(!seatsFull({ used: 1, limit: 3, pending: null }));
  assert.ok(!seatsFull(null));
  assert.equal(parseSeats({ used: "3", limit: 3 }), null);
  assert.equal(parseSeats({ used: 1, limit: 0 }), null);
  assert.equal(parseSeats(null), null);
});

test("an address has the server's shape, and one already in the team or invited is caught before sending", () => {
  for (const good of ["a@b.co", " jun.ortiz+vix@example.test ", "x@a.b.c", "x@.b.c"]) assert.ok(isEmail(good), good);
  for (const bad of ["", "a", "a@", "@b.co", "a@b", "a@b.", "a@.b", "a@@b.co", "a b@c.de", "a@b.c\u0007", `${"a".repeat(316)}@b.co`]) assert.ok(!isEmail(bad), bad);
  const members = parseAccess({ access: { members: [{ user: JUN, name: "Jun", email: "jun@example.test", role: "editor" }] } }).members;
  const invites = [{ id: INV1, email: "kai@example.test", role: "viewer" as const, expiresAt: null }];
  assert.equal(inviteProblem("  ", members, invites), "Enter an email address.");
  assert.equal(inviteProblem("kai", members, invites), "That isn’t an email address.");
  assert.equal(inviteProblem("JUN@example.test", members, invites), "JUN@example.test is already in the team.");
  assert.match(inviteProblem("Kai@Example.test", members, invites)!, /already has an invitation/);
  assert.equal(inviteProblem("lee@example.test", members, invites), null);
});

test("the role list and its words: editors use a paid seat, commenters and viewers are free", () => {
  assert.deepEqual(INVITE_ROLES, ["editor", "commenter", "viewer"]);
  assert.equal(DEFAULT_INVITE_ROLE, "commenter");
  assert.match(ROLE_NOTES.editor, /paid seat/);
  assert.match(ROLE_NOTES.commenter, /^Free/);
  assert.match(ROLE_NOTES.viewer, /^Free/);
  assert.equal(SEATS_RULE, "Editors use a paid seat; commenters and viewers are free.");
  assert.deepEqual(roleChangeWords("Jun", "commenter", "editor").question, "Make Jun an editor?");
  assert.match(roleChangeWords("Jun", "editor", "viewer").detail, /seat is freed/);
  for (const words of [...Object.values(ROLE_NOTES), SEATS_RULE, roleChangeWords("Jun", "editor", "commenter").detail]) {
    assert.doesNotMatch(words, /[!—]/, words);
  }
});

test("an invitation reads who, where and as what; one sent says whether it was emailed", () => {
  const [one, two] = parseInvitations({ invitations: [
    { invite: INV1, share: ACME, team: "Acme", role: "editor", invitedByName: "Olive Park", createdAt: "2026-12-20T09:00:00Z", expiresAt: "2027-01-03T09:00:00Z" },
    { invite: INV2, share: BETA, team: "", role: "viewer", invitedByName: null },
    { invite: INV1, share: ACME, team: "Acme", role: "editor" },
    { invite: "c0ffee00-1111-4222-8333-000000000009", share: ACME, team: "Acme", role: "owner" },
  ] });
  assert.equal(invitationLine(one!), "Olive Park invited you to Acme as an editor.");
  assert.equal(invitationLine(two!), "Its owner invited you to A team as a viewer.");
  assert.match(invitationDetail(one!), /paid seats/);
  assert.match(invitationDetail(two!), /free/);
  assert.equal(parseInvitations({ invitations: [] }).length, 0);
  assert.equal(sentLine("kai@example.test", true), "Invitation emailed to kai@example.test.");
  assert.match(sentLine("kai@example.test", false), /No email went out/);
});

test("refusals read in plain words, never the server's message; no seats left says what to do", () => {
  assert.match(teamPeopleWords({ reason: "team_seats_full", message: "raw" })!, /seats are taken/);
  assert.equal(teamPeopleWords({ reason: "not_share_owner" }), "Only the team’s owner changes who’s in it.");
  assert.match(teamPeopleWords("invite_for_another_account")!, /another email address/);
  assert.equal(teamPeopleWords({ reason: "something_new" }), null);
  assert.equal(peopleWords({ reason: "something_new", message: "SQL said no" }), "That didn’t go through. Try again.");
  assert.ok(notOnServer({ reason: "unknown_action" }) && !notOnServer({ reason: "team_seats_full" }));
  for (const code of ["team_seats_full", "invalid_email", "member_not_found", "email_not_confirmed", "offline", "server"]) {
    assert.doesNotMatch(teamPeopleWords({ reason: code })!, /[!—]/, code);
  }
});

test("declined invitations are ids only, the newest 50, and hide just those", () => {
  const list = parseInvitations({ invitations: [{ invite: INV1, share: ACME, team: "Acme", role: "viewer" }, { invite: INV2, share: BETA, team: "Beta", role: "viewer" }] });
  assert.deepEqual(shownInvitations(list, [INV1]).map((i) => i.invite), [INV2]);
  assert.deepEqual(cleanDeclined([INV1.toUpperCase(), "x", 3, INV1, INV2]), [INV1, INV2]);
  assert.deepEqual(cleanDeclined("nope"), []);
  const many = Array.from({ length: 60 }, (_, n) => `c0ffee00-1111-4222-8333-${String(n).padStart(12, "0")}`);
  assert.equal(cleanDeclined(many).length, 50);
  assert.equal(cleanDeclined(many)[0], many[10]);
});

// MARK: - The store

const flush = () => new Promise((resolve) => setImmediate(resolve));

function harness(options: { omitOwner?: boolean; role?: "owner" | "editor"; refuse?: Record<string, string> } = {}) {
  let now = 1_000_000;
  const calls: [string, Record<string, unknown>][] = [];
  const saved = new Map<string, string>();
  let joined = 0;
  const refuse = { ...options.refuse };
  let state: { teamPeople: TeamPeopleState; account: { signedIn: boolean; userId: string | null; email: string | null } | null } =
    { teamPeople: emptyTeamPeople, account: { signedIn: true, userId: ADA, email: "ada@example.test" } };
  const answer = (action: string): unknown => {
    switch (action) {
      case "teams": return { teams: [{ share: ACME, title: "Acme", role: options.role ?? "owner" }] };
      case "access": return { access: { members: options.omitOwner ? [] : [{ user: ADA, name: "Ada Park", email: "ada@example.test", role: "owner" }], invites: [] } };
      case "teamSeats": return { used: 1, limit: 2, pending: 0, paid: true };
      case "teamMembers": return { members: [{ user: ADA, name: "Ada Park", role: "owner" }, { user: JUN, name: "Jun Ortiz", role: "editor" }] };
      case "invite": return { emailed: true };
      case "invitations": return { invitations: [{ invite: INV1, share: BETA, team: "Beta", role: "editor", invitedByName: "Olive" }] };
      default: return { ok: true };
    }
  };
  const call = async (action: string, body: Record<string, unknown>) => {
    calls.push([action, body]);
    if (refuse[action]) throw { reason: refuse[action], message: "raw server words" };
    return answer(action);
  };
  const people = createTeamPeople({
    now: () => now,
    sharing: call,
    chat: call,
    preferences: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => { saved.set(key, value); } },
    async joined() { joined += 1; },
  }, () => state, (change) => { state = { ...state, teamPeople: { ...state.teamPeople, ...change } }; });
  return {
    people, calls, saved, get: () => state.teamPeople, joined: () => joined, tick: (ms: number) => { now += ms; },
    signOut: () => { state = { ...state, account: { signedIn: false, userId: null, email: null } }; },
    allow: (action: string) => { delete refuse[action]; },
  };
}

test("an owner's team reads addresses, invitations and seats; anyone else's reads names and roles only", async () => {
  const owner = harness();
  await owner.people.open();
  await owner.people.loadTeam(ACME);
  assert.deepEqual(owner.calls.map(([action]) => action), ["teams", "invitations", "access", "teamSeats"]);
  assert.deepEqual(owner.calls.find(([a]) => a === "access")![1], { share: ACME });
  assert.equal(owner.get().people[ACME]!.members![0]!.email, "ada@example.test");
  assert.deepEqual(owner.get().people[ACME]!.seats, { used: 1, limit: 2, pending: 0 });

  const editor = harness({ role: "editor" });
  await editor.people.loadTeams();
  await editor.people.loadTeam(ACME);
  assert.deepEqual(editor.calls.map(([action]) => action), ["teams", "teamMembers"]);
  assert.equal(editor.get().people[ACME]!.invites, null);
  assert.equal(editor.get().people[ACME]!.seats, null);

  await editor.people.loadTeam(ACME);
  assert.equal(editor.calls.length, 2, "a fresh read isn't asked again");
  editor.tick(PEOPLE_FRESH);
  await editor.people.loadTeam(ACME);
  assert.equal(editor.calls.length, 3);
});

test("an invitation goes out with the trimmed address and its role, then the team is read again", async () => {
  const h = harness();
  await h.people.loadTeams();
  await h.people.loadTeam(ACME);
  h.calls.length = 0;
  assert.equal(await h.people.invite(ACME, "  kai@example.test ", "viewer"), true);
  assert.deepEqual(h.calls.map(([a, b]) => [a, b]), [["invite", { share: ACME, email: "kai@example.test", role: "viewer" }], ["access", { share: ACME }], ["teamSeats", { share: ACME }]]);
  assert.deepEqual(h.get().people[ACME]!.sent, { email: "kai@example.test", emailed: true });

  h.calls.length = 0;
  assert.equal(await h.people.invite(ACME, "ada@example.test", "editor"), false);
  assert.equal(h.calls.length, 0, "someone already in the team isn't sent");
  assert.equal(h.get().people[ACME]!.problem?.words, "ada@example.test is already in the team.");
  assert.equal(h.get().people[ACME]!.sent, null);
});

test("no seats left: the server's refusal shows beside the invite form, and nothing else changes", async () => {
  const h = harness({ refuse: { invite: "team_seats_full" } });
  await h.people.loadTeams();
  await h.people.loadTeam(ACME);
  assert.equal(await h.people.invite(ACME, "kai@example.test", "editor"), false);
  const team = h.get().people[ACME]!;
  assert.equal(team.problem?.id, "invite");
  assert.match(team.problem!.words, /seats are taken/);
  assert.doesNotMatch(team.problem!.words, /raw server words/);
  assert.equal(team.pending, null);
  h.people.clearProblem(ACME);
  assert.equal(h.get().people[ACME]!.problem, null);
});

test("withdraw, change a role and remove go out by id, one at a time, each refusal beside its row", async () => {
  const h = harness({ refuse: { remove: "member_not_found" } });
  await h.people.loadTeams();
  await h.people.loadTeam(ACME);
  h.calls.length = 0;
  assert.equal(await h.people.revoke(ACME, INV1), true);
  assert.equal(await h.people.setRole(ACME, JUN, "commenter"), true);
  assert.equal(await h.people.remove(ACME, JUN), false);
  assert.deepEqual(h.calls.filter(([a]) => !["access", "teamSeats"].includes(a)), [
    ["revokeInvite", { invite: INV1 }], ["role", { share: ACME, user: JUN, role: "commenter" }], ["remove", { share: ACME, user: JUN }],
  ]);
  assert.deepEqual(h.get().people[ACME]!.problem, { id: JUN, words: "That person isn’t in the team any more." });

  // A second press while one runs sends nothing.
  h.allow("remove");
  const first = h.people.remove(ACME, JUN);
  assert.equal(await h.people.setRole(ACME, MAYA, "viewer"), false);
  await first;
  assert.equal(h.calls.filter(([a]) => a === "role").length, 1);
});

test("accepting joins by the invitation's id and reads the teams again; declining hides it on this computer only", async () => {
  const h = harness();
  await h.people.loadInvitations();
  assert.equal(h.get().invitations.list?.length, 1);
  h.calls.length = 0;
  assert.equal(await h.people.accept(INV1), true);
  await flush();
  assert.deepEqual(h.calls[0], ["accept", { invite: INV1 }]);
  assert.ok(h.calls.some(([a]) => a === "teams"));
  assert.equal(h.joined(), 1, "the app's team projects are read again");
  assert.equal(h.get().invitations.joined, "Beta");
  assert.deepEqual(h.get().invitations.list, []);

  const d = harness();
  await d.people.loadInvitations();
  d.calls.length = 0;
  d.people.decline(INV1);
  assert.equal(d.calls.length, 0, "declining sends nothing: the server has no decline");
  assert.deepEqual(d.get().declined, [INV1]);
  assert.deepEqual(JSON.parse(d.saved.get(DECLINED_KEY)!), [INV1]);
});

test("a refused accept says why beside the invitation; an older server leaves the invitations out", async () => {
  const h = harness({ refuse: { accept: "invite_for_another_account" } });
  await h.people.loadInvitations();
  assert.equal(await h.people.accept(INV1), false);
  assert.equal(h.get().invitations.problem?.id, INV1);
  assert.match(h.get().invitations.problem!.words, /another email address/);
  assert.equal(h.joined(), 0);

  const old = harness({ refuse: { invitations: "unknown_action" } });
  await old.people.loadInvitations();
  assert.equal(old.get().invitations.unavailable, true);
  assert.equal(old.get().invitations.failure, null);
});

test("signed out, nothing is read or sent", async () => {
  const h = harness();
  h.signOut();
  await h.people.open();
  await h.people.loadTeam(ACME);
  assert.equal(await h.people.invite(ACME, "kai@example.test", "viewer"), false);
  assert.equal(await h.people.accept(INV1), false);
  assert.equal(h.calls.length, 0);
});

test("an owner still appears once when access lists just the other members", async () => {
  const owner = harness({ omitOwner: true });
  await owner.people.open();
  await owner.people.loadTeam(ACME);
  assert.deepEqual(owner.get().people[ACME]!.members, [{ user: ADA, name: "", role: "owner", email: "ada@example.test" }]);
});
