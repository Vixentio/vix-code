// Settings › Teams' state: the teams the person is in (with their role), each team's people as the server lists them
// for the person's role, and the invitations addressed to them, read and changed through `sharing` and `chat` (Rust's
// checked forms, src-tauri/src/backend.rs). The server decides who may each time; a refusal reads in words beside what
// it was for. Declining an invitation is this computer's: the server has no "decline", so it's hidden here and stays
// open for its owner until it expires or they withdraw it.

import type { AccountSummary } from "./ipc.ts";
import type { Sharing } from "./model/cloud.ts";
import {
  cleanDeclined, inviteProblem, notOnServer, parseAccess, parseInvitations, parseMembers, parseSeats, parseTeams, peopleWords,
  type Invitation, type InviteRole, type Member, type PendingInvite, type Seats, type Team,
} from "./model/teamPeople.ts";

/** What was read this recently isn't read again when the page opens. */
export const PEOPLE_FRESH = 30_000;
export const DECLINED_KEY = "vix.declinedInvitations";

export interface Problem { id: string; words: string }

export interface TeamsList {
  loading: boolean;
  loadedAt: number | null;
  list: Team[] | null;
  failure: string | null;
}

export interface PeopleOfTeam {
  loading: boolean;
  loadedAt: number | null;
  members: Member[] | null;
  /** The owner's only: invitations nobody accepted yet. */
  invites: PendingInvite[] | null;
  /** The owner's only. Null too when the server didn't say. */
  seats: Seats | null;
  failure: string | null;
  /** What a control is working on: "invite", a member's id or an invitation's id. */
  pending: string | null;
  problem: Problem | null;
  /** The last invitation sent from here, until the next change. */
  sent: { email: string; emailed: boolean } | null;
}

export interface MyInvitations {
  loading: boolean;
  loadedAt: number | null;
  list: Invitation[] | null;
  failure: string | null;
  /** The server has no `invitations` (an older Vixentio): the group is left out. */
  unavailable: boolean;
  pending: string | null;
  problem: Problem | null;
  /** The team just joined from here, for one line of thanks. */
  joined: string | null;
}

export interface TeamPeopleState {
  teams: TeamsList;
  people: Record<string, PeopleOfTeam>;
  invitations: MyInvitations;
  /** Invitations declined on this computer (ids). */
  declined: string[];
}

export const emptyTeamPeople: TeamPeopleState = {
  teams: { loading: false, loadedAt: null, list: null, failure: null },
  people: {},
  invitations: { loading: false, loadedAt: null, list: null, failure: null, unavailable: false, pending: null, problem: null, joined: null },
  declined: [],
};

const noPeople: PeopleOfTeam = { loading: false, loadedAt: null, members: null, invites: null, seats: null, failure: null, pending: null, problem: null, sent: null };

type Context = { teamPeople: TeamPeopleState; account: AccountSummary | null };

export interface TeamPeoplePorts {
  sharing?: Sharing;
  chat?(action: string, body: Record<string, unknown>): Promise<unknown>;
  preferences?: Pick<Storage, "getItem" | "setItem">;
  now(): number;
  /** After joining a team: the app reads its team projects again (store.loadTeams). */
  joined?(): Promise<void>;
}

export function createTeamPeople(ports: TeamPeoplePorts, get: () => Context, patch: (change: Partial<TeamPeopleState>) => void) {
  const people = (share: string) => get().teamPeople.people[share] ?? noPeople;
  const putPeople = (share: string, change: Partial<PeopleOfTeam>) =>
    patch({ people: { ...get().teamPeople.people, [share]: { ...people(share), ...change } } });
  const putTeams = (change: Partial<TeamsList>) => patch({ teams: { ...get().teamPeople.teams, ...change } });
  const putInvitations = (change: Partial<MyInvitations>) => patch({ invitations: { ...get().teamPeople.invitations, ...change } });
  const signedIn = () => !!get().account?.signedIn;
  const roleOf = (share: string) => get().teamPeople.teams.list?.find((team) => team.share === share)?.role ?? null;

  function readDeclined(): string[] {
    try {
      return cleanDeclined(JSON.parse(ports.preferences?.getItem(DECLINED_KEY) ?? "[]"));
    } catch {
      return [];
    }
  }

  async function loadTeams(force = false) {
    const { account } = get();
    const before = get().teamPeople.teams;
    if (!ports.chat || !account?.signedIn || before.loading) return;
    if (!force && before.loadedAt !== null && ports.now() - before.loadedAt < PEOPLE_FRESH) return;
    putTeams({ loading: true });
    try {
      const list = parseTeams(await ports.chat("teams", {}));
      if (get().account === account) putTeams({ loading: false, loadedAt: ports.now(), list, failure: null });
    } catch (error) {
      if (get().account === account) putTeams({ loading: false, failure: peopleWords(error) });
    }
  }

  /** A team's people: the owner's list with addresses, invitations and seats; anyone else's names and roles. */
  async function loadTeam(share: string, force = false) {
    const call = ports.sharing;
    const { account } = get();
    const before = people(share);
    if (!call || !account?.signedIn || before.loading) return;
    if (!force && before.loadedAt !== null && ports.now() - before.loadedAt < PEOPLE_FRESH) return;
    putPeople(share, { loading: true });
    try {
      if (roleOf(share) === "owner") {
        const [access, seats] = await Promise.all([call("access", { share }), call("teamSeats", { share }).catch(() => null)]);
        const { members, invites } = parseAccess(access);
        // The access list can omit the owner. The signed-in person's team role already identifies them.
        const me = account.userId?.toLowerCase();
        if (me && !members.some(member => member.user === me || member.role === "owner")) {
          members.unshift({ user: me, name: "", role: "owner", email: account.email });
        }
        if (get().account === account) putPeople(share, { loading: false, loadedAt: ports.now(), members, invites, seats: parseSeats(seats), failure: null });
      } else {
        const members = parseMembers(await call("teamMembers", { share }));
        if (get().account === account) putPeople(share, { loading: false, loadedAt: ports.now(), members, invites: null, seats: null, failure: null });
      }
    } catch (error) {
      if (get().account === account) putPeople(share, { loading: false, failure: peopleWords(error) });
    }
  }

  /** One owner's control: refused while another runs; the team read again after it; a refusal beside `id`. */
  async function control(share: string, id: string, work: (call: Sharing) => Promise<unknown>): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    if (!call || !account?.signedIn || people(share).pending) return false;
    putPeople(share, { pending: id, problem: null, sent: null });
    try {
      await work(call);
      if (get().account !== account) return false;
      putPeople(share, { pending: null });
      await loadTeam(share, true);
      return true;
    } catch (error) {
      if (get().account === account) putPeople(share, { pending: null, problem: { id, words: peopleWords(error) } });
      return false;
    }
  }

  async function loadInvitations(force = false) {
    const call = ports.sharing;
    const { account } = get();
    const before = get().teamPeople.invitations;
    if (!call || !account?.signedIn || before.loading || before.unavailable) return;
    if (!force && before.loadedAt !== null && ports.now() - before.loadedAt < PEOPLE_FRESH) return;
    putInvitations({ loading: true });
    patch({ declined: readDeclined() });
    try {
      const list = parseInvitations(await call("invitations", {}));
      if (get().account === account) putInvitations({ loading: false, loadedAt: ports.now(), list, failure: null });
    } catch (error) {
      if (get().account !== account) return;
      putInvitations(notOnServer(error) ? { loading: false, unavailable: true, failure: null } : { loading: false, failure: peopleWords(error) });
    }
  }

  return {
    loadTeams,
    loadTeam,
    loadInvitations,
    /** Everything the page shows, read when it opens (fresh reads are kept). */
    async open() {
      if (!signedIn()) return;
      await Promise.all([loadTeams(), loadInvitations()]);
    },
    /** Sends an invitation after the same checks the server makes; a refusal (no seats left among them) says why. */
    async invite(share: string, email: string, role: InviteRole): Promise<boolean> {
      const team = people(share);
      const problem = inviteProblem(email, team.members ?? [], team.invites ?? []);
      if (problem) {
        putPeople(share, { problem: { id: "invite", words: problem }, sent: null });
        return false;
      }
      const address = email.trim();
      let emailed = false;
      const done = await control(share, "invite", async (call) => {
        const answer = await call("invite", { share, email: address, role });
        emailed = typeof answer === "object" && answer !== null && (answer as { emailed?: unknown }).emailed === true;
      });
      if (done) putPeople(share, { sent: { email: address, emailed } });
      return done;
    },
    revoke(share: string, invite: string) {
      return control(share, invite, (call) => call("revokeInvite", { invite }));
    },
    setRole(share: string, user: string, role: InviteRole) {
      return control(share, user, (call) => call("role", { share, user, role }));
    },
    remove(share: string, user: string) {
      return control(share, user, (call) => call("remove", { share, user }));
    },
    clearProblem(share: string) {
      putPeople(share, { problem: null });
    },
    /** Joins the invitation's team; the teams and the app's team projects are read again. */
    async accept(invite: string): Promise<boolean> {
      const call = ports.sharing;
      const { account } = get();
      const invitation = get().teamPeople.invitations.list?.find((each) => each.invite === invite);
      if (!call || !account?.signedIn || !invitation || get().teamPeople.invitations.pending) return false;
      putInvitations({ pending: invite, problem: null, joined: null });
      try {
        await call("accept", { invite });
        if (get().account !== account) return false;
        const list = (get().teamPeople.invitations.list ?? []).filter((each) => each.invite !== invite);
        putInvitations({ pending: null, list, joined: invitation.team });
        await Promise.all([loadTeams(true), ports.joined?.()]);
        return true;
      } catch (error) {
        if (get().account === account) putInvitations({ pending: null, problem: { id: invite, words: peopleWords(error) } });
        return false;
      }
    },
    /** Hides the invitation on this computer. The server keeps it open until it expires or its owner withdraws it. */
    decline(invite: string) {
      const declined = cleanDeclined([...readDeclined(), invite]);
      try {
        ports.preferences?.setItem(DECLINED_KEY, JSON.stringify(declined));
      } catch {
        // Hidden for this session all the same.
      }
      patch({ declined });
      putInvitations({ problem: null, joined: null });
    },
  };
}
