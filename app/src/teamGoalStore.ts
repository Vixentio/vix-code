// Goals shared with a team (model/goalShare.ts): each team's list and the goals a page opened, read through `sharing`,
// drawn as ordinary goals in the same list as this computer's. An edit shows at once and is sent as its own changes, one
// at a time per goal, each with the revision it was made from: one made to something a teammate changed meanwhile is
// refused by the server, and the page then says who changed it and gives the person's words back. Hints only say what to
// read again. A server without goals, or with them switched off, answers so and nothing here offers them.

import type { AccountSummary, Failure } from "./ipc.ts";
import { checkOutgoing, type Sharing, type TeamProject } from "./model/cloud.ts";
import { workOfRequest } from "./model/follow.ts";
import {
  goalOps, hasOwnParts, mergeGoal, opTexts, readSharedGoal, readSharedGoals, refusalWords, shareBody, withoutRead, worthRetry, type GoalOp, type SharedGoal, type WorkOf,
} from "./model/goalShare.ts";
import type { Goal } from "./model/goals.ts";
import type { Request } from "./model/request.ts";
import { liveShares } from "./model/teamLive.ts";
import { notOnServer } from "./model/teamSetup.ts";
import type { WorkItem } from "./model/work.ts";

export interface TeamGoals {
  /** The teams whose server keeps goals, and whether this person may change them. */
  shares: Record<string, { canEdit: boolean }>;
  /** What the server last said of each goal, by id. */
  reads: Record<string, SharedGoal>;
  /** Changes not sent yet, by goal: why. */
  waiting: Record<string, string>;
  /** A change the server refused, by goal: why, and the person's words. */
  refused: Record<string, { words: string; text: string | null }>;
}
export const EMPTY_TEAM_GOALS: TeamGoals = { shares: {}, reads: {}, waiting: {}, refused: {} };

/** How long a team's list stands while its hints come, and while they don't. */
export const LIST_LIVE = 5 * 60_000;
export const LIST_POLL = 60_000;

interface View {
  account: AccountSummary | null;
  localOnly: boolean;
  teamProjects: readonly TeamProject[];
  work: { items: WorkItem[] };
  requests: Readonly<Record<string, Request>>;
  teamLive: { live: Record<string, boolean> };
  view: { kind: string; id?: string };
  goals: { list: readonly Goal[]; team: TeamGoals };
}

const reasonOf = (error: unknown) => (error && typeof error === "object" && "reason" in error ? String((error as { reason: unknown }).reason) : "server");
const off = (error: unknown) => notOnServer(error) || reasonOf(error) === "goals_unavailable";
const without = <T>(record: Record<string, T>, key: string) => { const { [key]: _, ...rest } = record; return rest; };

/** The goal can be changed now: this computer's, or one read whole this session by someone who may change it. */
export function teamGoalOpen(team: TeamGoals, goal: Goal): boolean {
  if (!goal.share) return true;
  const read = team.reads[goal.id];
  return !!read?.whole && !read.archived && read.canEdit && !!team.shares[goal.share];
}

export function createTeamGoals(
  ports: { sharing?: Sharing; now(): number; newID(): string },
  get: () => View,
  patch: (change: { list?: readonly Goal[]; team?: TeamGoals }) => void,
  failureOf: (error: unknown) => Failure,
  /** Writes `goals.json`. */
  save: () => void,
) {
  /** Shared goals `goals.json` keeps even with nothing of this computer's in them: the ones shared from here. */
  const kept = new Set<string>();
  let who: string | null = null;
  const listed = new Map<string, number>();
  const queues = new Map<string, (GoalOp & { operation: string })[]>();
  const sending = new Set<string>();
  /** Counts a goal's answered writes: a read asked before one of them is older than what's shown. */
  const answered = new Map<string, number>();
  const reading = new Map<string, Promise<void>>();
  const again = new Set<string>();
  const shareOperations = new Map<string, string>();
  /** Requests a task was already linked to for the team, so one the server refuses isn't offered again and again. */
  const linked = new Set<string>();

  const team = () => get().goals.team;
  const find = (id: string) => get().goals.list.find((goal) => goal.id === id);
  const setTeam = (change: Partial<TeamGoals>) => patch({ team: { ...team(), ...change } });
  /** The list once the server's copies of some goals are no longer known: one with a part of this computer's stays. */
  const left = (out: (goal: Goal) => boolean, viewed = true) => {
    const { list, team: { reads } } = get().goals;
    return list.map((goal) => (goal.share && out(goal) ? withoutRead(goal, reads[goal.id]) : goal))
      .filter((goal) => !goal.share || !out(goal) || kept.has(goal.id) || hasOwnParts(goal) || (viewed && viewing(goal.id)));
  };
  const viewing = (id: string) => get().view.kind === "goal" && get().view.id === id;

  /** The person signed in now; what was read for someone else is forgotten. */
  function user(): string | null {
    const { account, localOnly } = get();
    const now = account?.signedIn && !localOnly ? account.userId : null;
    if (now !== who) {
      who = now;
      listed.clear();
      queues.clear();
      answered.clear();
      shareOperations.clear();
      linked.clear();
      if (team() !== EMPTY_TEAM_GOALS) patch({ team: EMPTY_TEAM_GOALS, list: left(() => true, false) });
    }
    return now;
  }

  const workOf = (share: string): WorkOf => (task) => {
    if (!task.request) return null;
    const here = get().requests[task.request];
    if (!here) return task.share === share ? task.request : null;
    return (here.cloud?.share ?? here.localTeam?.share) === share ? workOfRequest(here) : null;
  };
  /** A link to a request that hasn't reached the team is this computer's for now; `link` sends it once it has. */
  const notYet = (goal: Goal, share: string): Goal => {
    const work = workOf(share);
    return { ...goal, tasks: goal.tasks.map((task) => (task.request && task.share === share && !work(task) ? { ...task, share: null } : task)) };
  };
  const localProject = (read: SharedGoal) => get().teamProjects.find((each) => each.share === read.share && each.project === read.project)?.localProjectIds?.[0] ?? null;

  /** Draws the goal from what the server said, with the changes still on their way over it. */
  function place(read: SharedGoal, back?: Goal["notes"][number]) {
    const { list } = get().goals;
    const now = find(read.id);
    let next = mergeGoal(read, now, localProject(read));
    if (back && !next.notes.some((note) => note.id === back.id)) next = { ...next, notes: [{ ...back, here: true }, ...next.notes] };
    for (const op of queues.get(read.id) ?? []) next = op.apply(next);
    const changed = JSON.stringify(now) !== JSON.stringify(next);
    patch({ team: { ...team(), reads: { ...team().reads, [read.id]: read } }, ...(changed ? { list: now ? list.map((goal) => (goal.id === read.id ? next : goal)) : [...list, next] } : {}) });
    if (changed) save();
  }

  /** The goal is no longer this person's to read. One kept in the file stays, as last seen. */
  function gone(id: string) {
    queues.delete(id);
    const { reads, waiting, refused, shares } = team();
    patch({ team: { shares, reads: without(reads, id), waiting: without(waiting, id), refused: without(refused, id) },
      list: left((goal) => goal.id === id) });
  }

  /** The team's server has no goals (any more). */
  function none(share: string) {
    for (const goal of get().goals.list) if (goal.share === share) queues.delete(goal.id);
    const { reads, waiting, refused, shares } = team();
    const mine = (id: string) => reads[id]?.share !== share;
    const rest = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => mine(id)));
    const list = left((goal) => goal.share === share);
    if (!shares[share] && Object.keys(reads).every(mine) && list.length === get().goals.list.length) return;
    patch({ team: { shares: without(shares, share), reads: rest(reads), waiting: rest(waiting), refused: rest(refused) }, list });
  }

  /** Reads one goal whole. */
  function open(id: string): Promise<void> {
    const running = reading.get(id);
    if (running) { again.add(id); return running; }
    const read = (async () => {
      const me = user();
      if (!ports.sharing || !me) return;
      let since: number;
      do {
        again.delete(id);
        since = answered.get(id) ?? 0;
        try {
          const goal = readSharedGoal(await ports.sharing("goalRead", { goal: id }));
          if (user() !== me) return;
          if (since !== (answered.get(id) ?? 0)) continue;
          if (!team().shares[goal.share]) setTeam({ shares: { ...team().shares, [goal.share]: { canEdit: goal.canEdit } } });
          place(goal);
        } catch (error) {
          if (user() !== me) return;
          const share = find(id)?.share;
          if (off(error) && share) none(share);
          else if (reasonOf(error) === "goal_not_found") gone(id);
          // Anything else (offline): what was last read stays.
        }
      } while (again.has(id) || since !== (answered.get(id) ?? 0));
    })().finally(() => { reading.delete(id); });
    reading.set(id, read);
    return read;
  }

  const listing = new Set<string>(), listAgain = new Set<string>();
  /** Reads a team's list; hints that come meanwhile make one more read. */
  async function list(share: string) {
    if (listing.has(share)) { listAgain.add(share); return; }
    listing.add(share);
    try {
      do {
        listAgain.delete(share);
        await readList(share);
      } while (listAgain.has(share));
    } finally {
      listing.delete(share);
    }
  }

  async function readList(share: string) {
    const me = user();
    if (!ports.sharing || !me) return;
    listed.set(share, ports.now());
    try {
      const { goals, canEdit } = readSharedGoals(await ports.sharing("goalList", { share }));
      if (user() !== me) return;
      if (team().shares[share]?.canEdit !== canEdit) setTeam({ shares: { ...team().shares, [share]: { canEdit } } });
      for (const goal of goals) {
        if (goal.share !== share) continue;
        const known = team().reads[goal.id];
        if (!known?.whole) place(goal);
        else if (known.updatedAt !== goal.updatedAt) void open(goal.id);
      }
      for (const goal of get().goals.list) {
        if (goal.share !== share || goals.some((each) => each.id === goal.id)) continue;
        // Archived or gone. One that's open or kept in the file is asked about, to say which.
        if (viewing(goal.id) || ((kept.has(goal.id) || hasOwnParts(goal)) && !team().reads[goal.id]?.archived)) void open(goal.id);
        else if (!hasOwnParts(goal)) {
          kept.delete(goal.id);
          gone(goal.id);
          save();
        }
      }
    } catch (error) {
      if (user() === me && off(error)) none(share);
    }
  }

  /** A change won't be made: what shows goes back to the server's, and the person's words are offered back. */
  async function refuse(id: string, op: GoalOp, reason: string) {
    // What was changed after it, in the same task or note, was made on top of it.
    queues.set(id, (queues.get(id) ?? []).filter((each) => each !== op && each.key !== op.key));
    const back = op.action === "goalNoteSave" && op.expected === 0 ? find(id)?.notes.find((note) => note.id === op.key) : undefined;
    answered.set(id, (answered.get(id) ?? 0) + 1);
    await open(id);
    const read = team().reads[id] ?? null;
    setTeam({ refused: { ...team().refused, [id]: { words: refusalWords(reason, op, read, who), text: back ? null : op.words } } });
    if (read) place(read, back);
  }

  async function send(id: string) {
    if (sending.has(id) || !ports.sharing) return;
    const me = user();
    sending.add(id);
    try {
      for (let op = queues.get(id)?.[0]; op && me && user() === me; op = queues.get(id)?.[0]) {
        try {
          const read = readSharedGoal(await ports.sharing(op.action, { operation: op.operation, goal: id, expected: op.expected, ...op.body }));
          if (user() !== me) return;
          queues.set(id, (queues.get(id) ?? []).filter((each) => each !== op));
          // The person's next change to the same thing was made on this one.
          for (const each of queues.get(id) ?? []) if (each.key === op.key && each.expected === op.expected) each.expected += 1;
          answered.set(id, (answered.get(id) ?? 0) + 1);
          if (team().waiting[id]) setTeam({ waiting: without(team().waiting, id) });
          place(read);
        } catch (error) {
          if (user() !== me) return;
          const reason = reasonOf(error);
          if (worthRetry(reason)) {
            setTeam({ waiting: { ...team().waiting, [id]: failureOf(error).message } });
            return;
          }
          await refuse(id, op, reason);
          const share = find(id)?.share;
          if (reason === "goals_unavailable" && share) none(share);
        }
      }
    } finally {
      sending.delete(id);
    }
  }

  function queue(id: string, ops: readonly GoalOp[]) {
    queues.set(id, [...(queues.get(id) ?? []), ...ops.map((op) => ({ ...op, operation: ports.newID() }))]);
    if (team().refused[id]) setTeam({ refused: without(team().refused, id) });
    void send(id);
  }

  /** An edit of a shared goal, drawn as `after`; what the team has of it is sent. */
  function changed(before: Goal, edited: Goal) {
    const { list, team: { reads } } = get().goals;
    const read = reads[before.id];
    if (!read) return;
    const after = notYet(edited, read.share);
    const ops = goalOps(before, after, read, workOf(read.share));
    try {
      checkOutgoing(ops.map((op) => opTexts(op.body)).join("\n"));
    } catch {
      setTeam({ refused: { ...team().refused, [before.id]: { words: refusalWords("secret", null, null, who), text: ops.find((op) => op.words !== null)?.words ?? null } } });
      return;
    }
    patch({ list: list.map((goal) => (goal.id === after.id ? after : goal)) });
    save();
    if (ops.length) queue(after.id, ops);
  }

  /** A request started from a shared goal reaches the team a moment later: its task then follows it for the team too. */
  function link(read: SharedGoal) {
    const goal = find(read.id);
    if (!goal || !teamGoalOpen(team(), goal) || queues.get(read.id)?.length) return;
    const work = workOf(read.share);
    const due = new Set(goal.tasks.filter((task) => task.share !== read.share && work(task) && !linked.has(`${task.id} ${task.request}`)
      && read.tasks.some((each) => each.id === task.id && !each.work)).map((task) => task.id));
    if (!due.size) return;
    for (const task of goal.tasks) if (due.has(task.id)) linked.add(`${task.id} ${task.request}`);
    queue(read.id, goalOps({ ...goal, tasks: goal.tasks.map((task) => (due.has(task.id) ? { ...task, request: null, share: null } : task)) }, goal, read, work));
  }

  return {
    /** After `goals.json` was read: the shared goals it keeps. */
    loaded() { for (const goal of get().goals.list) if (goal.share) kept.add(goal.id); },
    kept: kept as ReadonlySet<string>,
    /** The person signed in, out or as someone else. */
    account() { user(); },
    /** With each work list: the teams' lists that are due, and changes that couldn't be sent. */
    refresh() {
      const me = user();
      if (!ports.sharing || !me) return;
      const { teamProjects, work, teamLive } = get();
      for (const share of liveShares(teamProjects, work.items)) {
        const stands = teamLive.live[share] || !team().shares[share] ? LIST_LIVE : LIST_POLL;
        if (ports.now() - (listed.get(share) ?? -Infinity) >= stands) void list(share);
      }
      for (const [id, ops] of queues) if (ops.length) void send(id);
      for (const read of Object.values(team().reads)) link(read);
    },
    open,
    /** A hint: a goal of this team changed. */
    hint(share: string, id: string) {
      if (!user() || (!team().shares[share] && !listed.has(share))) return;
      if (team().reads[id]?.whole || viewing(id)) void open(id);
      else void list(share);
    },
    changed,
    /** Says a change wasn't made because someone changed the same words meanwhile, with the person's own. */
    outdated(id: string, op: Pick<GoalOp, "key" | "what">, text: string | null) {
      setTeam({ refused: { ...team().refused, [id]: { words: refusalWords("stale_revision", op, team().reads[id] ?? null, who), text } } });
    },
    /** The person left a team's note without saving it: their words are offered back. */
    left(id: string, note: string, text: string) {
      setTeam({ refused: { ...team().refused, [id]: { words: `Your change to the note “${note}” wasn’t saved.`, text } } });
    },
    dismiss(id: string) { setTeam({ refused: without(team().refused, id) }); },
    retry: (id: string) => send(id),
    /** Gives up the changes that couldn't be sent. */
    discard(id: string) {
      queues.delete(id);
      setTeam({ waiting: without(team().waiting, id) });
      const read = team().reads[id];
      const mine = find(id)?.notes.filter((note) => !note.here && !read?.notes.some((each) => each.id === note.id)) ?? [];
      if (read) place(read);
      // Notes on their way stay this computer's.
      for (const note of mine) if (read) place(read, note);
    },
    /** For everyone in the team. */
    archive(id: string, archived: boolean) {
      const read = team().reads[id];
      if (!read) return;
      queue(id, [{ action: "goalArchive", key: id, expected: read.revision, body: { archived }, what: { kind: "goal", name: read.name }, words: null, apply: (goal) => goal }]);
    },
    /** The archived goals of the person's teams, the latest first. */
    async archived(): Promise<SharedGoal[]> {
      const { sharing } = ports, me = user();
      if (!sharing || !me) return [];
      const lists = await Promise.all(Object.keys(team().shares).map((share) => sharing("goalList", { share, archived: true }).then((answer) => readSharedGoals(answer).goals, () => [])));
      return user() === me ? lists.flat().sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)) : [];
    },
    /** Takes this computer's copy of a goal that isn't the person's to read any more out of the list. */
    forget(id: string) {
      kept.delete(id);
      gone(id);
      patch({ list: get().goals.list.filter((goal) => goal.id !== id) });
      save();
    },
    /** Shares a goal of this computer, with the notes the person chose; the others stay here. Sent again after a failure
     *  it is the same operation, so it is shared once. Answers why it isn't shared, or null. */
    async share(id: string, share: string, notes: ReadonlySet<string>, done: ReadonlySet<string>): Promise<string | null> {
      const goal = find(id), me = user();
      if (!goal || goal.share || !ports.sharing || !me) return "Sign in to share a goal.";
      const project = get().teamProjects.find((each) => each.share === share && !!goal.project && each.localProjectIds?.includes(goal.project))?.project ?? null;
      const body = shareBody(goal, share, project, notes, done, workOf(share));
      const key = `${id} ${share}`;
      const operation = shareOperations.get(key) ?? ports.newID();
      shareOperations.set(key, operation);
      try {
        checkOutgoing(opTexts(body));
        const read = readSharedGoal(await ports.sharing("goalSave", { operation, ...body }));
        if (user() !== me) return "You were signed out. Sign in again.";
        shareOperations.delete(key);
        kept.add(id);
        const { list } = get().goals;
        const late = find(id);
        patch({ list: list.map((each) => (each.id === id ? { ...notYet(each, share), share, notes: each.notes.map((note) => ({ ...note, here: true as const })) } : each)) });
        answered.set(id, (answered.get(id) ?? 0) + 1);
        place(read);
        // A request started from it while it was on its way.
        const added = late?.tasks.filter((task) => !goal.tasks.some((each) => each.id === task.id)) ?? [];
        const now = find(id);
        if (now && added.length) changed(now, { ...now, tasks: [...now.tasks, ...added] });
        return null;
      } catch (error) {
        const reason = reasonOf(error);
        if (off(error)) none(share);
        return worthRetry(reason) ? failureOf(error).message : refusalWords(reason, null, null, me).replace(/, so your change wasn’t saved\.$/u, ".");
      }
    },
  };
}
