// What a goal's page shows, read from the goal and from what the window holds now (docs/goals.md): each task's request,
// its state and place, what waits on whom, results to keep and files two lanes both change. Nothing is guessed: a wait
// names a person only when the request, its assignment or the computer it was sent to does.

import { findingKey, findingSettled, goalRequests, goalState, progressWords, type Goal, type GoalState, type GoalTask } from "../model/goals.ts";
import { requestOpen } from "../model/computers.ts";
import { coordinatorActive } from "../model/coordinator.ts";
import { filesWords, laneOverlaps, type OverlapLine } from "../model/overlaps.ts";
import type { PullSnapshot } from "../model/pullStatus.ts";
import { laneAgent, summariseRequest, type Request } from "../model/request.ts";
import { isRunning } from "../model/thread.ts";
import { workStateWord, type StateWord } from "../model/words.ts";
import type { WorkItem } from "../model/work.ts";
import type { State } from "../store.ts";
import { requestColumn, WORK_COLUMNS } from "./board.ts";
import { HOST, inboxItems, laneHost, laneRow, requestTitle, type InboxItem } from "./selectors.ts";
import { pullRequestRows, type TaskRow } from "./taskRows.ts";

type Read = Pick<State, "order" | "requests" | "projects" | "environments" | "host" | "moves" | "work" | "account" | "assigned" | "teamInbox" | "hostGuidance" | "inboxDone" | "computers">;

export interface GoalRow {
  task: GoalTask;
  state: GoalState;
  /** The request's own state word, or null for a task without one. */
  word: StateWord | null;
  /** The person set the state by hand though the task has a request. */
  byHand: boolean;
  request: Request | null;
  item: WorkItem | null;
  /** It points at a request neither this computer nor the team's list holds. */
  missing: boolean;
  agents: string[];
  /** Where it runs: this computer, the cloud, a teammate's; null when it isn't known. */
  where: string | null;
  pull: TaskRow | null;
  checks: StateWord | null;
  /** The request's lanes when it has several, as a coordinator's does. */
  lanes: { key: string; request: string; thread: string; name: string; word: StateWord; agent: string }[];
}

const teamItem = (state: Read, task: Pick<GoalTask, "request" | "share">) =>
  (state.account?.signedIn ? state.work.items.find((item) => item.id === task.request && (!task.share || item.share === task.share)) : undefined) ?? null;

/** The pull requests of the goal's requests on this computer, one row each. */
export function goalPulls(goal: Goal, state: Read, statuses: PullSnapshot["statuses"]): TaskRow[] {
  return pullRequestRows(goalRequests(goal).flatMap((id) => state.requests[id] ?? []), [], state.account?.userId ?? null, statuses);
}
const pullOwner = (row: TaskRow) => row.key.split(":")[1]!;

/** The computers a team request was asked of, newest first: what its open page read, or this page's one look. */
const asksOf = (state: Read, id: string) => state.computers.requests[id]?.list ?? [];

export function goalRows(goal: Goal, state: Read, pulls: readonly TaskRow[]): GoalRow[] {
  // Several tasks can be one coordinator's: its lanes show once, under the first.
  const laned = new Set<string>();
  return goal.tasks.map((task): GoalRow => {
    const none = { task, word: null, byHand: false, request: null, item: null, missing: false, agents: [], where: null, pull: null, checks: null, lanes: [] };
    // A hidden task's state isn't known; `goalProgress` leaves it out.
    if (!task.request) return { ...none, state: task.set ?? "todo" };
    const byHand = task.set !== null;
    const request = state.requests[task.request];
    if (request) {
      const pull = pulls.find((row) => pullOwner(row) === request.id) ?? null;
      const column = requestColumn(request, pull ?? undefined);
      const real = summariseRequest(request).state;
      const several = (request.lanes.length > 1 || !!request.coordinator) && !laned.has(request.id);
      laned.add(request.id);
      const settled = pull && (column === "review" || column === "done" || pull.words?.needsYou);
      return {
        ...none, state: task.set ?? goalState(column, request.phase === "cancelled"), byHand, request, item: teamItem(state, task), pull,
        word: settled ? pull.words?.conflict ?? pull.state : real,
        checks: pull?.words?.checks[0] ?? null,
        agents: [...new Set(request.lanes.length ? request.lanes.map(laneAgent) : [request.agent ?? "claudeCode"])],
        where: request.lanes[0] ? laneHost(request, request.lanes[0]) : request.cloud ? "Cloud" : HOST,
        lanes: several ? request.lanes.map((lane) => ({
          key: lane.threadId, request: request.id, thread: lane.threadId, name: lane.name, word: laneRow(request, lane).status, agent: laneAgent(lane),
        })) : [],
      };
    }
    const item = teamItem(state, task);
    if (!item) return { ...none, state: task.set ?? "todo", byHand, missing: true };
    const asked = asksOf(state, item.id)[0];
    return {
      ...none, item, byHand, state: task.set ?? goalState(WORK_COLUMNS[item.state] ?? "working", item.state === "cancelled"),
      // Whoever it waits on is said under Waiting on; "Needs you" would name the person reading.
      word: item.state === "needs_input" ? { word: "Needs an answer", tone: "needs-you" } : workStateWord(item.state), where: asked?.label || null,
    };
  });
}

/** "4 of 7 done", over the tasks this person can see, and how many they can't. */
export function goalProgress(rows: readonly GoalRow[]): { words: string; done: boolean; hidden: number } {
  const seen = rows.filter((row) => !row.task.hidden), hidden = rows.length - seen.length;
  return { hidden, done: seen.length > 0 && !hidden && seen.every((row) => row.state === "done"), words: seen.length || !hidden ? progressWords(seen.map((row) => row.state)) : "" };
}

export interface GoalWait {
  key: string;
  /** "You", a teammate's name, or null: nobody yet. */
  who: string | null;
  title: string;
  asked: string;
  action: string;
  /** What one press does. */
  does: string;
  /** How the press is taken: as Needs you takes it, or by opening something. */
  target: { kind: "inbox"; item: InboxItem } | { kind: "work"; item: WorkItem } | { kind: "request"; id: string } | { kind: "pull"; url: string; request: string };
}

const DOES: Record<InboxItem["action"], string> = {
  Allow: "Lets the agent do this once",
  "Open plan": "Opens the plan, to start it or change it",
  Review: "Opens the change, to read and publish it",
  Accept: "Takes it, so it goes on",
  "Review move": "Opens the move, to allow or refuse it",
  Open: "Opens the request",
  Deliver: "Passes the message to the agent",
  Withdraw: "Takes your handover back",
};
const doesOf = (item: InboxItem) => item.action !== "Open" ? DOES[item.action]
  : item.target.kind === "pull" ? "Opens the pull request, to go on or turn it off" : item.group === "questions" ? "Opens the request, where you answer" : item.group === "stopped" ? "Opens the request, to send it on or start again" : DOES.Open;

const targetWork = (item: InboxItem): string | null =>
  item.target.kind === "request" || item.target.kind === "pull" ? item.target.request : "work" in item.target ? item.target.work : null;

/** What a team request waits for, when it waits for a person. */
const WAITS: Record<string, string> = {
  needs_input: "The agent asked something", changes_requested: "Someone asked for changes", failed: "The run failed", needs_review: "Finished, waiting for a review",
};

export function goalWaits(goal: Goal, state: Read, rows: readonly GoalRow[], pulls: readonly TaskRow[]): GoalWait[] {
  const ids = new Set(goalRequests(goal));
  const me = state.account?.signedIn ? state.account.userId : null;
  const found: GoalWait[] = [];
  const said = new Set<string>();
  const work = new Map(rows.flatMap((row) => (row.item ? [[row.item.id, row.item] as const] : [])));
  for (const item of inboxItems(state)) {
    const id = targetWork(item);
    if (!id || !ids.has(id)) continue;
    const shared = work.get(id);
    // Someone else was given the next step of a finished change: it waits on them, below.
    if (item.group === "reviews" && shared?.nextActionOwner && shared.nextActionOwnerId !== me) continue;
    const sent = item.target.kind === "handover" && item.target.side === "sent" ? item.target.id : null;
    const to = sent ? state.teamInbox.handovers.sent.find((each) => each.id === sent)?.recipientName || null : "You";
    said.add(id);
    found.push({ key: item.id, who: to, title: item.title, asked: item.asked, action: item.action, does: doesOf(item), target: { kind: "inbox", item } });
  }
  for (const item of work.values()) {
    if (said.has(item.id)) continue;
    const waiting = asksOf(state, item.id).find(requestOpen);
    if (waiting) {
      said.add(item.id);
      found.push({ key: `ask:${waiting.id}`, who: waiting.own ? "You" : waiting.person || null, title: item.title, asked: `${waiting.label} hasn’t accepted it yet`,
        action: "Open", does: waiting.own ? "Opens the request" : "Opens the request, to ask another computer or take it back", target: { kind: "work", item } });
      continue;
    }
    const why = WAITS[item.state];
    if (!why && !(item.nextAction && item.nextActionOwner && WORK_COLUMNS[item.state] !== "done")) continue;
    said.add(item.id);
    const who = item.nextActionOwnerId && item.nextActionOwnerId === me ? "You" : item.nextActionOwner || null;
    found.push({ key: `work:${item.id}`, who, title: item.title, asked: item.nextAction || why!, target: { kind: "work", item },
      ...(who ? { action: "Open", does: "Opens the request" } : { action: "Assign", does: "Opens the request, where you choose who does it" }) });
  }
  for (const pull of pulls) {
    const id = pullOwner(pull), { words, live } = pull;
    if (!live || !words || !pull.url || said.has(id) || live.state === "merged" || live.state === "closed") continue;
    const target = { kind: "pull" as const, url: pull.url, request: id };
    if (words.needsYou) {
      const why = words.conflict?.word ?? words.checks.find((word) => word.tone === "failed")?.word ?? words.review?.word ?? "Needs you";
      found.push({ key: pull.key, who: "You", title: pull.title, asked: `Pull request #${pull.number}: ${why.toLowerCase()}`, action: "Open", does: "Opens the pull request", target });
    } else if (live.state === "open" && live.review === "waiting") {
      found.push({ key: pull.key, who: "A reviewer", title: pull.title, asked: `Pull request #${pull.number} waits for a review on GitHub`, action: "Open", does: "Opens the pull request", target });
    }
  }
  // The person's own first: that is what they can act on.
  return found.sort((a, b) => Number(b.who === "You") - Number(a.who === "You"));
}

export interface GoalFinding { key: string; request: string; item: string; title: string; text: string }

/** Finished requests' last words, to keep as findings: offered, never saved on their own. */
export function goalFindings(goal: Goal, requests: State["requests"]): GoalFinding[] {
  return goalRequests(goal).flatMap((id): GoalFinding[] => {
    const request = requests[id];
    if (!request) return [];
    const { coordinator } = request;
    const offers = coordinator
      ? coordinatorActive(request) || !coordinator.end?.succeeded || !coordinator.end.summary ? [] : [{ item: "summary", text: coordinator.end.summary }]
      : request.lanes.flatMap(({ thread }) => {
        if (!thread || isRunning(thread) || !["complete", "needsReview"].includes(thread.task?.status ?? "")) return [];
        const last = thread.items.findLast((item) => item.kind === "agent");
        return last?.kind === "agent" && last.text.trim() ? [{ item: last.id, text: last.text }] : [];
      });
    return offers.filter(({ item }) => !findingSettled(goal, id, item)).map(({ item, text }) => ({ key: findingKey(id, item), request: id, item, title: requestTitle(request), text }));
  });
}

export interface GoalOverlap { key: string; words: string; paths: string; open: OverlapLine["open"] }

/** Files two of the goal's lanes both change, each pair once. */
export function goalOverlaps(goal: Goal, requests: State["requests"]): GoalOverlap[] {
  const mine = Object.fromEntries(goalRequests(goal).flatMap((id) => (requests[id] ? [[id, requests[id]!] as const] : [])));
  const found = new Map<string, GoalOverlap>();
  for (const request of Object.values(mine)) {
    for (const lane of request.lanes) {
      for (const line of laneOverlaps(mine, lane.threadId, requestTitle)) {
        const key = [...line.keys].sort().join("\n");
        if (found.has(key)) continue;
        const { path, rest } = filesWords(line);
        const name = request.lanes.length > 1 ? `${requestTitle(request)}, ${lane.name}` : requestTitle(request);
        found.set(key, { key, words: `“${name}” and ${line.who} change the same files`, paths: [path, rest].filter(Boolean).join(" "), open: line.open });
      }
    }
  }
  return [...found.values()];
}

/** The other tasks an agent starting for `mine` hears about. */
export function contextTasks(rows: readonly GoalRow[], mine: readonly string[]): { text: string; state: GoalState }[] {
  return rows.filter((row) => !row.task.hidden && !mine.includes(row.task.id)).map((row) => ({ text: row.task.text, state: row.state }));
}
