// A local thread's state, built only from the engine's notifications (docs/plans/2026-12-17-vix-code-design.md
// § 10.3 in the app repository). Pure: the store applies notifications here and React reads the result.
// Everything that arrives is bounded by the engine and treated as plain text (never HTML).

import { agentKindOf, DEFAULT_AGENT, type AgentKind } from "./agents.ts";
import { agentWords } from "./agentWords.ts";
import { toolLine } from "./toolLine.ts";
import { turnOver, withDetail, workReport, workReported, workDecided, workFinished, type BackgroundWork, type TodoList } from "./agentWork.ts";
import { parseResult, withResult } from "./toolResults.ts";

export interface Plan {
  /** The plan as it is now (`plansV2`): approving it says which one was read. Absent from an older engine. */
  id?: string;
  goals: string[];
  changes: { description: string; files: string[] }[];
  /** What it asks before it starts; each says what happens without an answer. */
  questions: string[];
  /** What it runs to check its work, and what it keeps or minds. */
  checks: string[];
  notes: string[];
  /** Why it doesn't go on by itself. */
  blocker?: string;
}

export interface TaskInfo {
  at?: number;
  task: string;
  title: string | null;
  state: string;
  status: string;
  attention: string | null;
  isDraft: boolean;
  /** `resetsAt`: a usage limit's reset when the agent said it (ms; `agentProfilesV1`). */
  failure: { code: string; message: string; resetsAt?: number } | null;
  files: number;
  added: number;
  removed: number;
  model: string | null;
  plan: Plan | null;
  /** The agent the task recorded (engine 1.9); null or absent from older engines. */
  agent?: AgentKind | null;
}

/** Who wrote a message to a lane when it wasn't the person: a coordinator, Vix Code itself (`app`: what keeps a pull
 *  request from merging, a conflict to resolve, a picture to take), or another agent of the request by its name. */
export type Sender = "coordinator" | "app" | { agent: string } | { routed: string };

/** A saved sender, checked; undefined for the person's own words. */
export function savedSender(value: unknown): Sender | undefined {
  if (value === "coordinator" || value === "app") return value;
  const routed = value && typeof value === "object" ? (value as { routed?: unknown }).routed : undefined;
  if (typeof routed === "string" && routed) return { routed: routed.slice(0, 64) };
  const agent = value && typeof value === "object" ? (value as { agent?: unknown }).agent : undefined;
  return typeof agent === "string" && agent.trim() ? { agent: agent.trim().slice(0, 80) } : undefined;
}

export type ChatItem = { at?: number } & (
  /** The person's message, with what was attached to it (model/attachments.ts; absent: none). `from`: words a coordinator
   *  (model/coordinator.ts) sent the lane, shown as from it rather than from the person. */
  | { kind: "you"; id: string; text: string; attachments?: import("./attachments.ts").Attachment[]; from?: Sender;
      /** The engine didn't take it, so no turn follows from it. */
      refused?: true }
  | { kind: "agent"; id: string; text: string }
  /** `subagent`: the call that started the subagent whose step this is (model/agentWork.ts). Absent: the agent's own.
   *  `result`: what the call did, while the window is open (model/toolResults.ts); never saved. */
  | { kind: "tool"; id: string; summary: string; allowed?: boolean; reason?: string; succeeded?: boolean; durationMs?: number; subagent?: string; result?: import("./toolResults.ts").ToolResult }
  | { kind: "question"; id: string; summary: string; reason: string; offersAlwaysAllow: boolean; resolved: boolean;
      /** The agent was stopped with it open: it closed without an answer. */
      unanswered?: true }
  | { kind: "notice"; id: string; tone: "failed" | "info"; text: string }
  /** Where a turn ended and the engine recorded its checkpoint (`thread.checkpoints`); its details live in the store. */
  | { kind: "turn"; id: string; thread: string; number: number }
);

export interface Thread {
  branch?: string;
  cloud?: import("./cloudWatch.ts").CloudState;
  cloudError?: string | null;
  watchError?: string | null;
  id: string;
  projectId: string;
  projectName: string;
  instruction: string;
  createdAt: number;
  updatedAt: number;
  /** When the agent last started working again after it had stopped (a follow-up's turn). Absent: since createdAt. */
  turnStartedAt?: number;
  /** When the last one ended, on this window's clock. */
  turnEndedAt?: number;
  task: TaskInfo | null;
  items: ChatItem[];
  /** Files the agent wrote, newest last, and when it last wrote one. */
  written: string[];
  wroteAt?: number;
  /** Set while Stop is on its way. */
  stopping: boolean;
  /** Its run failed and the engine was asked to take it up again: nobody is called for the failure until it answers. */
  again?: true;
  /** The agent this lane runs on (chosen at start, then as the engine recorded it). Absent: Claude Code. */
  agent?: AgentKind;
  /** The lane's model and options as the person last chose them (`laneOptionsV1`). Absent: the defaults. */
  choice?: import("./laneOptions.ts").LaneChoice;
  /** The sign-in the lane runs on (`agentProfilesV1`). Absent: the person's usual one. */
  profile?: string;
  /** A fork that waits for its first message (engine `forkV1`): no task, no turns and no diff until it's sent. */
  forkWaiting?: boolean;
  /** A start the person cancelled while its copy was made or its setup ran: the engine made no lane, so nothing runs
   *  in it and it reads stopped (store.ts › startCancelled). Absent: not cancelled. */
  startCancelled?: boolean;
  /** How many earlier items of a long lane are on disk only (src-tauri/src/lane_history.rs), read back a page at a
   *  time when the person scrolls up. They come right after the request, its first item. Absent: none. */
  earlier?: number;
  /** The agent's to-do list as it last wrote it (engine `toolDetailV1`, model/agentWork.ts). Absent: none. */
  todos?: TodoList;
  /** Subagents and background commands it started, oldest first (model/agentWork.ts). Absent: none. */
  background?: BackgroundWork[];
  /** The person's agent is reading the finished work once more for the team's memory (model/teamContext.ts). It never
   *  outlives the engine. Absent: not running. */
  memoryPass?: true;
  /** Its agent is summarising the conversation to make room (model/summarise.ts); what's sent waits in the queue. It
   *  never outlives the engine. Absent: not running. */
  summarising?: true;
  /** Set while its copy is being made (model/workspaces.ts); dropped when the start answers and on restore. */
  creating?: import("./workspaces.ts").Creating;
  /** A start whose setup failed: the last lines it wrote, as the engine redacted them (never saved past a restart). */
  setupLog?: string[];
}

type Params = Record<string, unknown>;

const text = (value: unknown, limit = 20_000): string => (typeof value === "string" ? value.slice(0, limit) : "");

/**
 * A new item's id. Counting the items isn't enough by itself: a long lane is saved with its newest items only
 * (restore.rs), so after a restart the count repeats, and two rows with one id share a key on screen. `earlier` (the
 * lane's items on disk only) counts too, so a new id never repeats one that comes back when the person scrolls up.
 */
export function itemID(thread: string, kind: "you" | "agent" | "notice", items: readonly { id: string }[], earlier = 0): string {
  let n = items.length + earlier;
  while (items.some((item) => item.id === `${thread}:${kind}:${n}`)) n += 1;
  return `${thread}:${kind}:${n}`;
}
/** An id as the app keys it: UUIDs in their canonical lowercase form, whatever case they arrive in. */
export const idOf = (value: unknown): string => text(value, 64).toLowerCase();
const optionalText = (value: unknown): string | null => (typeof value === "string" ? value : null);
const number = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** Optional wire metadata stays absent on older engines and invalid saved records. */
export function timestamp(at: unknown): { at?: number } {
  return typeof at === "number" && Number.isSafeInteger(at) && at >= 0 && at <= 8.64e15 ? { at } : {};
}

export function duration(durationMs: unknown): { durationMs?: number } {
  return typeof durationMs === "number" && Number.isSafeInteger(durationMs) && durationMs >= 0 ? { durationMs } : {};
}

export function copyBranch(branch: unknown): { branch?: string } {
  return typeof branch === "string" && branch.length > 0 && branch.length <= 1024 && !/[\s\x00-\x1f\x7f]/u.test(branch)
    ? { branch } : {};
}

export function newThread(id: string, projectId: string, projectName: string, instruction: string, now: number, agent?: AgentKind,
  attachments?: import("./attachments.ts").Attachment[]): Thread {
  return {
    id, projectId, projectName, instruction, createdAt: now, updatedAt: now, task: null,
    items: [{ kind: "you", id: `${id}:you:0`, text: instruction, ...(attachments?.length ? { attachments } : {}) }], written: [], stopping: false,
    ...(agent && agent !== DEFAULT_AGENT ? { agent } : {}),
  };
}

function plan(value: unknown): Plan | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Params;
  const lines = (value: unknown) => (Array.isArray(value) ? value.map((line) => agentWords(line)).filter(Boolean) : []);
  const id = text(raw.id, 128), blocker = agentWords(raw.blocker);
  const changes = Array.isArray(raw.changes)
    ? raw.changes.map((c) => {
        const change = (c ?? {}) as Params;
        return { description: agentWords(change.description), files: Array.isArray(change.files) ? change.files.map((f) => text(f, 1024)) : [] };
      })
    : [];
  return { ...(id ? { id } : {}), goals: lines(raw.goals), changes, questions: lines(raw.questions), checks: lines(raw.checks), notes: lines(raw.notes), ...(blocker ? { blocker } : {}) };
}

const resetOf = (value: unknown): { resetsAt?: number } =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 8.64e15 ? { resetsAt: value } : {};

export function taskInfo(params: Params): TaskInfo {
  const failure = params.failure && typeof params.failure === "object" ? (params.failure as Params) : null;
  return {
    ...timestamp(params.at),
    task: text(params.task, 64),
    title: optionalText(params.title),
    state: text(params.state, 64),
    status: text(params.status, 64),
    attention: optionalText(params.attention),
    isDraft: params.isDraft === true,
    failure: failure ? { code: text(failure.code, 64), message: text(failure.message, 600), ...resetOf(failure.resetsAt) } : null,
    files: number(params.files),
    added: number(params.added),
    removed: number(params.removed),
    model: optionalText(params.model),
    plan: plan(params.plan),
    agent: agentKindOf(params.agent),
  };
}

function updateTool(items: ChatItem[], id: string, change: (tool: Extract<ChatItem, { kind: "tool" }>) => ChatItem): ChatItem[] {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item?.kind === "tool" && item.id === id) {
      const next = items.slice();
      next[index] = change(item);
      return next;
    }
  }
  return items;
}

/** A notification about this thread. Unknown methods and kinds change nothing. */
export function apply(thread: Thread, method: string, params: Params, now: number): Thread {
  const time = timestamp(params.at);
  const touched = { ...thread, updatedAt: now };
  switch (method) {
    case "thread.task": {
      const task = taskInfo(params);
      const ended = ["needsReview", "complete", "failed", "stopped"].includes(task.status);
      // A fork's first task: it no longer waits for its first message.
      const { forkWaiting: _waiting, again: _again, ...started } = touched;
      let next: Thread = { ...started, task, stopping: ended ? false : thread.stopping, ...(task.agent ? { agent: task.agent } : {}) };
      if (isRunning(thread) && !isRunning(next)) next = turnOver(next);
      // A new turn: the agent works again after it had stopped, so its clock starts now, not when the lane was made.
      // One that broke off before it began anything is over too.
      const broke = (task.status === "failed" || task.status === "stopped") && task.status !== thread.task?.status;
      return !isRunning(thread) && isRunning(next) ? { ...next, turnStartedAt: now } : !isRunning(next) && (isRunning(thread) || broke) ? { ...next, turnEndedAt: now } : next;
    }
    case "thread.activity": {
      const kind = params.kind;
      const id = text(params.id, 200);
      if (kind === "narration") {
        const said = agentWords(params.text).trim();
        if (!said) return thread;
        return { ...touched, items: [...thread.items, { kind: "agent", ...time, id: itemID(thread.id, "agent", thread.items, thread.earlier), text: said }] };
      }
      if (kind === "tool" && id) {
        return { ...touched, items: [...thread.items, { kind: "tool", ...time, id, summary: toolLine(text(params.text, 600)) }] };
      }
      if (kind === "detail") {
        const result = id ? parseResult(params) : null;
        if (result) {
          const items = withResult(thread.items, id, result);
          return items === thread.items ? thread : { ...touched, items };
        }
        const next = withDetail(touched, id, params);
        return next ?? thread;
      }
      if (kind === "subagentStep" && id) {
        const subagent = text(params.subagentCall, 200);
        return subagent ? { ...touched, items: updateTool(thread.items, id, (tool) => ({ ...tool, subagent })) } : thread;
      }
      if (kind === "subagentReport" && id) return workReport(touched, id, params.text) ?? thread;
      if (kind === "background" && id) return workReported(touched, id, params.state) ?? thread;
      if (kind === "toolDecided" && id) {
        const next = { ...touched, items: updateTool(thread.items, id, (tool) => ({ ...tool, allowed: params.allowed === true, reason: text(params.text, 600) || undefined })) };
        return workDecided(next, id, params.allowed === true) ?? next;
      }
      if (kind === "toolFinished" && id) {
        const next = { ...touched, items: updateTool(thread.items, id, (tool) => ({ ...tool, succeeded: params.succeeded === true, ...duration(params.durationMs) })) };
        return workFinished(next, id, params.succeeded === true, params.durationMs) ?? next;
      }
      return thread;
    }
    case "thread.question": {
      const id = idOf(params.question);
      if (!id || thread.items.some((item) => item.kind === "question" && item.id === id)) return thread;
      return {
        ...touched,
        items: [...thread.items, { kind: "question", ...time, id, summary: agentWords(params.summary), reason: agentWords(params.reason), offersAlwaysAllow: params.offersAlwaysAllow === true, resolved: false }],
      };
    }
    case "thread.questionResolved": {
      const id = idOf(params.question);
      if (!thread.items.some((item) => item.kind === "question" && item.id === id)) return thread;
      return { ...touched, items: thread.items.map((item) => (item.kind === "question" && item.id === id ? { ...item, resolved: true, ...(thread.stopping ? { unanswered: true as const } : {}) } : item)) };
    }
    case "thread.filesWritten": {
      const paths = Array.isArray(params.paths) ? params.paths.map((p) => text(p, 1024)).filter(Boolean) : [];
      const written = [...thread.written.filter((p) => !paths.includes(p)), ...paths].slice(-200);
      return { ...touched, written, wroteAt: time.at ?? now };
    }
    case "thread.checkpoints": {
      // A divider at the point each newly recorded turn ended. Rewinds and pruning don't move or remove dividers.
      const known = new Set(thread.items.flatMap((item) => (item.kind === "turn" ? [item.number] : [])));
      const dividers: Extract<ChatItem, { kind: "turn" }>[] = [];
      let { wroteAt } = thread;
      for (const turn of Array.isArray(params.turns) ? params.turns : []) {
        const n = turn?.number;
        if (!Number.isInteger(n) || n <= 0 || known.has(n)) continue;
        known.add(n);
        // Each turn has its own time. A rewind republishes the whole list.
        const at = turn.atMs ?? turn.at;
        dividers.push({ kind: "turn", id: `${thread.id}:turn:${n}`, thread: thread.id, number: n, ...timestamp(at) });
        // What the engine counted has files a command changed too, which nobody reported as written.
        if (turn.filesChanged > 0) wroteAt = Math.max(wroteAt ?? 0, timestamp(at).at ?? 0);
      }
      if (!dividers.length) return thread;
      dividers.sort((a, b) => a.number - b.number);
      // Words sent as soon as a turn ended are here before the engine has recorded it: they begin the next one.
      let end = thread.items.length;
      while (end > 1 && thread.items[end - 1]!.kind === "you" && (thread.items[end - 1]!.at ?? 0) >= (thread.turnEndedAt ?? Infinity)) end -= 1;
      return { ...touched, items: [...thread.items.slice(0, end), ...dividers, ...thread.items.slice(end)], ...(wroteAt ? { wroteAt } : {}) };
    }
    case "thread.profileSwitched": {
      // The agent's usage limit was reached on one sign-in; the lane went on with the next in the person's order.
      const to = text(params.to, 64).toLowerCase();
      if (!to) return thread;
      const next = notice({ ...touched, profile: to === "default" ? undefined : to }, "info", "The usage limit was reached, so the agent went on with your next sign-in.", now, params.at);
      return next;
    }
    case "thread.failed":
      return {
        ...touched,
        stopping: false,
        again: undefined,
        // A task that says why it failed says it once; this one can be of another try.
        ...(thread.task?.status === "failed" && thread.task.failure?.message && !thread.again ? {}
          : { items: [...thread.items, { kind: "notice", ...time, id: itemID(thread.id, "notice", thread.items, thread.earlier), tone: "failed", text: text(params.message, 600) || "The agent couldn't start." }] }),
      };
    default:
      return thread;
  }
}

/** The person's own message (steering or a follow-up), shown at once; with `from`, whose words they are instead. */
export function said(thread: Thread, message: string, now: number, attachments?: import("./attachments.ts").Attachment[], from?: Sender): Thread {
  const item: ChatItem = { kind: "you", at: now, id: itemID(thread.id, "you", thread.items, thread.earlier), text: message,
    ...(attachments?.length ? { attachments } : {}), ...(from ? { from } : {}) };
  return { ...thread, updatedAt: now, items: [...thread.items, item] };
}

export function notice(thread: Thread, tone: "failed" | "info", message: string, now: number, at?: unknown): Thread {
  return { ...thread, updatedAt: now, items: [...thread.items, { kind: "notice", ...timestamp(at), id: itemID(thread.id, "notice", thread.items, thread.earlier), tone, text: message }] };
}

/** Words the engine didn't take: they stay where the person reads them, over why. */
export const unheard = (thread: Thread, id: string | undefined): Thread =>
  (id ? { ...thread, items: thread.items.map((item) => (item.id === id && item.kind === "you" ? { ...item, refused: true as const } : item)) } : thread);

/** The engine still accepts a follow-up on a review task even when its final diff is empty.
 * Cloud runs can report review without local file counts. */
export function finishedWithoutChanges(thread: Thread): boolean {
  const task = thread.task;
  return !thread.cloud && task?.status === "needsReview" && task.files === 0 &&
    task.state !== "interrupted" && task.state !== "cancelled";
}

/** A start the engine refused: no task ever came, only a failure notice. It never worked, and isn't working now. */
export function failedStart(thread: Pick<Thread, "task" | "items">): boolean {
  return !thread.task && thread.items.some((item) => item.kind === "notice" && item.tone === "failed");
}

/** True while the agent works (Stop applies). A cloud result held on the web isn't work: no clock, no spinner. */
export function isRunning(thread: Thread): boolean {
  // A fork that waits for its first message has no agent working yet.
  if (!thread.task) return !thread.forkWaiting && !thread.startCancelled;
  return !["needsReview", "complete", "failed", "stopped"].includes(thread.task.status) &&
    !["planApproval", "reviewOnWeb", "readyToPublish", "publishOnWeb"].includes(thread.task.attention ?? "");
}

/** Where the task stands, as `thread.stop` answered (`stopTaskV1`); null from an older engine, whose event says it. */
export function answeredTask(answer: unknown): Record<string, unknown> | null {
  const task = answer && typeof answer === "object" ? (answer as Params).task : null;
  return task && typeof task === "object" ? (task as Params) : null;
}

/** Once the engine said where the task stands: one that doesn't work any more isn't stopping, also when its end came before
 *  the stop or never arrived. */
export const stopSettled = (thread: Thread): Thread => (isRunning(thread) ? thread : { ...thread, stopping: false });

export function openQuestions(thread: Thread): Extract<ChatItem, { kind: "question" }>[] {
  return thread.items.filter((item): item is Extract<ChatItem, { kind: "question" }> => item.kind === "question" && !item.resolved);
}

/**
 * A page of a lane's earlier items read back from disk: they go right after the request (its first item), each once
 * (an item the window still holds keeps its place), and `earlier` becomes what's left on disk (`from`).
 */
export function withEarlier(thread: Thread, page: readonly ChatItem[], from: number): Thread {
  const held = new Set(thread.items.map((item) => item.kind + "\u0000" + item.id));
  const added = page.filter((item) => {
    const key = item.kind + "\u0000" + item.id;
    if (held.has(key)) return false;
    held.add(key);
    return true;
  });
  const [request, ...rest] = thread.items;
  const items = request ? [request, ...added, ...rest] : added;
  // An empty page means there is nothing more to read (the file went): nothing is left to ask for.
  const left = page.length && Number.isSafeInteger(from) && from > 0 ? Math.min(from, thread.earlier ?? 0) : 0;
  const { earlier: _earlier, ...unchanged } = thread;
  return { ...unchanged, items, ...(left > 0 ? { earlier: left } : {}) };
}
