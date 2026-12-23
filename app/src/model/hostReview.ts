// A Mac releases its run lease at review. The team keeps the public events, questions and any change it received.
import { agentWords } from "./agentWords.ts";
import { checkOutgoing, type Sharing } from "./cloud.ts";
import { isUUID, readChange, type CloudChange } from "./cloudReview.ts";
import type { CloudSteering } from "./cloudWatch.ts";
import type { HostedRun } from "./host.ts";
import type { ChatItem } from "./thread.ts";

type Row = Record<string, unknown>;
const row = (v: unknown): Row => v && typeof v === "object" && !Array.isArray(v) ? v as Row : {};
const words = (v: unknown, max: number) => typeof v === "string" ? v.trim().slice(0, max) : "";
const id = (v: unknown) => isUUID(v) ? v.toLowerCase() : "";

export type Decision = "accept" | "revert" | "refine";
interface Result { id: string; run: string; answers: readonly string[] }
export interface HostedReview {
  items: Extract<ChatItem, { kind: "agent" | "tool" }>[];
  handBack: { note: string; open: boolean } | null;
  result: Result | null;
  change: CloudChange | null;
  incomplete: boolean;
  /** The agent's last words for this run, from this Mac's engine only (`host.finalMessage`): Markdown, untrusted. */
  finalMessage: string | null;
  /** Reading it failed for another reason than there being none. */
  finalMessageFailed: boolean;
}

/** The engine keeps a final message for a run at review or accepted, and only for the run this Mac's task reports. */
export function finalMessageReadable(task: Pick<HostedRun, "run" | "state">): boolean {
  return !!task.run && (task.state === "readyForReview" || task.state === "accepted");
}

/** `host.finalMessage`'s answer, whole; nothing when it's empty. */
export function parseFinalMessage(value: unknown): string | null {
  const text = row(value).text;
  if (typeof text !== "string") return null;
  return agentWords(text.trim()) || null;
}

/** A run that ended asking (its hand-back is open) ended with the agent's question; otherwise it's its final message. */
export function finalMessageLabel(detail: Pick<HostedReview, "handBack">): string {
  return detail.handBack?.open ? "The agent’s question" : "The agent’s final message";
}

/** Recover a fast task whose live ID never reached the window. The newest run must itself be this Mac user's review. */
export function reviewRun(snapshot: unknown, task: HostedRun): string {
  const runs = row(snapshot).runs;
  if (!Array.isArray(runs)) return "";
  const latest = row(runs.find(r => row(r).purpose == null && (row(r).agent ?? null) === (task.agentId || null)));
  const review = latest.result === "ready_for_review" || latest.result === "readyForReview" ||
    (latest.result === "no_changes" && task.files === 0);
  return latest.hostKind === "mac" && latest.isHost === true && id(latest.work) === task.work &&
    latest.state === "finished" && review ? id(latest.id) : "";
}

function resultQuestion(value: unknown, task: HostedRun): Result | null {
  const data = row(row(value).questions);
  if (!Array.isArray(data.questions)) return null;
  const q = row(data.questions.find(raw => {
    const item = row(raw);
    return item.kind === "result" && item.status === "open" && id(item.run) === task.run && id(item.work) === task.work;
  }));
  // The title is optional on result cards. Require the server's explicit permission for this question.
  const offered = q.canAnswer === true && Array.isArray(q.answers) ? q.answers : [];
  const answers = ["accept", "revert", "refine"].filter(answer => offered.includes(answer));
  return id(q.id) ? { id: id(q.id), run: task.run, answers } : null;
}

async function activity(call: Sharing, run: string, detail: HostedReview) {
  let after = 0;
  for (let page = 0; page < 10; page++) {
    const value = row(await call("runEvents", { run, after, limit: 100, ...(page ? {} : { trace: 0 }) }));
    if (!Array.isArray(value.events)) throw new Error("Invalid run events");
    const entries = row(value.trace).entries;
    if (Array.isArray(entries)) {
      for (const raw of entries.slice(0, 400)) {
        const entry = row(raw), summary = words(entry.name, 64);
        if (!summary || !["ok", "error", "denied"].includes(String(entry.status))) continue;
        detail.items.push({ kind: "tool", id: run + ":tool:" + detail.items.length, summary,
          allowed: entry.status !== "denied", succeeded: entry.status === "ok" });
      }
    }
    const before = after;
    for (const raw of value.events.slice(0, 100)) {
      const { seq, type, payload } = row(raw);
      if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq <= after) continue;
      after = seq;
      if (type !== "plan" && type !== "step" && type !== "result") continue;
      const { summary, steps } = row(payload);
      const lines = type === "plan" && Array.isArray(steps) ? steps.slice(0, 10).map(s => words(s, 160)) : [];
      const text = [words(summary, 600), ...lines].filter(Boolean).join("\n");
      if (text) detail.items.push({ kind: "agent", id: run + ":event:" + seq, text });
    }
    if (value.events.length < 100) return;
    if (before === after) break;
  }
  detail.incomplete = true;
}

/** The server lists the newest 20 hand-backs for the work. Keep an open question ahead of an answered one. */
export function handBacks(value: unknown, work: string) {
  const list = row(value).handBacks;
  if (!Array.isArray(list)) throw new Error("Invalid hand-backs");
  const byRun: Record<string, NonNullable<HostedReview["handBack"]>> = {};
  for (const h of list.slice(0, 20).map(row)) {
    const run = id(h.run);
    if (!run || id(h.work) !== work || !id(h.id) || !["open", "taken", "continued"].includes(String(h.status))) continue;
    if (!byRun[run] || (h.status === "open" && !byRun[run].open)) {
      byRun[run] = { note: words(h.note, 560), open: h.status === "open" };
    }
  }
  return byRun;
}

export async function readHostedReview(call: Sharing, task: HostedRun, known?: ReturnType<typeof handBacks>,
  finalMessage?: () => Promise<unknown>): Promise<HostedReview> {
  const { run, work, agentId } = task;
  if (!run || !work) throw new Error("Missing hosted run");
  const detail: HostedReview = { items: [], handBack: known?.[run] ?? null, result: null, change: null, incomplete: false,
    finalMessage: null, finalMessageFailed: false };
  const review = task.state === "readyForReview" || task.state === "needsReview";
  const reads = await Promise.allSettled([
    activity(call, run, detail),
    !known && call("workHandBacks", { work }).then(value => { detail.handBack = handBacks(value, work)[run] ?? null; }),
    review && !agentId && call("runQuestionsRead", { work }).then(value => { detail.result = resultQuestion(value, task); }),
    review && task.files > 0 && call("agentChangeRead", { work, ...(agentId ? { agent: agentId } : {}) })
      .then(value => { detail.change = readChange(value, task); }).catch(() => { detail.change = { kind: "failed" }; }),
    finalMessage && finalMessageReadable(task) && finalMessage()
      .then(value => { detail.finalMessage = parseFinalMessage(value); })
      // The engine has none for this run (an older engine, or no words): nothing to show, and nothing failed.
      .catch((error) => { detail.finalMessageFailed = (error as { reason?: unknown } | null)?.reason !== "messageUnavailable"; }),
  ]);
  if (reads.some(read => read.status === "rejected")) detail.incomplete = true;
  return detail;
}

export async function answerResult(call: Sharing, task: HostedRun, result: Result, answer: Decision, note = "") {
  const text = note.trim();
  if (!task.run || task.run !== result.run || task.agentId || !result.answers.includes(answer) ||
      (answer === "refine") !== !!text || text.length > 4000) throw { reason: "invalid_run_question" };
  if (text) checkOutgoing(text);
  const response = await call("runQuestionAnswer", { question: result.id, answer, ...(text ? { note: text } : {}) });
  const receipt = row(row(response).question);
  if (id(receipt.id) !== result.id || id(receipt.run) !== task.run || receipt.answer !== answer ||
      (receipt.status !== "answered" && receipt.status !== "done")) throw { reason: "invalid_answer" };
}

/** The engine needs a local, ended main run and takes the entire accepted work queue. */
export function resultActions(task: HostedRun, caps: { shareReviewSupported: boolean; continueWithGuidanceSupported: boolean },
  steering?: CloudSteering) {
  const ready = !!task.run && !task.agentId && !task.unavailable && !task.answerFailed &&
    task.state === "readyForReview" && task.status?.tone === "review";
  return {
    share: ready && caps.shareReviewSupported && task.files > 0,
    continue: ready && caps.continueWithGuidanceSupported && !!steering?.instructions.some(item => item.queuedForNextRun),
  };
}

const resultProblems: Record<string, string> = {
  noChanges: "This result has no changed files to share.",
  work_not_linked: "This run isn’t linked to a team request.",
  review_needs_capture: "A review needs a picture of the result, and this Mac couldn’t take one.",
  review_already_bound: "This result already has a review. Check the team request.",
  stale_review_version: "The review changed. Check the latest version before sharing again.",
  team_role_not_allowed: "Your team role doesn’t allow you to share this result.",
  pictureUploadFailed: "The review picture didn’t upload. Try sharing this result again.",
  noAcceptedGuidance: "There’s no accepted guidance waiting for the next run.",
  tooManyInstructions: "More than 50 instructions are waiting. Reduce the queue before continuing.",
  stale_instruction: "The guidance changed. Check the latest suggestions before continuing.",
  instruction_closed: "A suggestion is no longer open. Check the remaining guidance.",
  run_question_closed: "Someone already answered this result. Check the latest run.",
  steer_not_allowed: "You don’t have permission to continue this request with guidance.",
  continuationRefused: "The agent couldn’t start another turn. Check the request before trying again.",
  hostNotConfigured: "Set up hosting on this Mac before trying again.",
  reviewUnavailable: "This result is no longer available for review on this Mac.",
  work_not_found: "This team request is no longer available to you.",
  run_lease_lost: "This Mac no longer controls the run. Check the team request.",
  operation_conflict: "Another action changed this result. Check the latest run.",
  update_required: "Update Vix Code to continue.",
  rate_limited: "Too many requests. Wait a moment and try again.",
  hostResultFailed: "This Mac couldn’t confirm the result. Check the run before trying again.",
};

export function resultProblem(error: unknown): string {
  const reason = row(error).reason;
  return typeof reason === "string" && Object.hasOwn(resultProblems, reason)
    ? resultProblems[reason]! : "Check the latest run before trying again.";
}
