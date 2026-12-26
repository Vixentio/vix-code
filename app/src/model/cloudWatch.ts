// Sharing's public run projection. The cloud host owns execution; none of these ids go to the local engine.
import { acceptHint, EMPTY_HINTS, heldAfterRead, hintedDelay, type HintState } from "./runHints.ts";
import { moveText } from "./move.ts";
import { pictureSelection } from "./guidancePictures.ts";
import { checkOutgoing, cloudPlanningPhase, readCloudPlan, type CloudPlanningRun } from "./cloud.ts";
import { said, taskInfo, type ChatItem, type Thread } from "./thread.ts";
import { taskStatusWord, type StateWord } from "./words.ts";
import { runOverlaps, type TeamOverlap } from "./overlaps.ts";
import { cloudPublish, type CloudPublish, type CloudPullRequest } from "./cloudReview.ts";

const answers = {
  permission: ["allow_once", "allow_always", "deny"],
  plan: ["approve", "decline"],
  result: ["accept", "revert", "refine"],
  publish: ["publish"],
} as const;
export type CloudAnswer = typeof answers[keyof typeof answers][number];
export interface CloudQuestion {
  id: string;
  kind: keyof typeof answers;
  summary: string;
  reason: string;
  answers: CloudAnswer[];
}
export interface CloudSteering {
  driver: string | null;
  driverName: string;
  workRevision: number;
  canPropose: boolean;
  canDecide: boolean;
  instructions: { queuedForNextRun?: boolean; id: string; revision: number; body: string; status: string; author: string | null; run: string | null; authorName: string; agent: string | null;
    /** When it was suggested, to put notes to the team between guidance. */ at?: number }[];
}
export interface CloudState {
  work: string;
  run: string;
  agent: string | null;
  backend: string | null;
  mode: string | null;
  capMilli: number | null;
  costMilli: number | null;
  ended: boolean;
  revision: number;
  after: number;
  trace: number;
  questions: CloudQuestion[];
  steering: CloudSteering | null;
  /** The run's `publish` projection, kept after the run ends (an ended event carries none). */
  publish?: CloudPublish | null;
  /** The pull request its published branch got (`reviewRead`), once the server has one. */
  pullRequest?: CloudPullRequest | null;
  /** The team's other runs that change files this one changes (model/overlaps.ts); absent: none, or it ended. */
  overlaps?: TeamOverlap[];
}

type Row = Record<string, unknown>;
function row(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
}
function text(value: unknown, max: number) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}
function id(value: unknown) {
  return typeof value === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value) ? value.toLowerCase() : null;
}
function count(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function invalid(reason = "invalid_answer"): never {
  throw { reason };
}

function taskStatus(state: string, result: unknown, step: unknown) {
  if (state === "finished" || state === "failed" || state === "lost" || state === "stopped") {
    if (state === "stopped" || ["stopped", "interrupted", "undone"].includes(String(result))) return "stopped";
    if (state !== "finished" || result === "failed" || result === "stopped_by_guard" || result === "stoppedByGuard") return "failed";
    return result === "ready_for_review" || result === "readyForReview" ? "needsReview" : "complete";
  }
  if (state !== "running") return state;
  if (step === "editing") return "applying";
  if (step === "analyzing") return "draft";
  return step === "validating" ? "validating" : "running";
}

/**
 * Where a cloud run's result stands once its agent is done, from the run's own `publish` projection
 * (`cloud_publish_json`: `requested`, `started`, `canRequest`, `review: {required, reason}`) and its step:
 * - `reviewOnWeb`: the team reviews changes before they're published and the run has no review Board, so its Publish
 *   is held (`review_board_needed`) until someone asks for the review on the web. Vix Code can't make a Board.
 * - `readyToPublish`: no review is needed and nothing was asked yet, and this person started the run: Publish is theirs.
 * - `publishOnWeb`: held for the team's review (asked to publish once approved, or not yet), or Publish is someone
 *   else's (`canRequest` false, or an older server that says nothing about it).
 * - `publishing`: Publish was asked or released and no review holds it, so the host publishes and the run ends.
 * Null while the agent works, or once the run ended. The task carries it as `attention`.
 */
export type CloudHold = "reviewOnWeb" | "readyToPublish" | "publishOnWeb" | "publishing";
export const CLOUD_HOLDS: readonly string[] = ["reviewOnWeb", "readyToPublish", "publishOnWeb", "publishing"];

export function cloudHold(rawRun: unknown): CloudHold | null {
  const value = row(rawRun);
  if (value.state !== "running") return null;
  const publish = row(value.publish), review = row(publish.review);
  const started = publish.started === true, requested = publish.requested === true;
  if (!started && value.step !== "awaiting_approval") return null;
  // An integration's Publish is released at once and its host's gate holds on the review: check the Board first.
  if (review.required === true && review.reason === "review_board_needed") return "reviewOnWeb";
  if (review.required === true) return "publishOnWeb";
  if (started || requested) return "publishing";
  return publish.canRequest === true ? "readyToPublish" : "publishOnWeb";
}

/**
 * A run's state in the lane's words, from one row of `runSnapshot.runs` (`private.work_run_json`): its state, result and
 * step word, a permission it waits on and a result held on the web, as a cloud lane reads them (`cloudThread`). Only
 * those fixed words: never its `stepSummary` or `resultSummary`.
 */
export function runStateWord(rawRun: unknown): StateWord {
  const value = row(rawRun), state = text(value.state, 32);
  if (state === "stopping") return { word: "Stopping", tone: "waiting" };
  return taskStatusWord(taskStatus(state, value.result, value.step), state === "waiting_permission" ? "permission" : cloudHold(value));
}

/** Seed from cloudRunStart.run or refresh from the same run in runSnapshot.runs / cloudRunStop.run. */
export function cloudThread(thread: Thread, rawRun: unknown, now = thread.updatedAt): Thread {
  const value = row(rawRun);
  const run = id(value.id), work = id(value.work), revision = count(value.revision), state = text(value.state, 32);
  const previous = thread.cloud;
  if (!run || !work || !revision || !state || value.hostKind !== "cloud" || value.runner ||
      (previous && (previous.run !== run || previous.work !== work))) invalid();
  if (previous && (previous.ended || previous.revision > revision)) return thread;
  const status = taskStatus(state, value.result, value.step);
  const ended = ["stopped", "failed", "needsReview", "complete"].includes(status);
  const nestedCloud = row(value.cloud);
  const cloud: CloudState = {
    work, run, revision, ended, agent: id(value.agent) ?? previous?.agent ?? null,
    backend: text(value.backend, 32) || previous?.backend || null,
    mode: text(value.permissionMode, 32) || previous?.mode || null,
    // The current work_run_json doesn't include credit history. Never derive Vix from usage.costUSD.
    costMilli: count(value.costMilli) ?? count(nestedCloud.costMilli) ?? previous?.costMilli ?? null,
    capMilli: count(value.capMilli) ?? count(value.holdMilli) ?? count(nestedCloud.holdMilli) ?? previous?.capMilli ?? null,
    after: previous?.after ?? 0, trace: previous?.trace ?? 0,
    questions: ended ? [] : previous?.questions ?? [], steering: previous?.steering ?? null,
    publish: cloudPublish(value.publish) ?? previous?.publish ?? null,
    pullRequest: previous?.pullRequest ?? null,
  };
  const overlaps = ended ? [] : runOverlaps(value);
  if (overlaps.length) cloud.overlaps = overlaps;
  const summary = text(value.resultSummary, 300);
  const task = taskInfo({
    task: run, state, status,
    attention: state === "waiting_permission" ? "permission" : cloudHold(value),
    files: count(row(value.counts).filesChanged) ?? thread.task?.files,
    model: text(value.model, 80) || thread.task?.model,
    failure: status === "failed" ? { code: text(value.endReason, 32), message: summary } : null,
  });
  const items = ended ? thread.items.filter((item) => item.kind !== "question") : thread.items;
  return { ...thread, updatedAt: now, cloud, items, task, stopping: state === "stopping" };
}

/** The lane goes on with a follow-up run: what was said and done stays, the run's own state starts over, and the pull
 *  request it adds to is the same. The round's words show as Vix Code's own. Already on that run: only its newer state. */
export function nextRunThread(thread: Thread, rawRun: unknown, words: string, now: number): Thread {
  const { cloud: last, ...rest } = thread;
  if (last?.run === id(row(rawRun).id)) return cloudThread(thread, rawRun, now);
  if (!last || last.work !== id(row(rawRun).work)) invalid();
  const next = cloudThread(said({ ...rest, stopping: false, cloudError: null, watchError: null }, words, now, undefined, "app"), rawRun, now);
  return { ...next, cloud: { ...next.cloud!, pullRequest: last.pullRequest ?? null } };
}

/** Keep sequence cursors per run. Only public summaries and the server's redacted tool trace are activity. */
function activity(thread: Thread, value: Row, now: number): Thread {
  const cloud = { ...thread.cloud! };
  if (!Array.isArray(value.events)) invalid();
  const items = thread.items.slice();
  let task = thread.task!;
  let end: Row | undefined;
  for (const raw of value.events.slice(0, 100)) {
    const event = row(raw), seq = count(event.seq);
    if (!seq || seq <= cloud.after) continue;
    cloud.after = seq;
    const payload = row(event.payload);
    if (event.type === "ended") end = payload;
    if (event.type === "mode") cloud.mode = text(payload.mode, 32) || cloud.mode;
    if (event.type === "progress" || event.type === "result") {
      const files = count(row(payload.counts).filesChanged);
      if (files !== null) task = { ...task, files };
    }
    if (event.type !== "step" && event.type !== "plan" && event.type !== "result") continue;
    const steps = event.type === "plan" && Array.isArray(payload.steps) ? payload.steps.slice(0, 10).map((s) => text(s, 160)) : [];
    const summary = [text(payload.summary, 600), ...steps].filter(Boolean).join("\n");
    if (summary) items.push({ kind: "agent", id: `${cloud.run}:event:${seq}`, text: summary });
  }
  const trace = row(value.trace);
  if (Array.isArray(trace.entries)) {
    const entries = trace.entries.slice(0, 400 - cloud.trace);
    cloud.trace += entries.length;
    for (const raw of entries) {
      const entry = row(raw), seq = count(entry.seq), name = text(entry.name, 64);
      if (seq === null || !name || !["ok", "error", "denied"].includes(String(entry.status))) continue;
      const key = `${cloud.run}:tool:${seq}`;
      if (items.some((item) => item.id === key)) continue;
      const path = trace.paths === true ? text(entry.path, 300) : "";
      const safe = path && !/^[~/]|\\|(^|\/)\.\.(\/|$)|[\x00-\x1f]/.test(path);
      items.push({ kind: "tool", id: key, summary: safe ? `${name} ${path}` : name,
        allowed: entry.status !== "denied", succeeded: entry.status === "ok" });
    }
    const invocations = row(trace.usage).invocations;
    if (Array.isArray(invocations)) {
      const model = text(row(invocations.at(-1)).model, 80);
      if (model) task = { ...task, model };
    }
  }
  const next = { ...thread, task, cloud, items, updatedAt: now };
  // An ended event can arrive between slower work snapshots.
  if (end && ["finished", "failed", "lost"].includes(String(end.state))) {
    return cloudThread(next, {
      id: cloud.run, work: cloud.work, revision: cloud.revision, agent: cloud.agent, backend: cloud.backend,
      hostKind: "cloud", permissionMode: cloud.mode, state: end.state, result: end.result,
    }, now);
  }
  return next;
}

/**
 * The open questions of a work's runs (`runQuestionsRead` › `questions`, `private.run_questions_read`), each with the
 * answers this person may give: none when the server says they can't answer it (`canAnswer`). A question without a
 * summary (a coordinator's has no card) isn't listed.
 */
export function openQuestions(value: Row): (CloudQuestion & { run: string })[] {
  if (!Array.isArray(value.questions)) invalid();
  return value.questions.slice(0, 50).flatMap((raw): (CloudQuestion & { run: string })[] => {
    const q = row(raw), card = row(q.card), key = id(q.id), run = id(q.run);
    if (!run || !key || q.status !== "open" || typeof q.kind !== "string" || !Object.hasOwn(answers, q.kind)) return [];
    const kind = q.kind as keyof typeof answers;
    const may = !!(q.canAnswer ?? (kind !== "publish" && row(value.authority).canDecide === true)) && Array.isArray(q.answers);
    const offered = may ? answers[kind].filter((word) => (q.answers as unknown[]).includes(word) && (word !== "allow_always" || card.alwaysAllow === true)) : [];
    const summary = kind === "plan" && Array.isArray(card.goals)
      ? card.goals.slice(0, 5).map((goal) => text(goal, 200)).join("\n") : text(card.summary, 300);
    if (!summary) return [];
    return [{ id: key, run, kind, summary, reason: text(card.reason, 300), answers: offered }];
  });
}

/** The questions a cloud lane shows: its own run's, and only those this person can answer. */
function questions(value: Row, run: string): CloudQuestion[] {
  return openQuestions(value).flatMap(({ run: asker, ...question }) => asker === run && question.answers.length ? [question] : []);
}

function withQuestions(thread: Thread, asked: CloudQuestion[], now: number): Thread {
  // While the result is held on the web, the server's answer is the state: Publish is never offered or sent again.
  const held = CLOUD_HOLDS.includes(thread.task?.attention ?? "");
  const questions = held ? asked.filter((q) => q.kind !== "publish") : asked;
  const items = thread.items.filter((item) => item.kind !== "question") as ChatItem[];
  for (const q of questions) {
    items.push({ kind: "question", id: q.id, summary: q.summary, reason: q.reason,
      offersAlwaysAllow: q.answers.includes("allow_always"), resolved: false });
  }
  return { ...thread, items, cloud: { ...thread.cloud!, questions }, updatedAt: now };
}

/** A work reader sees all guidance. A lane sees only its own agent and run. */
export function steering(answer: unknown, work: string, cloud?: CloudState): CloudSteering {
  const value = row(row(answer).steering);
  const workRevision = count(value.workRevision), authority = row(value.authority);
  if (id(value.work) !== work || !workRevision || !Array.isArray(value.instructions)) invalid();
  const instructions = value.instructions.slice(0, 500).flatMap((raw) => {
    const item = row(raw), key = id(item.id), revision = count(item.revision);
    const status = text(item.status, 32), body = text(item.body, 4000);
    if (!key || !revision || !status || !body || item.kind !== "guidance" || !count(item.seq) ||
        (item.agent != null && !id(item.agent)) ||
        (cloud && (id(item.agent) !== cloud.agent || (item.run != null && id(item.run) !== cloud.run)))) return [];
    // Match the engine's work-level continuation queue. A still-open run consumes its own guidance.
    const queued = !cloud && value.run == null && value.closedReason == null && status === "queued" &&
      id(item.work) === work && item.agent == null && item.run == null && typeof item.decidedAt === "string" &&
      Number.isFinite(Date.parse(item.decidedAt));
    return [{ ...(queued ? { queuedForNextRun: true } : {}), id: key, revision, status, body, author: id(item.author), run: id(item.run), agent: id(item.agent), authorName: text(item.authorName, 100),
      ...(typeof item.createdAt === "string" && Number.isFinite(Date.parse(item.createdAt)) ? { at: Date.parse(item.createdAt) } : {}) }];
  });
  return { driver: id(authority.driver), driverName: text(authority.driverName, 100),
    workRevision, instructions, canPropose: authority.canPropose === true, canDecide: authority.canDecide === true };
}

/** Keep a draft id across ambiguous failures, including when steering from Team work. */
export function guidance(
  live: () => { work: string; agent: string | null; steering: CloudSteering | null },
  newID: () => string,
  send: (action: "steerPropose" | "steerDecide", body: Row) => Promise<void>,
) {
  let draft: { body: string; instruction: string; baseRevision: number } | undefined;
  let drafted = "";
  return {
    /**
     * Proposes the words, with the ids of pictures already uploaded for them (model/guidancePictures.ts). Answers
     * `firstOnly` when a server that takes one picture per guidance refused several and the first went alone.
     */
    async propose(text: string, pictures: readonly string[] = []): Promise<{ firstOnly: boolean }> {
      const { agent, work, steering } = live();
      const body = text.trim();
      if (!steering?.canPropose) invalid("steer_not_allowed");
      if (!body || body.length > 4000) invalid("invalid_instruction");
      checkOutgoing(body);
      // Reuse the draft id if an acknowledgement was lost.
      const signature = `${body}\n${pictures.join(",")}`;
      if (!draft || drafted !== signature) {
        draft = { body, instruction: newID(), baseRevision: steering.workRevision };
        drafted = signature;
      }
      const base = { ...draft, work, schema: 1, kind: "guidance", ...(agent ? { agent } : {}) };
      const selection = pictureSelection(pictures);
      try {
        await send("steerPropose", { ...base, ...(selection ? { selection } : {}) });
      } catch (error) {
        if (pictures.length < 2 || (error as { reason?: string })?.reason !== "invalid_instruction") throw error;
        await send("steerPropose", { ...base, selection: { picture: pictures[0] } });
        draft = undefined;
        return { firstOnly: true };
      }
      draft = undefined;
      return { firstOnly: false };
    },
    async decide(id: string, accept: boolean, revision?: number) {
      const { steering } = live();
      const instruction = steering?.instructions.find((item) => item.id === id);
      if (!steering?.canDecide || instruction?.status !== "received") invalid("steer_not_allowed");
      if (accept && instruction.body === moveText) invalid("steer_not_allowed");
      if (revision !== undefined && revision !== instruction.revision) invalid("stale_instruction");
      await send("steerDecide", { operation: newID(), instruction: id, expected: instruction.revision, accept });
    },
  };
}

export interface VisibilityTarget {
  readonly visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface WatchTimers {
  visibilityTarget?: VisibilityTarget | null;
  schedule?(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  cancel?(handle: ReturnType<typeof setTimeout> | undefined): void;
}

interface WatchOptions extends WatchTimers {
  call(action: string, body: Row): Promise<unknown>;
  get(): Thread | undefined;
  update(change: (thread: Thread) => Thread): void;
  onSnapshot?(runs: unknown[]): void;
  onError(error: unknown): void;
  onSuccess?(): void;
  now(): number;
  newID(): string;
}

export const TERMINAL_RUN_STATES = new Set(["finished", "failed", "lost", "stopped"]);

/** Picks the active (or latest) cloud run for a planned agent from `runSnapshot.runs`. */
export function findAgentRun(runs: readonly unknown[], agentId: string): Row | null {
  const target = id(agentId);
  if (!target) return null;
  let best: Row | null = null;
  let bestActive = false;
  let bestAttempt = -1;
  for (const raw of runs) {
    const candidate = row(raw);
    if (id(candidate.agent) !== target || candidate.hostKind !== "cloud" || candidate.runner) continue;
    const runId = id(candidate.id);
    const state = text(candidate.state, 32);
    if (!runId || !state) continue;
    const active = !TERMINAL_RUN_STATES.has(state);
    const attempt = count(candidate.attempt) ?? 1;
    if (!best || (active && !bestActive) || (active === bestActive && attempt >= bestAttempt)) {
      best = candidate;
      bestActive = active;
      bestAttempt = attempt;
    }
  }
  return best;
}

/**
 * AgentRunPage and agents/questions use 5 s while active, slowing to 30 s without changes.
 * WorkPages reads the work's run snapshot every 20 s, slowing to 2 minutes. One timer per
 * lane keeps those reads from overlapping; no poll started before a write can roll it back.
 */
export function watchCloud({
  call, get, update, now, newID, onSnapshot, onError, onSuccess,
  visibilityTarget,
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (handle) => clearTimeout(handle),
}: WatchOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let closed = false, generation = 0;
  let failures = 0, idle = 0, nextSnapshot = 0, snapshotIdle = 0;
  let publishing: Promise<void> | undefined;
  let first = true;
  // The run's live hints (model/runHints.ts): what the lane holds, and whether hints arrive.
  let hints: HintState = EMPTY_HINTS;
  const doc: VisibilityTarget | undefined = visibilityTarget !== undefined
    ? (visibilityTarget ?? undefined)
    : (typeof document === "undefined" ? undefined : document);

  function dispose() {
    closed = true;
    cancel(timer);
    timer = undefined;
    doc?.removeEventListener("visibilitychange", visibility);
  }

  function visibility() {
    cancel(timer);
    timer = undefined;
    if (doc?.visibilityState !== "hidden") void refresh();
  }

  const visible = () => !closed && doc?.visibilityState !== "hidden";
  function live() {
    const cloud = get()?.cloud;
    if (closed || !cloud || cloud.ended) invalid("run_not_found");
    return cloud;
  }

  async function poll(force: boolean) {
    const before = get()?.cloud;
    if (closed || !before || before.ended) return dispose();
    if (!visible()) return;
    const epoch = generation;
    const { work, run, after, trace } = before;
    const attention = get()?.task?.attention ?? null;
    const start = now();
    const snapshot = force || start >= nextSnapshot;
    let next = get()!;
    const errors: unknown[] = [];
    // Apply each successful part even if a sibling read failed.
    const read = async (action: string, body: Row, receive: (value: Row) => void) => {
      try {
        const result = await call(action, body);
        if (!closed && epoch === generation) receive(row(result));
      } catch (error) {
        errors.push(error);
      }
    };
    await Promise.all([
      snapshot && read("runSnapshot", { work }, (value) => {
        if (Array.isArray(value.runs)) onSnapshot?.(value.runs);
        const found = Array.isArray(value.runs) && value.runs.find((r) => id(row(r).id) === run);
        if (!found) invalid("run_not_found");
        next = cloudThread(next, found, now());
        snapshotIdle = !force && next.cloud?.revision === before.revision ? snapshotIdle + 1 : 0;
        nextSnapshot = now() + Math.min(120_000, 20_000 * 2 ** snapshotIdle);
      }),
      read("runEvents", { run, after, limit: 100, trace }, (value) => { next = activity(next, value, now()); }),
    ]);
    if (!next.cloud!.ended && visible() && epoch === generation) {
      await Promise.all([
        read("runQuestionsRead", { work }, (value) => {
          next = withQuestions(next, questions(row(value.questions), run), now());
        }),
        read("steerSnapshot", { work }, (value) => {
          next = { ...next, cloud: { ...next.cloud!, steering: steering(value, work, next.cloud!) } };
        }),
      ]);
    }
    if (closed) return;
    let delay = 5_000;
    if (epoch === generation) {
      const changed = first || before.after !== next.cloud!.after || before.revision !== next.cloud!.revision ||
        JSON.stringify(before.questions) !== JSON.stringify(next.cloud!.questions) ||
        JSON.stringify(before.steering) !== JSON.stringify(next.cloud!.steering);
      first = false;
      idle = changed || errors.length ? 0 : idle + 1;
      failures = errors.length ? failures + 1 : 0;
      // A hold can change without a new revision (Publish and its review live beside the run's row).
      if (changed || before.trace !== next.cloud!.trace || next.cloud!.ended || attention !== (next.task?.attention ?? null) ||
          JSON.stringify(before.overlaps) !== JSON.stringify(next.cloud!.overlaps) || before.capMilli !== next.cloud!.capMilli || before.costMilli !== next.cloud!.costMilli) {
        update((current) => ({ ...current, ...next, cloudError: current.cloudError, watchError: current.watchError }));
      }
      if (errors.length) onError(errors[0]);
      else onSuccess?.();
      const snapshotWait = nextSnapshot > now() ? Math.max(5_000, nextSnapshot - now()) : 5_000;
      delay = failures ? Math.min(300_000, 5_000 * 2 ** failures)
        : Math.min(30_000, 5_000 * 2 ** idle, snapshotWait);
      hints = heldAfterRead(hints, Math.max(next.cloud!.after, next.cloud!.revision ?? 0));
      delay = hintedDelay(delay, hints, now(), failures > 0);
      if (next.cloud!.after - after >= 100) delay = 0;
    }
    if (get()?.cloud?.ended) return dispose();
    if (visible()) timer = schedule(() => void tick(false), Math.max(delay, now() - start));
  }

  function tick(force: boolean) {
    cancel(timer);
    timer = undefined;
    pending ??= poll(force).finally(() => { pending = undefined; });
    return pending;
  }
  function refresh() {
    return tick(true);
  }

  function commit(change: (thread: Thread) => Thread) {
    if (closed || get()?.cloud?.ended) return;
    generation++;
    idle = 0;
    nextSnapshot = 0;
    update(change);
    if (get()?.cloud?.ended) dispose();
    else if (!pending && visible()) {
      cancel(timer);
      timer = schedule(() => void tick(false), 5_000);
    }
  }

  async function send(action: "steerPropose" | "steerDecide", body: Row) {
    const cloud = live();
    const result = steering(await call(action, body), cloud.work, cloud);
    commit((thread) => ({ ...thread, cloud: { ...thread.cloud!, steering: result }, updatedAt: now() }));
  }

  doc?.addEventListener("visibilitychange", visibility);
  void refresh();
  return {
    dispose, refresh,
    /** A live hint for this lane's run: a newer seq (or the run's end) reads now; an old or repeated one does nothing. */
    hint(seq: number, runState: string) {
      if (closed || get()?.cloud?.ended) return false;
      const accepted = acceptHint(hints, { seq, state: runState }, now());
      hints = accepted.state;
      if (!accepted.read || !visible()) return false;
      // A revision no snapshot has shown yet (a state or step change) reads the run's row as well as its events.
      const force = accepted.ended || seq > (get()?.cloud?.revision ?? 0);
      // A read already on its way may have started before the change: read again once it lands.
      if (pending) void pending.then(() => { if (!closed && !get()?.cloud?.ended) void tick(force); });
      else void tick(force);
      return true;
    },
    async answer(question: string, answer: CloudAnswer, note?: string) {
      const cloud = live();
      const words = note?.trim() ?? "";
      const hold = get()?.task?.attention ?? "";
      if (answer === "publish" && CLOUD_HOLDS.includes(hold)) invalid(hold === "reviewOnWeb" ? "review_board_needed" : "control_unavailable");
      if (!cloud.questions.find((q) => q.id === question)?.answers.includes(answer) ||
          (answer === "refine") !== !!words || words.length > 4000) invalid("invalid_run_question");
      if (words) checkOutgoing(words);
      const response = await call("runQuestionAnswer", { question, answer, ...(words ? { note: words } : {}) });
      const result = row(row(response).question);
      if (id(result.id) !== question || id(result.run) !== cloud.run ||
          (result.status !== "answered" && result.status !== "done")) invalid();
      commit((thread) => withQuestions(thread, thread.cloud!.questions.filter((q) => q.id !== question), now()));
    },
    ...guidance(live, newID, send),
    async stop() {
      const { run } = live();
      const response = row(await call("cloudRunStop", { run }));
      commit((thread) => cloudThread(thread, response.run, now()));
    },
    /**
     * Publish, once per press: a second press while one is on its way joins it, so nothing is asked twice. The server
     * reads only the run (`cloudRunPublish` takes no operation id) and asks once per run (`cloud_run_publish` sets
     * the request only while none is set), so a retry after a lost answer asks nothing new either.
     */
    publish() {
      publishing ??= (async () => {
        const { run } = live();
        const publish = get()?.cloud?.publish;
        if (get()?.task?.attention !== "readyToPublish" || !publish?.canRequest) invalid("control_unavailable");
        const response = row(await call("cloudRunPublish", { run }));
        if (response.publishRequested !== true) invalid();
        commit((thread) => cloudThread(thread, response.run, now()));
      })().finally(() => { publishing = undefined; });
      return publishing;
    },
    /** Takes "Publish" back while the host hasn't started it (`cloudRunPublishWithdraw`; the server says `publish_started` after). */
    async withdraw() {
      const { run } = live();
      if (!get()?.cloud?.publish?.canWithdraw) invalid("control_unavailable");
      const response = row(await call("cloudRunPublishWithdraw", { run }));
      commit((thread) => cloudThread(thread, response.run, now()));
    },
  };
}

interface WatchPlanRunsOptions extends WatchTimers {
  call(action: string, body: Row): Promise<unknown>;
  work: string;
  hasQueued(): boolean;
  onRuns(runs: unknown[]): boolean;
  onError?(error: unknown): void;
  now(): number;
}

/**
 * Watches `runSnapshot` for a cloud plan while any lane is still queued (no cloud run yet).
 * Disposes automatically once every non-cancelled lane has started.
 */
export function watchCloudPlanRuns({
  call, work, hasQueued, onRuns, onError, now,
  visibilityTarget,
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (handle) => clearTimeout(handle),
}: WatchPlanRunsOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let closed = false;
  let idle = 0;
  let failures = 0;
  const doc: VisibilityTarget | undefined = visibilityTarget !== undefined
    ? (visibilityTarget ?? undefined)
    : (typeof document === "undefined" ? undefined : document);

  const visible = () => !closed && doc?.visibilityState !== "hidden";

  function dispose() {
    closed = true;
    cancel(timer);
    timer = undefined;
    doc?.removeEventListener("visibilitychange", visibility);
  }

  function visibility() {
    cancel(timer);
    timer = undefined;
    if (doc?.visibilityState !== "hidden") void tick();
  }

  async function poll() {
    if (closed || !hasQueued()) return dispose();
    if (!visible()) return;
    const start = now();
    let changed = false;
    try {
      const answer = row(await call("runSnapshot", { work }));
      if (closed) return;
      if (Array.isArray(answer.runs)) changed = onRuns(answer.runs);
      failures = 0;
      idle = changed ? 0 : idle + 1;
    } catch (error) {
      if (closed) return;
      failures += 1;
      idle = 0;
      onError?.(error);
    }
    if (closed || !hasQueued()) return dispose();
    const delay = failures
      ? Math.min(300_000, 5_000 * 2 ** failures)
      : Math.min(30_000, 5_000 * 2 ** idle);
    if (visible()) timer = schedule(() => void tick(), Math.max(delay, now() - start));
  }

  function tick() {
    cancel(timer);
    timer = undefined;
    pending ??= poll().finally(() => { pending = undefined; });
    return pending;
  }

  doc?.addEventListener("visibilitychange", visibility);
  if (hasQueued() && visible()) timer = schedule(() => void tick(), 5_000);
  return { dispose, refresh: tick };
}

interface WatchPlanningOptions extends WatchTimers {
  call(action: string, body: Row): Promise<unknown>;
  work: string;
  onUpdate(result: { planning: CloudPlanningRun | null; model: string | null }): void;
  onError?(error: unknown): void;
  now(): number;
}

/** Polls `cloudPlanRead` while a cloud planning run is reading the repository, then disposes on proposal or end. */
export function watchCloudPlanning({
  call, work, onUpdate, onError, now,
  visibilityTarget,
  schedule = (fn, ms) => setTimeout(fn, ms),
  cancel = (handle) => clearTimeout(handle),
}: WatchPlanningOptions) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Promise<void> | undefined;
  let closed = false;
  let idle = 0;
  let failures = 0;
  const doc: VisibilityTarget | undefined = visibilityTarget !== undefined
    ? (visibilityTarget ?? undefined)
    : (typeof document === "undefined" ? undefined : document);

  const visible = () => !closed && doc?.visibilityState !== "hidden";

  function dispose() {
    closed = true;
    cancel(timer);
    timer = undefined;
    doc?.removeEventListener("visibilitychange", visibility);
  }

  function visibility() {
    cancel(timer);
    timer = undefined;
    if (doc?.visibilityState !== "hidden") void tick();
  }

  async function poll() {
    if (closed || !visible()) return;
    const start = now();
    try {
      const result = await readCloudPlan(call, work);
      if (closed) return;
      onUpdate(result);
      if (result.planning && cloudPlanningPhase(result.planning).kind !== "reading") return dispose();
      failures = 0;
      idle += 1;
    } catch (error) {
      if (closed) return;
      failures += 1;
      idle = 0;
      onError?.(error);
    }
    if (closed) return;
    const delay = failures
      ? Math.min(300_000, 5_000 * 2 ** failures)
      : Math.min(30_000, 5_000 * 2 ** idle);
    if (visible()) timer = schedule(() => void tick(), Math.max(delay, now() - start));
  }

  function tick() {
    cancel(timer);
    timer = undefined;
    pending ??= poll().finally(() => { pending = undefined; });
    return pending;
  }

  doc?.addEventListener("visibilitychange", visibility);
  void tick();
  return { dispose, refresh: tick };
}
