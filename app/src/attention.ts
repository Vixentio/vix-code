// What needs the person, for the menu-bar item, the Dock badge and native notifications (design § 6.3, § 8.8).
// Pure, like the platform's ChatNotificationRule: state in, a report and the notices to send out. The rule:
//   - Only "needs you" (a question, a plan to approve, a host ask, a rewind or publish blocker) and "finished" (ready
//     for review, or failed) for requests the person started or drives: their own requests here, and a teammate's
//     request only while it waits on this computer's person (an ask, or a hosted run's question or blocker).
//   - One notice per request: a later event for the same request replaces the earlier one (Rust keys it by id).
//   - Nothing the first time an item is seen (launch, a restored list), nothing while the window shows that item,
//     and nothing while the person turned notifications off (seen anyway, so turning them on never sends a backlog).
//   - The words are fixed and the title is the only outside text; Rust bounds it again (src-tauri/src/tray.rs).
//   - A bot on this computer that wrote a new message: "<Name> has an update" (its name only, never what it wrote).
//     A bot's run never counts as running or as an agent at work: it is read-only and changes nothing, so quitting
//     loses no work (the engine stops it, and its schedule runs it again), and Quit doesn't ask about it.
//   - A request on another Mac over ssh (remote/attention.ts) follows the same rule. It's named by an id made here, never
//     by its thread's, and its words name the machine. A connection that ended while an agent worked there is told once.
//   - A request the person muted (model/follow.ts) says nothing when it's ready for review; a teammate's request they
//     follow says when it's ready for review, failed or done.

import { hostedFinished, type HostedQuestion, type HostedRun, type HostRequest } from "./model/host.ts";
import { coordinatorActive } from "./model/coordinator.ts";
import { openQuestions, type Thread } from "./model/thread.ts";
import { laneStage, needsYouItems, visiblePublication, type Request } from "./model/request.ts";
import { finishOf, making } from "./model/finish.ts";
import type { LocalBot } from "./model/localBots.ts";
import type { Ship } from "./model/shipIt.ts";
import { followedEvent, followedWork, isMuted, workOfRequest, type Levels } from "./model/follow.ts";
import type { WorkItem } from "./model/work.ts";
import { requestTitle } from "./ui/selectors.ts";

export type AttentionKind = "request" | "ask" | "hosted" | "bot" | "work" | "remote";
export type NoticeEvent = "needsYou" | "needsReview" | "failed" | "botUpdate" | "update" | "away";

export interface Signal {
  kind: AttentionKind;
  id: string;
  title: string;
  needsYou: boolean;
  /** An agent works on it (here or in the cloud) and it doesn't need the person. */
  running: boolean;
  /** Agents on this computer that quitting would stop. */
  localAgents: number;
  /** What a notice would say now, or null while there's nothing to say. */
  event: NoticeEvent | null;
  /** Changes whenever a new event happens on the item (another question, another failure). */
  signature: string;
  /** The person muted this request: a finished change says nothing. Questions and failures still do. */
  quiet?: boolean;
}

export interface AttentionInput {
  order: readonly string[];
  requests: Readonly<Record<string, Request>>;
  /** Lanes whose rewind is blocked (checkpointStore's error), by thread id. */
  rewindBlocked?: (thread: string) => boolean;
  host?: { incoming: readonly HostRequest[]; tasks: readonly HostedRun[]; questions: readonly HostedQuestion[] } | null;
  /** Keep it moving, by pull request address: a stop needs the person, and so does going on after a restart. */
  ships?: Readonly<Record<string, Ship>>;
  /** Bots on this computer (engine `botsV1`). */
  bots?: readonly LocalBot[];
  /** The team's requests and which of them the person follows or muted (model/follow.ts). */
  work?: readonly WorkItem[];
  levels?: Levels;
  /** Requests on other Macs over ssh (remote/attention.ts). */
  remote?: readonly Signal[];
}

const URGENT = new Set(["clarification", "requestPlanApproval", "permission", "baseConflict", "cloudFiles", "lanePlanApproval", "reviewOnWeb"]);

export const keyOf = (signal: Pick<Signal, "kind" | "id">) => `${signal.kind}:${signal.id}`;

function signature(event: NoticeEvent | null, ids: string[]) {
  return event ? `${event}:${[...ids].sort().join(",")}` : "";
}

export function requestSignal(request: Request, rewindBlocked: (thread: string) => boolean = () => false,
  ships: readonly Ship[] = []): Signal {
  // One that is being tried again by itself has neither failed nor finished.
  const again = request.lanes.some((lane) => lane.thread?.again);
  const items = needsYouItems(request).filter((item) => item.kind !== "failed" || !request.lanes.some((lane) => lane.threadId === item.threadId && lane.thread?.again));
  const urgent = items.filter((item) => URGENT.has(item.kind)).map((item) => item.id);
  if (visiblePublication(request)?.status === "blocked") urgent.push(`${request.id}:publish`);
  const finish = finishOf(request);
  if (finish?.phase === "needsYou" && !request.publication && !again) urgent.push(`${request.id}:finish:${finish.of}`);
  for (const lane of request.lanes) if (lane.started && rewindBlocked(lane.threadId)) urgent.push(`${lane.threadId}:rewind`);
  for (const ship of ships) {
    if (ship.request === request.id && (ship.phase === "stopped" || ship.phase === "paused")) urgent.push(`${ship.url}:${ship.phase}:${ship.rounds}`);
  }
  const stages = request.lanes.map((lane) => laneStage(lane, request.lanes));
  // A coordinator at work is Claude Code running on this computer, whatever its lanes are doing.
  const coordinating = coordinatorActive(request);
  const working = coordinating || stages.some((stage) => stage === "running") || making(request.finish);
  // A lane that hasn't started yet but will (or the planner still at work) means the request isn't finished.
  const unfinished = working || again || request.phase === "planning" || stages.some((stage) => stage === "waiting" || stage === "ready");
  // A fork waiting for its first message has no agent on this computer yet, and a plan waiting for approval is kept as it
  // is: quitting stops nothing of them.
  const atRest = (thread: Thread | null) => !!thread && ((thread.forkWaiting && !thread.task) || (thread.task?.attention === "planApproval" && !openQuestions(thread).length));
  const localAgents = request.cloud ? 0 : request.lanes.filter((lane, i) =>
    lane.started && !lane.cloud && !atRest(lane.thread) && (stages[i] === "running" || stages[i] === "needs-you")).length
    + (coordinating ? 1 : 0);
  const failed = items.filter((item) => item.kind === "failed").map((item) => item.id);
  const review = items.filter((item) => item.kind === "review").map((item) => item.id);

  let event: NoticeEvent | null = null;
  let ids: string[] = [];
  if (urgent.length) [event, ids] = ["needsYou", urgent];
  else if (!unfinished && failed.length) [event, ids] = ["failed", failed];
  else if (!unfinished && review.length) [event, ids] = ["needsReview", review];
  return {
    kind: "request",
    id: request.id,
    title: requestTitle(request),
    needsYou: urgent.length > 0,
    running: working && !urgent.length,
    localAgents,
    event,
    signature: signature(event, ids),
  };
}

export function askSignal(ask: HostRequest): Signal {
  return {
    kind: "ask", id: ask.id, title: ask.title || "A teammate’s request", needsYou: true, running: false, localAgents: 0,
    event: "needsYou", signature: signature("needsYou", [ask.id]),
  };
}

/** A teammate's request running here: it needs this computer's person only for a question or a publish blocker. */
export function hostedSignal(task: HostedRun, questions: readonly HostedQuestion[]): Signal {
  const ended = hostedFinished(task);
  const asked = questions.filter((question) => question.task === task.id).map((question) => question.id);
  if (!ended && (task.attention === "permission" || task.attention === "planApproval")) asked.push(`${task.id}:${task.attention}`);
  if (task.publishHoldup) asked.push(`${task.id}:publish:${task.publishHoldup}`);
  const needsYou = asked.length > 0;
  return {
    kind: "hosted", id: task.id, title: task.title || "A teammate’s request", needsYou, running: !ended && !needsYou,
    localAgents: ended ? 0 : 1, event: needsYou ? "needsYou" : null, signature: signature(needsYou ? "needsYou" : null, asked),
  };
}

/** A bot on this computer: a notice when it wrote a message the person hasn't read; never running, never needing you. */
export function botSignal(bot: LocalBot): Signal {
  const update = bot.unread > 0 && bot.lastOutcome === "message" && bot.lastRunAt !== null;
  return {
    kind: "bot", id: bot.id, title: bot.name, needsYou: false, running: false, localAgents: 0,
    event: update ? "botUpdate" : null, signature: update ? `botUpdate:${bot.lastRunAt}` : "",
  };
}

/** A teammate's request the person follows: a notice when it's ready for review, fails or is done; never "needs you". */
export function followedSignal(item: WorkItem): Signal {
  const event = followedEvent(item.state);
  return {
    kind: "work", id: item.id, title: item.title, needsYou: false, running: false, localAgents: 0,
    event, signature: event ? `${event}:${item.stateChangedAt || item.state}` : "",
  };
}

export interface Attention {
  signals: Signal[];
  running: number;
  needsYou: number;
  localAgents: number;
}

/** Every item, newest request first, then host asks and hosted runs; counts are of items, not agents. */
export function attention({ order, requests, rewindBlocked, host, bots, ships, work, levels, remote }: AttentionInput): Attention {
  const signals: Signal[] = [];
  for (const id of order) {
    const request = requests[id];
    if (!request) continue;
    const signal = requestSignal(request, rewindBlocked, Object.values(ships ?? {}));
    signals.push(isMuted(levels, workOfRequest(request)) ? { ...signal, quiet: true } : signal);
  }
  for (const ask of host?.incoming ?? []) signals.push(askSignal(ask));
  for (const task of host?.tasks ?? []) signals.push(hostedSignal(task, host?.questions ?? []));
  signals.push(...(remote ?? []));
  for (const bot of bots ?? []) signals.push(botSignal(bot));
  if (work && levels) {
    const known = new Set([...Object.values(requests).map(workOfRequest), ...(host?.tasks ?? []).map((task) => task.work?.toLowerCase())].filter((id): id is string => !!id));
    for (const item of followedWork(work, levels, known)) signals.push(followedSignal(item));
  }
  return {
    signals,
    running: signals.filter((signal) => signal.running).length,
    needsYou: signals.filter((signal) => signal.needsYou).length,
    localAgents: signals.reduce((sum, signal) => sum + signal.localAgents, 0),
  };
}

export const TRAY_ITEMS = 8;

export interface TrayReport {
  running: number;
  needsYou: number;
  localAgents: number;
  items: { kind: AttentionKind; id: string; title: string; needsYou: boolean }[];
  /** null when hosting isn't offered here. */
  hosting: boolean | null;
  /** Each agent's own limits, a line a window, as the agents reported them. */
  limits: string[];
  /** A file edited here isn't saved. */
  unsaved: boolean;
}

/** What the tray shows: what needs you first, then what's running, at most eight. */
export function trayReport(summary: Attention, hosting: boolean | null, limits: readonly string[] = [], unsaved = false): TrayReport {
  const listed = [...summary.signals.filter((s) => s.needsYou), ...summary.signals.filter((s) => s.running)];
  return {
    running: summary.running,
    needsYou: summary.needsYou,
    localAgents: summary.localAgents,
    items: listed.slice(0, TRAY_ITEMS).map(({ kind, id, title, needsYou }) => ({ kind, id, title, needsYou })),
    hosting,
    limits: limits.slice(0, TRAY_ITEMS),
    unsaved,
  };
}

export interface Notice {
  kind: AttentionKind;
  id: string;
  title: string;
  event: NoticeEvent;
}

export interface NoticeContext {
  enabled: boolean;
  /** Keys (`keyOf`) of what the focused window shows right now. */
  looking: ReadonlySet<string>;
}

/** Signatures already seen, by key; null before the first look. */
export type Seen = Readonly<Record<string, string>>;

/** Whether a muted request keeps this to itself: a finished change does; a question or a failure never. */
export const hushed = (signal: Signal) => !!signal.quiet && signal.event === "needsReview";

export function decideNotices(previous: Seen | null, signals: readonly Signal[], context: NoticeContext): { notices: Notice[]; seen: Seen } {
  const seen: Record<string, string> = {};
  const notices: Notice[] = [];
  for (const signal of signals) {
    const key = keyOf(signal);
    seen[key] = signal.signature;
    if (!previous || !(key in previous) || !signal.event || previous[key] === signal.signature) continue;
    if (!context.enabled || context.looking.has(key) || hushed(signal)) continue;
    // A later event replaces an earlier one for the same item, so one per item is enough.
    if (notices.length < TRAY_ITEMS) notices.push({ kind: signal.kind, id: signal.id, title: signal.title, event: signal.event });
  }
  return { notices, seen };
}

/** The words Rust puts around the title (src-tauri/src/notify.rs `text`), for the preview's list. */
export function noticeText(notice: Pick<Notice, "title" | "event">): string {
  switch (notice.event) {
    case "needsYou": return `${notice.title} needs you`;
    case "needsReview": return `${notice.title} is ready for review`;
    case "failed": return `${notice.title} failed`;
    case "botUpdate": case "update": return `${notice.title} has an update`;
    case "away": return `${notice.title}: the connection ended`;
  }
}
