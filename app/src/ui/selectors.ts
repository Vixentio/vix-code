import { pinnedFirst } from "../model/workspaces.ts";
import type { GlyphKind } from "@vixentio/ui";

import { agentKindOf, agentName, DEFAULT_AGENT, type AgentKind } from "../model/agents.ts";
import { cloudCost, formatVix, modelLabel } from "../model/cloud.ts";
import { CLOUD_HOLDS } from "../model/cloudWatch.ts";
import { REVIEW_ON_WEB } from "../model/cloudWords.ts";
import { firstLine } from "../model/markdown.ts";
import { hostedFinished, type HostedRun } from "../model/host.ts";
import { pendingGuidance } from "../model/hostGuidance.ts";
import { assignedAs, assignedToMe } from "../model/assign.ts";
import { nightReport, whyWords, withFacts } from "../model/night.ts";
import { nightFacts } from "../model/nightFacts.ts";
import { resetWords } from "../model/laneOptions.ts";
import { messagePreview, messageRoute } from "../model/agentMessages.ts";
import { handoverWords } from "../model/handovers.ts";
import { finishedWithoutChanges, isRunning, type ChatItem, type Thread } from "../model/thread.ts";
import { instructionTitle, laneStage, laneStateWord, needsYouItems, summariseRequest, type Lane, type Request } from "../model/request.ts";
import { folds } from "../model/glance.ts";
import { isMuted } from "../model/follow.ts";
import { groupOf, projectSections, type ProjectGroup } from "../model/projectGroups.ts";
import { FINISHED, taskStatusWord, THIS_HOST, type StateWord } from "../model/words.ts";
import { delivered } from "../model/pushOnly.ts";
import type { State } from "../store.ts";

export const HOST = THIS_HOST.name;
export const CLOUD_HOST = "Cloud";
export const AGENT = "Claude Code";

/** A cloud run's backend id (`claude-code`, `opencode`, …) by its product's name (the agent table), else as written. */
export function agentNameFor(backend: string | null | undefined): string {
  if (!backend) return AGENT;
  const kind = agentKindOf(backend);
  return kind ? agentName(kind) : backend.slice(0, 32);
}

export function hostedModelLabel(run: HostedRun): string | null {
  return run.model ? modelLabel(run.model) : null;
}

export function showHostedTreeAgent(run: HostedRun): boolean {
  return run.backend !== DEFAULT_AGENT;
}

export interface LaneFacts {
  agent: string;
  /** The agent the lane runs on, for its mark (null: a cloud agent Vix Code has no mark for). */
  agentKind: AgentKind | null;
  host: string;
  title: string;
  model: string | null;
  cost?: string;
  status: StateWord;
  active: boolean;
  hasDiff: boolean;
  started: number;
  ended: number | null;
}

export function laneFacts(thread: Thread): LaneFacts {
  const { task, items, stopping, cloud } = thread;
  // A rejected start has only a failure notice. A question can arrive before its task update.
  const failedStart = !task && items.some((item) => item.kind === "notice" && item.tone === "failed");
  const active = !failedStart && !cloud?.ended && isRunning(thread);
  const finished = finishedWithoutChanges(thread);
  let status: StateWord;
  if (stopping) status = { word: "Stopping", tone: "waiting" };
  else if (failedStart) status = taskStatusWord("failed");
  else if (active && items.some((item) => item.kind === "question" && !item.resolved)) {
    status = taskStatusWord("", "permission");
  } else if (task && (task.state === "interrupted" || task.state === "cancelled")) {
    // Stopped mid-turn (the engine restarted, or the person stopped it): stopped, whatever review it offers.
    status = taskStatusWord("stopped");
  } else if (finished) status = FINISHED;
  else if (task) status = taskStatusWord(task.status, task.attention);
  else if (thread.startCancelled) status = taskStatusWord("stopped");
  else status = { word: "Starting", tone: "running" };

  const cost = cloud ? cloudCost(cloud) : null;
  return {
    agent: cloud ? agentNameFor(cloud.backend) : agentName(thread.agent ?? DEFAULT_AGENT),
    agentKind: cloud ? agentKindOf(cloud.backend) : thread.agent ?? DEFAULT_AGENT,
    host: cloud ? CLOUD_HOST : HOST,
    title: task?.title?.trim() || thread.instruction,
    model: task?.model?.trim() ? modelLabel(task.model.trim()) : null,
    ...(cost ? { cost } : {}),
    status,
    active,
    hasDiff: cloud || finished ? false : (task?.files ?? 0) > 0 || thread.written.length > 0,
    // While the agent works, the time since this turn began; otherwise, as before, the lane's whole time.
    started: active ? thread.turnStartedAt ?? thread.createdAt : thread.createdAt,
    ended: active || task?.attention === "planApproval" ? null : thread.updatedAt,
  };
}

/**
 * A lane's Stop and its words. While the agent works: Stop. While a cloud result waits for approval: Stop ends the run
 * and nothing is published (`cloud_run_stop`; the server keeps the change for a continuation when it can, so this
 * doesn't say it's discarded). Null when there is nothing to stop.
 */
export function stopControl(thread: Thread): string | null {
  if (laneFacts(thread).active) return "Stop";
  const cloud = thread.cloud;
  return cloud && !cloud.ended && CLOUD_HOLDS.includes(thread.task?.attention ?? "") ? "Stop without publishing" : null;
}

/**
 * A clock runs only while the lane's agent is working: never the lane total (which includes idle time),
 * nor while it waits for the person. The tree row and the lane's own header both use this.
 */
export function laneClock(facts: LaneFacts, gone = false): LaneFacts | null {
  return !gone && facts.active && facts.status.tone === "running" ? facts : null;
}

export function requestRowFacts(request: Request) {
  const lane = request.lanes.length === 1 && !request.coordinator ? request.lanes[0] : null;
  if (!lane?.thread || delivered(request.publication)) return null;
  const facts = laneFacts(lane.thread);
  const agent = facts.agentKind === DEFAULT_AGENT ? null : facts.agent;
  const clock = laneClock(facts, !!lane.gone);
  return agent || clock ? { agent, agentKind: agent ? facts.agentKind : null, clock } : null;
}

export function elapsed({ started, ended }: Pick<LaneFacts, "started" | "ended">, now: number) {
  const seconds = Math.max(0, Math.floor(((ended ?? now) - started) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A restored lane the engine no longer has (its copy or task is gone). */
export const GONE = { word: `No longer on ${THIS_HOST.inSentence}`, tone: "draft" } as const;

export function laneRow(request: Request, lane: Lane) {
  const facts = lane.thread && laneFacts(lane.thread);
  const status = lane.gone ? GONE : facts?.status ?? laneStateWord(lane, request.lanes);
  const steps = lane.thread?.items.reduce((n, item) => n + Number(item.kind === "tool"), 0) ?? 0;
  const latest = lane.thread?.items.findLast((item) => item.kind === "tool" || item.kind === "agent");
  const waiting = request.lanes.filter((other) => lane.dependsOnLaneIds.includes(other.id) &&
    !["done", "review"].includes(laneStage(other, request.lanes)));
  let step = lane.brief;
  if (lane.baseConflict) step = "Earlier changes conflict";
  else if (waiting.length && !lane.started && !lane.cancelled) step = "Waits for " + waiting.map((other) => other.name).join(", ");
  else if (latest?.kind === "agent") step = firstLine(latest.text) || latest.text;
  else if (latest?.kind === "tool") step = latest.summary;
  return { facts, status, step, code: latest?.kind === "tool", steps };
}

export function requestTitle(request: Request) {
  // The person's words keep their casing; the engine's task title is only for a lane whose words weren't saved.
  return request.title || instructionTitle(request.instruction) || request.lanes[0]?.thread?.task?.title?.trim() || "Untitled request";
}

/**
 * Navigation and the inbox use the same order as the tree, including lanes without a thread yet. This computer's
 * projects come in the person's groups (model/projectGroups.ts): `sections` are the tree's headings (a group with its
 * projects, or a project on its own) and `folders` the same projects in that order. Team projects keep their own
 * grouping by team (`cloudFolders`).
 */
export function requestTree({ order, requests, projects, environments, projectGroups = [] }: Pick<State, "order" | "requests" | "projects"> & Partial<Pick<State, "environments" | "projectGroups">>) {
  type Group = { id: string; name: string; root?: string; teamTitle?: string; requests: Request[] };
  const localGroups = new Map<string, Group>();
  const cloudGroups = new Map<string, Group>();
  for (const section of projectSections(projects, projectGroups)) {
    for (const { id, name, root } of section.projects) localGroups.set(id, { id, name, root, requests: [] });
  }
  for (const id of order) {
    const request = requests[id];
    // Archived requests live in Settings › Workspaces until restored.
    if (!request || request.archived) continue;
    const { projectId, projectName, cloud } = request;
    if (cloud) {
      const key = `${cloud.share}:${projectId}`;
      const group = cloudGroups.get(key) ?? { id: key, name: projectName, teamTitle: cloud.teamTitle, requests: [] };
      group.requests.push(request);
      cloudGroups.set(key, group);
    } else {
      const group = localGroups.get(projectId) ?? { id: projectId, name: projectName, requests: [] };
      group.requests.push(request);
      localGroups.set(projectId, group);
    }
  }
  // Pinned requests lead their project, each part in the person's order (model/workspaces.ts).
  for (const group of [...localGroups.values(), ...cloudGroups.values()]) group.requests = pinnedFirst(group.requests);
  const folders = [...localGroups.values()];
  const cloudFolders = [...cloudGroups.values()];
  // The headings: each group once, with its projects' folders in the order above (Map keeps it); others on their own.
  const sections: { group: ProjectGroup | null; folders: Group[]; count: number }[] = [];
  const bySection = new Map<string, (typeof sections)[number]>();
  for (const folder of folders) {
    const group = groupOf(projectGroups, folder.id);
    const known = group && projects.some((project) => project.id === folder.id);
    const section = known ? bySection.get(group.id) : undefined;
    if (section) { section.folders.push(folder); section.count += folder.requests.length; continue; }
    const next = { group: known ? group : null, folders: [folder], count: folder.requests.length };
    if (known) bySection.set(group.id, next);
    sections.push(next);
  }
  type Row = { id: string; thread: string | null; pending: boolean };
  const toRows = (groups: Group[]) =>
    groups.flatMap((folder) => folder.requests.flatMap((request): Row[] => {
      const pending = new Set(needsYouItems(request).map((item) => item.threadId));
      for (const prompt of environments?.prompts ?? []) {
        if (prompt.request === request.id) pending.add(prompt.thread ?? null);
      }
      if (!request.lanes.length) return [{ id: request.id, thread: null, pending: pending.has(null) || request.phase === "failed" }];
      const rows = request.lanes.map((lane): Row => ({ id: request.id, thread: lane.threadId, pending: pending.has(lane.threadId) }));
      if (pending.has(null)) rows.unshift({ id: request.id, thread: null, pending: true });
      return rows;
    }));
  const rows = [...toRows(folders), ...toRows(cloudFolders)];
  return { folders, cloudFolders, sections, rows, needsYou: rows.filter((row) => row.pending) };
}

/** How many of a project's other requests show besides its live ones: the most recent. */
export const RECENT_SHOWN = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The states a request is live in: its agents work (or are queued to), it asks the person something (a question, a
 *  plan, a permission) or it waits for review. Done, stopped and failed ones are finished for now. */
const LIVE_TONES = new Set(["running", "waiting", "needs-you", "review"]);
/** A lane keeps its request live while it works, asks or waits for review, whatever the request's own word says (a
 *  failed lane beside working ones, or a published request whose agent works again). */
const LIVE_LANE_TONES = new Set(["running", "needs-you", "review"]);

/** Whether a project in the tree always shows this request: it's live, or it asks the person to trust a project file
 *  (`asks`, an environment prompt). */
export function liveRequest(request: Request, asks = false): boolean {
  return asks || LIVE_TONES.has(summariseRequest(request).state.tone)
    || request.lanes.some((lane) => LIVE_LANE_TONES.has(laneStateWord(lane, request.lanes).tone));
}

/**
 * A project's requests as the tree shows them: every live one, and the `RECENT_SHOWN` most recent others (by when they
 * last changed). The rest fold behind one "n more" row: always a published request with nothing left to do, and done,
 * stopped or failed ones that last changed more than a day ago. The selected request always shows, in its own place,
 * without taking a recent one's. Both lists keep the project's order. The head's count stays the whole project's.
 */
export function projectRows(requests: readonly Request[], { now, selected = null, asks }:
  { now: number; selected?: string | null; asks?: ReadonlySet<string> }): { shown: Request[]; folded: Request[] } {
  const keep = new Set<string>();
  const others: Request[] = [];
  for (const request of requests) {
    if (request.pinned || liveRequest(request, asks?.has(request.id))) { keep.add(request.id); continue; }
    if (folds(request)) continue;
    const { tone } = summariseRequest(request).state;
    if ((tone === "done" || tone === "failed") && now - request.updatedAt > DAY_MS) continue;
    others.push(request);
  }
  // The most recent first; equal times keep the project's order (a stable sort), so rows don't trade places.
  for (const request of [...others].sort((x, y) => y.updatedAt - x.updatedAt).slice(0, RECENT_SHOWN)) keep.add(request.id);
  if (selected) keep.add(selected);
  const shown: Request[] = [], folded: Request[] = [];
  for (const request of requests) (keep.has(request.id) ? shown : folded).push(request);
  return { shown, folded };
}

/** The folded rows' head as it reads: "4 more", and "Show fewer" while open. */
export function moreRowWords(count: number, open: boolean): string {
  return open ? "Show fewer" : `${count} more`;
}

/** The same head as a reader hears it, the count in words: "4 more requests". */
export function moreRowName(count: number, open: boolean): string {
  return open ? "Show fewer requests" : `${count} more ${count === 1 ? "request" : "requests"}`;
}

export type Tool = Extract<ChatItem, { kind: "tool" }>;

export function toolOutcome(tool: Tool, active: boolean) {
  if (tool.allowed === false) return "Denied";
  if (tool.succeeded === false) return "Failed";
  if (tool.succeeded) return "Done";
  return active ? "Running" : "No result";
}

export function eventRows(items: ChatItem[]) {
  const rows: (ChatItem | { kind: "reads"; id: string; tools: Tool[] })[] = [];
  for (const item of items) {
    const last = rows.at(-1);
    if (item.kind === "tool" && /^Read\b/i.test(item.summary)) {
      if (last?.kind === "reads") last.tools.push(item);
      else rows.push({ kind: "reads", id: item.id, tools: [item] });
    } else rows.push(item);
  }
  return rows;
}

/** The Needs you page's groups, in the order the page lists them. */
export const INBOX_GROUPS = [
  { id: "assigned", label: "Assigned to you" },
  { id: "night", label: "Night shift" },
  { id: "handovers", label: "Handovers" },
  { id: "questions", label: "Questions" },
  { id: "plans", label: "Plans" },
  { id: "reviews", label: "Reviews" },
  { id: "stopped", label: "Stopped" },
  { id: "host", label: `Requests for ${THIS_HOST.inSentence}` },
  { id: "messages", label: "Held agent messages" },
] as const;

export type InboxGroup = (typeof INBOX_GROUPS)[number]["id"];

export type InboxTarget =
  | { kind: "request"; request: string; thread: string | null; review?: boolean }
  | { kind: "hosted"; task: string }
  /** A teammate's guidance for a run this computer hosts, waiting for the person as its driver. */
  | { kind: "guidance"; task: string; work: string; instruction: string }
  | { kind: "incoming"; id: string }
  /** Keep it moving stopped, or waits to go on after a restart (shipStore.ts). */
  | { kind: "pull"; url: string; request: string }
  | { kind: "move"; task: string }
  /** A team request assigned to the person (model/assign.ts); `fresh` while its notification is unread. */
  | { kind: "shared"; work: string; share: string; fresh: boolean }
  /** A handover of a team request: handed to the person (`waiting`) or sent by them (`sent`). */
  | { kind: "handover"; id: string; side: "waiting" | "sent"; work: string; share: string | null }
  /** The night shift's report, or its queue waiting for Continue (nightStore.ts). */
  | { kind: "night"; paused: boolean }
  /** An agent's message to a run of the person's request, held for their Deliver or Discard. */
  | { kind: "message"; id: string; work: string | null; share: string | null }
  /** A request on another Mac over ssh, by the id this window made for its notices, never by its thread (remote/attention.ts). */
  | { kind: "remote"; notice: string };

export interface InboxItem {
  id: string;
  group: InboxGroup;
  title: string;
  project: string;
  /** What is asked, in one line. */
  asked: string;
  /** The one action the row takes. */
  action: "Allow" | "Open plan" | "Review" | "Accept" | "Review move" | "Open" | "Deliver" | "Withdraw";
  /** The second answer D gives from the page, beside a question's Deny: Discard a held message, Decline a handover or
   * a teammate's guidance. */
  deny?: "Discard" | "Decline";
  target: InboxTarget;
  /** A local permission question A and D answer from the page. */
  question?: string;
  /** The action can't be taken from the row yet (a hosting ask still missing its details). */
  blocked?: boolean;
  /** When the ask came, as the model dates it (its lane's last change), for the row's age; none for this Mac's asks. */
  at?: number;
}

/** The team request an ask is about, by its work's id; null for this computer's own. */
export function targetWork(target: InboxTarget, live: { tasks: readonly { id: string; work: string }[]; incoming: readonly { id: string; work: string }[] }): string | null {
  if ("work" in target) return target.work;
  if (target.kind === "hosted" || target.kind === "move") return live.tasks.find((run) => run.id === target.task)?.work ?? null;
  return target.kind === "incoming" ? live.incoming.find((ask) => ask.id === target.id)?.work ?? null : null;
}

/** A Needs you row's glyph, by its kind of ask: a question, a plan to approve (not started yet), a change to review, a
 * stop, and this Mac's asks (a teammate's ask waits on the person; a hosted run's question asks them). */
export function inboxGlyph(item: Pick<InboxItem, "group" | "target">): GlyphKind {
  switch (item.group) {
    case "night": return item.target.kind === "night" && item.target.paused ? "needs-you" : "review";
    case "questions": return "needs-you";
    case "plans": return "draft";
    case "reviews": return "review";
    case "stopped": return "failed";
    case "host": return item.target.kind === "hosted" || item.target.kind === "guidance" ? "needs-you" : "waiting";
    case "assigned": return item.target.kind === "shared" && item.target.fresh ? "needs-you" : "waiting";
    case "handovers": return item.target.kind === "handover" && item.target.side === "waiting" ? "needs-you" : "waiting";
    case "messages": return "needs-you";
  }
}

type InboxState = Pick<State, "order" | "requests" | "projects" | "environments" | "host" | "moves">
  & Partial<Pick<State, "inboxDone" | "projectGroups" | "assigned" | "teamInbox" | "hostGuidance" | "ships" | "night" | "follows">>
  & { work?: Pick<State["work"], "items">; account?: State["account"]; remote?: readonly InboxItem[] };

/**
 * "Assigned to you": the team's requests whose next step or outcome is the person's (the work list), newest first, and
 * any unread "assigned to you" notification whose request the list doesn't hold yet. An unread one reads as new.
 */
export function assignedItems(state: Pick<InboxState, "work" | "account" | "assigned">): InboxItem[] {
  const me = state.account?.signedIn ? state.account.userId : null;
  const notes = state.assigned ?? [];
  const listed = assignedToMe(state.work?.items ?? [], me);
  const rows: InboxItem[] = listed.map((item) => {
    const note = notes.find((n) => n.work === item.id);
    const role = assignedAs(item, me).toLowerCase();
    return {
      id: `assigned:${item.id}`, group: "assigned", title: item.title, project: item.projectName,
      asked: note ? `${note.actor || "A teammate"} gave you the ${role}` : `The ${role} is yours`,
      action: "Open", target: { kind: "shared", work: item.id, share: item.share, fresh: !!note },
      ...(Date.parse(item.updatedAt) ? { at: Date.parse(item.updatedAt) } : {}),
    };
  });
  for (const note of notes) {
    if (listed.some((item) => item.id === note.work) || rows.some((row) => row.id === `assigned:${note.work}`)) continue;
    rows.push({
      id: `assigned:${note.work}`, group: "assigned", title: note.title || "Team request", project: "",
      asked: `${note.actor || "A teammate"} assigned this to you`, action: "Open",
      target: { kind: "shared", work: note.work, share: note.share, fresh: true },
      ...(Date.parse(note.createdAt) ? { at: Date.parse(note.createdAt) } : {}),
    });
  }
  return rows;
}

/**
 * What a team asks beside its requests: handovers handed to the person (Accept or Decline) and the ones they sent (still
 * waiting: Withdraw), and agents' messages held for their decision (Deliver or Discard). Newest first in each.
 */
export function teamInboxItems(state: Pick<InboxState, "teamInbox">): InboxItem[] {
  const inbox = state.teamInbox;
  if (!inbox) return [];
  const rows: InboxItem[] = [];
  for (const side of ["waiting", "sent"] as const) {
    for (const h of inbox.handovers[side]) {
      rows.push({
        id: `handover:${h.id}`, group: "handovers", title: h.workTitle || "Team request", project: "",
        asked: handoverWords(h, side),
        action: side === "waiting" ? "Accept" : "Withdraw", ...(side === "waiting" ? { deny: "Decline" as const } : {}),
        target: { kind: "handover", id: h.id, side, work: h.work, share: h.share },
        ...(h.status !== "proposed" && side === "waiting" ? { blocked: true } : {}),
        ...(h.status === "accepted" ? { blocked: true } : {}),
        ...(h.at !== null ? { at: h.at } : {}),
      });
    }
  }
  for (const m of inbox.held) {
    rows.push({
      id: `message:${m.id}`, group: "messages", title: m.to.workTitle || m.to.name || "Team request", project: m.to.projectName,
      asked: `${messageRoute(m)}: ${messagePreview(m.body, 120)}`, action: "Deliver", deny: "Discard",
      target: { kind: "message", id: m.id, work: m.to.work, share: m.share },
      ...(m.at !== null ? { at: m.at } : {}),
    });
  }
  return rows;
}

/** The night shift, once: its queue while it waits for Continue, and its report until the person has read it. */
function nightItems(state: Pick<InboxState, "night" | "requests" | "environments">): InboxItem[] {
  const night = state.night?.night;
  if (!night || (night.phase !== "paused" && (night.phase !== "done" || night.read))) return [];
  const paused = night.phase === "paused";
  const at = night.endedAt ?? night.seenAt ?? undefined;
  const words = nightReport(withFacts(night, nightFacts(state, night), at ?? 0), at ?? 0).words;
  return [{ id: `night:${night.id}`, group: "night", title: paused ? "The night shift stopped before its end" : "The night shift is over", project: "",
    asked: paused ? `${whyWords(night, resetWords(at ?? 0, Date.now()), THIS_HOST.name)} Continue it, or end it.` : words, action: "Open", target: { kind: "night", paused }, at }];
}

/**
 * Everything that waits on the person, one entry per thing asked: the sidebar's count is this list's length and the
 * Needs you page lists it, so the two never disagree. Requests come in the tree's order, then this Mac's asks.
 */
export function inboxItems(state: InboxState): InboxItem[] {
  const items: InboxItem[] = [...nightItems(state)];
  const { folders, cloudFolders } = requestTree(state);
  for (const request of [...folders, ...cloudFolders].flatMap((folder) => folder.requests)) {
    const title = requestTitle(request);
    const project = request.projectName;
    const several = request.lanes.length > 1;
    const lanePrefix = (name: string | null) => (several && name ? `${name}: ` : "");
    const open = (thread: string | null, review?: boolean): InboxTarget =>
      ({ kind: "request", request: request.id, thread, ...(review ? { review } : {}) });
    for (const item of needsYouItems(request)) {
      const base = { id: item.id, title, project, at: item.createdAt };
      switch (item.kind) {
        case "permission": {
          const cloud = !!request.lanes.find((lane) => lane.threadId === item.threadId)?.thread?.cloud;
          items.push({ ...base, group: "questions", asked: lanePrefix(item.laneName) + item.summary,
            action: cloud ? "Open" : "Allow", target: open(item.threadId), ...(cloud ? {} : { question: item.questionId }) });
          break;
        }
        case "clarification":
          items.push({ ...base, group: "questions", asked: item.summary, action: "Open", target: open(null) });
          break;
        case "requestPlanApproval":
          items.push({ ...base, group: "plans", action: "Open plan", target: open(null),
            asked: `Plan ready: ${item.agentCount} ${request.acrossPlan ? "part" : "agent"}${item.agentCount === 1 ? "" : "s"}` });
          break;
        case "reviewOnWeb":
          items.push({ ...base, group: "reviews", asked: lanePrefix(item.laneName) + REVIEW_ON_WEB.asked, action: "Open", target: open(item.threadId) });
          break;
        case "lanePlanApproval":
          items.push({ ...base, group: "plans", asked: lanePrefix(item.laneName) + "Plan ready", action: "Open plan", target: open(item.threadId) });
          break;
        case "review":
          items.push({ ...base, group: "reviews", action: "Review", target: open(item.threadId, true),
            asked: lanePrefix(item.laneName) + `Finished: ${item.files} ${item.files === 1 ? "file" : "files"} to review` });
          break;
        case "failed":
          items.push({ ...base, group: "stopped", asked: lanePrefix(item.laneName) + item.summary, action: "Open", target: open(item.threadId) });
          break;
        case "cloudFiles":
          items.push({ ...base, group: "stopped", asked: item.summary, action: "Open", target: open(null) });
          break;
        case "baseConflict":
          items.push({ ...base, group: "stopped", asked: lanePrefix(item.laneName) + item.summary, action: "Open", target: open(item.threadId) });
          break;
      }
    }
    for (const prompt of state.environments.prompts) {
      if (prompt.request !== request.id) continue;
      items.push({ id: `${request.id}:trust:${prompt.thread ?? ""}`, group: "questions", title, project,
        asked: "Trust this project file?", action: "Open", target: open(prompt.thread ?? null) });
    }
    for (const ship of Object.values(state.ships ?? {})) {
      if (ship.request !== request.id || (ship.phase !== "stopped" && ship.phase !== "paused")) continue;
      items.push({ id: `ship:${ship.url}:${ship.phase}:${ship.rounds}`, group: "stopped", title, project,
        asked: `Pull request #${ship.url.split("/").at(-1)}: ${ship.words}`, action: "Open", target: { kind: "pull", url: ship.url, request: ship.request } });
    }
    if (!request.lanes.length && request.phase === "failed") {
      items.push({ id: `${request.id}:failed`, group: "stopped", title, project, at: request.updatedAt,
        asked: request.planError?.message || "The request couldn’t start", action: "Open", target: open(null) });
    }
  }

  const { incoming, tasks, questions } = state.host.live;
  for (const ask of state.moves.asks) {
    const run = tasks.find((task) => task.id === ask.task);
    items.push({ id: `move:${ask.id}`, group: "host", title: run?.title || "Hosted run", project: run?.project ?? "",
      asked: `${ask.author || "A teammate"} asks to move this lane to the cloud`, action: "Review move", target: { kind: "move", task: ask.task } });
  }
  for (const ask of incoming) {
    const missing = !ask.mode || !ask.asker || !ask.title || !ask.project;
    items.push({ id: `incoming:${ask.id}`, group: "host", title: ask.title || `Request for ${THIS_HOST.inSentence}`, project: ask.project,
      asked: `${ask.asker || "A teammate"} asks ${THIS_HOST.inSentence} to run` + (ask.mode ? ` in ${ask.mode}` : ""),
      // A request to run without asking is never accepted from the row: it opens its card, where the mode is in view.
      action: ask.modeId === "bypassPermissions" ? "Open" : "Accept", target: { kind: "incoming", id: ask.id },
      ...(missing ? { blocked: true } : {}) });
  }
  const guided = new Set<string>();
  for (const task of tasks) {
    const question = questions.find((q) => q.task === task.id);
    // A teammate's guidance waiting for the person as the request's driver: Accept or Decline from the row.
    const run = task.run || state.hostGuidance?.runs[task.id] || "";
    const handBack = state.hostGuidance?.questions[task.work]?.[run];
    // The store reads a run's guidance while it works, through review, and on a done run while some still waits.
    const steering = task.work ? state.hostGuidance?.steering[task.work] : undefined;
    for (const guidance of steering ? pendingGuidance({ ...task, run }, steering) : []) {
      if (!guidance.canDecide || guided.has(guidance.id)) continue;
      guided.add(guidance.id);
      items.push({ id: `guidance:${guidance.id}`, group: "host", title: task.title || "Hosted run", project: task.project,
        asked: `${guidance.author || "A teammate"} suggests: ${messagePreview(guidance.body, 120)}`,
        // A finished run takes words only in its next run: the row opens the card that says so before accepting.
        action: hostedFinished(task) ? "Open" : "Accept", deny: "Decline",
        target: { kind: "guidance", task: task.id, work: task.work, instruction: guidance.id } });
    }
    if (!question && !handBack?.open && !task.publishHoldup && !task.answerFailed && task.status?.tone !== "needs-you") {
      // A teammate's run that finished with a change: its result is reviewed on the team's request.
      if (task.status?.tone === "review") {
        items.push({ id: `hosted-review:${task.id}`, group: "reviews", title: task.title || "Hosted run", project: task.project,
          asked: `From ${task.asker || "a teammate"}: ` + (task.files ? `${task.files} ${task.files === 1 ? "file" : "files"} changed` : "No files changed"),
          action: "Open", target: { kind: "hosted", task: task.id } });
      }
      continue;
    }
    items.push({ id: `hosted:${task.id}`, group: "host", title: task.title || "Hosted run", project: task.project,
      asked: question?.summary || (handBack?.open ? messagePreview(handBack.note, 120) || "Needs an answer" : null) ||
        (task.answerFailed ? "This Mac couldn’t apply the decision" : null) ||
        (task.publishHoldup ? "Publish held up" : task.status?.word ?? "Needs you"),
      action: "Open", target: { kind: "hosted", task: task.id } });
  }
  items.push(...(state.remote ?? []));
  items.push(...assignedItems(state));
  items.push(...teamInboxItems(state));
  // What the person marked done this session (`e` on Needs you) leaves the list, and so the count.
  const done = new Set(state.inboxDone ?? []);
  return items.filter((item) => !done.has(item.id) && !isMuted(state.follows?.levels, newsOf(item, state)));
}

/** The team request a row is only news of, so muting it takes the row away; null for everything that waits for this
 *  person's own answer. News: owning an outcome while someone else has the next step, and a handover the person sent. */
function newsOf(item: InboxItem, state: InboxState): string | null {
  const { target } = item;
  if (target.kind === "handover") return target.side === "sent" ? target.work : null;
  if (target.kind !== "shared" || target.fresh) return null;
  const work = state.work?.items.find((each) => each.id === target.work);
  return work && work.nextActionOwnerId !== state.account?.userId ? work.id : null;
}

/**
 * The Needs you page's current row: the one the person chose while it's still listed. When it leaves (answered,
 * accepted), the row that took its place: the next one still listed in the page's last order (`previous`, ids),
 * or the one above it when it was last. Else the first; none when empty.
 */
export function inboxCurrentId(ordered: readonly Pick<InboxItem, "id">[], chosen: string | null,
  previous: readonly string[] = []): string | null {
  if (!ordered.length) return null;
  if (chosen && ordered.some((item) => item.id === chosen)) return chosen;
  const at = chosen ? previous.indexOf(chosen) : -1;
  if (at >= 0) {
    const listed = new Set(ordered.map((item) => item.id));
    const next = previous.slice(at + 1).find((id) => listed.has(id))
      ?? previous.slice(0, at).reverse().find((id) => listed.has(id));
    if (next) return next;
  }
  return ordered[0]!.id;
}

/**
 * Whether the row that took the current row's place takes focus: only when the current row left and focus was on
 * the list, or was lost to the page with the removed row (`listHadFocus`: the list held focus last). A text field
 * or another control keeps it.
 */
export function inboxRefocus({ currentLeft, focus, listHadFocus }:
  { currentLeft: boolean; focus: "list" | "body" | "elsewhere"; listHadFocus: boolean }): boolean {
  if (!currentLeft) return false;
  return focus === "list" || (focus === "body" && listHadFocus);
}

/**
 * Whether the Needs you page moves focus to its current row: once, when it first has rows (on opening, or when its
 * rows arrive after), so the keys work at once. Never from a text field the person is typing in, and never again
 * after that first time: a refreshed list keeps the person's place.
 */
export function inboxArrivalFocus({ decided, hasRows, typing }: { decided: boolean; hasRows: boolean; typing: boolean }) {
  if (decided) return "leave";
  if (!hasRows) return "wait";
  return typing ? "leave" : "focus";
}

/** How many of these requests' agents are working now: the "N active" beside a host in the tree. */
export function activeAgents(requests: readonly Request[]): number {
  return requests.reduce((sum, request) => sum + summariseRequest(request).counts.running, 0);
}

/** Where a lane runs, by name: the plan row's host column. */
export function laneHost(request: Request, lane: Lane): string {
  return request.cloud || lane.cloud ? CLOUD_HOST : HOST;
}

/** What a lane has cost so far, for the plan row's last column: the Vix a cloud run reported, "Local" for a run on this
 *  computer (paid by the person's own agent sign-in), nothing for a cloud run that hasn't reported yet. */
export function laneSpend(request: Request, lane: Lane): string | null {
  if (!request.cloud && !lane.cloud) return "Local";
  const cost = lane.thread?.cloud?.costMilli;
  return cost === undefined || cost === null ? null : formatVix(cost);
}

/** What the "You" line's avatar is drawn from: the signed-in person's name where a team read gave one, else their
 *  email's name part (its first letter is the initial). Null without an account (used without one, or signed out). */
export function selfFaceName(
  account: { signedIn: boolean; userId: string | null; email: string | null } | null,
  members: readonly { user: string; name: string }[] = [],
): string | null {
  if (!account?.signedIn) return null;
  const named = account.userId ? members.find((member) => member.user === account.userId)?.name.trim() : undefined;
  if (named) return named;
  const local = account.email?.split("@")[0]?.trim();
  return local ? local : null;
}

/** A message's time as the author line shows it: the clock time today ("14:02"), and the day too before today, in the
 *  person's own locale and time zone. */
export function clockTime(at: number, now: number, locale?: string): string {
  const when = new Date(at);
  const time = when.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
  if (when.toDateString() === new Date(now).toDateString()) return time;
  return `${when.toLocaleDateString(locale, { month: "short", day: "numeric" })}, ${time}`;
}

/** The lane's branch as its header words it: the branch its change was pushed to, else "from main", the project's
 *  branch its copy was made from. Nothing is committed there: an agent's change gets its own branch at Publish. */
export function laneBranch(request: Request, lane: Lane): string | null {
  if (lane.cloud || request.cloud || lane.thread?.cloud) return null;
  const pushed = delivered(request.publication)?.branch?.trim();
  if (pushed && lane.writes && lane.thread?.task?.files) return pushed;
  const base = lane.gone ? null : lane.thread?.branch ?? null;
  return base ? `from ${base}` : null;
}

/** Branches that are a repository's default by convention; a copy made from one says nothing worth a line. */
const DEFAULT_BRANCHES = new Set(["main", "master", "trunk"]);

/**
 * The branch a request's card names on its second line: the branch its change was pushed to, or the branch its copy
 * was made from when that isn't the default one. None for "from main": every request would carry it.
 */
export function treeBranch(request: Request): string | null {
  for (const lane of request.lanes) {
    const branch = laneBranch(request, lane);
    if (!branch) continue;
    const base = branch.startsWith("from ") ? branch.slice(5) : null;
    if (base === null || !DEFAULT_BRANCHES.has(base)) return branch;
  }
  return null;
}

export function toolDuration(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

/** Which of the plan's optional columns any of its rows fills: the running clock and the spend. A column no row fills is
 *  left out for the whole plan, so the agents' latest words get its room and the columns never differ between rows. */
export function planColumns(request: Request): { clock: boolean; spend: boolean } {
  let clock = false;
  let spend = false;
  for (const lane of request.lanes) {
    if (!clock && lane.thread && laneClock(laneFacts(lane.thread), !!lane.gone)) clock = true;
    if (!spend && laneSpend(request, lane) !== null) spend = true;
  }
  return { clock, spend };
}

/** A cloud request's spend against its caps, for the title bar ("34.2 of 650 Vix"): the sum of what its runs reported
 *  against the sum of their caps. Null for a request on this computer, or before any cloud run has a cap or a cost. */
export function requestSpend(request: Request): string | null {
  if (!request.cloud) return null;
  let cost: number | null = null;
  let cap: number | null = null;
  for (const lane of request.lanes) {
    const run = lane.thread?.cloud;
    const laneCost = run?.costMilli ?? null;
    const laneCap = run?.capMilli ?? lane.cloud?.capMilli ?? null;
    if (laneCost !== null) cost = (cost ?? 0) + laneCost;
    if (laneCap !== null) cap = (cap ?? 0) + laneCap;
  }
  return cloudCost({ costMilli: cost, capMilli: cap });
}

/** Split's right column for a plan (design language, "Panes and tabs"): the worker you follow, and below it the next
 * one that needs you or else works (needs you first, then the plan's order). A lane the person closed stays closed; a
 * gone, cancelled or unstarted lane is never the second pane. Empty when the followed lane isn't in the request. */
export function splitPanes(
  lanes: readonly Pick<Lane, "threadId" | "thread" | "gone" | "cancelled">[],
  followed: string | undefined,
  closed: readonly string[] = [],
): string[] {
  const first = lanes.find((lane) => lane.threadId === followed);
  if (!first) return [];
  let next: { id: string; rank: number } | null = null;
  for (const lane of lanes) {
    if (lane === first || lane.gone || lane.cancelled || !lane.thread || closed.includes(lane.threadId)) continue;
    const facts = laneFacts(lane.thread);
    const rank = facts.status.tone === "needs-you" ? 0 : facts.active ? 1 : -1;
    if (rank >= 0 && (!next || rank < next.rank)) next = { id: lane.threadId, rank };
  }
  return next ? [first.threadId, next.id] : [first.threadId];
}

/** A pane tab's turning ring: the agent works. One waiting for the person, or held by a pause, says so with its
 * state, not a ring. */
export function laneWorking(facts: Pick<LaneFacts, "active" | "status">, paused = false): boolean {
  return facts.active && !paused && facts.status.tone !== "needs-you";
}

/** The project New request opens in: a bot's suggestion names one, else the folder last clicked in the sidebar (or chosen
 *  in the composer), else the first; null without a project here. */
export function composerStart({ projects, requestPrefill, composerProject }: Pick<State, "projects" | "requestPrefill" | "composerProject">): string | null {
  const wanted = requestPrefill?.project ?? composerProject?.id;
  return (projects.find((project) => project.id === wanted) ?? projects[0])?.id ?? null;
}
