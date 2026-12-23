// Pure projection of a lane and its thread into the calm facts a Grid pane renders.
// Every value comes from state or caller-supplied metadata; unknown values stay null and are omitted by the UI.

import type { Tone } from "@vixentio/ui";

import { AGENT_REGISTRY } from "../../model/agentRegistry.ts";
import { agentKindOf, agentVoice, DEFAULT_AGENT, type AgentKind } from "../../model/agents.ts";
import { cloudCost, modelLabel } from "../../model/cloud.ts";
import { plainLine } from "../../model/markdown.ts";
import { laneStateWord, orderLanes, type Lane } from "../../model/request.ts";
import { finishedWithoutChanges, openQuestions, type ChatItem, type Thread } from "../../model/thread.ts";
import { toolParts } from "../../model/toolLine.ts";
import { taskStatusWord, type StateWord } from "../../model/words.ts";
import { CLOUD_HOST, elapsed as formatElapsed, HOST, laneClock, laneFacts, toolOutcome } from "../selectors.ts";

export type { AgentKind };
export type HostKind = "local" | "cloud" | "computer";

export interface ActivityLine {
  id: string;
  kind: "tool" | "question" | "notice" | "agent";
  text: string;
  detail?: string;
  outcome?: "Running" | "Done" | "Failed" | "Denied" | "No result";
  /** True only on an actively running tool line when the lane is live. */
  live: boolean;
}

export interface LaneHost {
  name: string;
  kind: HostKind;
}

export interface LaneSummaryOptions {
  /** Current timestamp in ms for elapsed duration. Defaults to Date.now(). */
  now?: number;
  /** Sibling lanes of the same request, used to determine live waiting and blocked dependencies. */
  allLanes?: readonly Lane[];
  /** Host where the lane runs. Defaults to "This Mac" when omitted; pass null if unknown. */
  host?: { name: string; kind?: HostKind } | string | null;
  /** The agent whose mark and name the pane shows (`claudeCode`, `codex`, …). Inferred from the lane when omitted. */
  agentKind?: AgentKind | null;
  /** Cost label when known (for example "31 Vix" or "Local"). Never invented. */
  cost?: string | null;
  /** Git branch when known. Never invented. */
  branch?: string | null;
  /** Number of trailing activity lines to keep (clamped to 4..6, default 5). */
  maxLines?: number;
}

export interface LaneSummary {
  id: string;
  /** Heading for the pane: the lane's name, or the task/agent name when shown without a Lane. */
  name: string;
  agentMark: AgentKind;
  agentName: string;
  host: LaneHost | null;
  model: string | null;
  status: StateWord;
  /** True while actively working (spinner on current step). */
  live: boolean;
  /** True when the lane is waiting on a human answer or plan approval. */
  needsYou: boolean;
  /** True when waiting on upstream lanes or blocked before starting. */
  waiting: boolean;
  /** True when an upstream dependency failed or stopped. */
  blocked: boolean;
  /** Formatted elapsed time (for example "4m 20s") while the lane's agent works; otherwise null. */
  elapsed: string | null;
  /** Epoch ms when the thread started, or null if unstarted (for live clock updates). */
  started: number | null;
  /** Epoch ms when the thread stopped running, or null while running or unstarted. */
  ended: number | null;
  /** Cost text when known, otherwise null. */
  cost: string | null;
  /** Single-line description of what the lane is doing or waiting on. */
  currentStep: string;
  /** Optional leading action verb when currentStep is a tool step (for mono target styling). */
  currentStepAction: string | null;
  /** Target portion of currentStep when currentStepAction is set, otherwise currentStep. */
  currentStepTarget: string;
  /** Last 4 to 6 activity lines derived from thread events. */
  activity: ActivityLine[];
  /** Names of upstream lanes this lane waits on (or is blocked by). */
  waitingFor: string[];
  /** Honest waiting/blocked sentence (for example "Waits for Refund API"), or null once started. */
  waitingText: string | null;
  /** Plain-word areas or globs declared for this lane. */
  areas: string[];
  /** Lane brief, when available. */
  brief: string | null;
  /** Branch name when known, otherwise null. */
  branch: string | null;
  files: number;
  added: number;
  removed: number;
}

const DEFAULT_MAX_LINES = 5;
const MIN_ACTIVITY_LINES = 4;
const MAX_ACTIVITY_LINES = 6;

const STEP_VERB = /^(Read|Edit|Write|Run|Search|Create|Delete|Update|Check|Open|Test)\s+(.+)$/i;
const STEP_CALL = /^(Read|Edit|Write|Run|Search|Update)\((.+)\)$/i;

export function oneLine(value: string): string {
  const lines = value.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.replace(/\s+/g, " ").trim();
    if (trimmed) return trimmed;
  }
  return "";
}

export function formatNameList(names: readonly string[]): string {
  const clean = names.map((name) => name.trim()).filter(Boolean);
  if (clean.length === 0) return "";
  if (clean.length === 1) return clean[0] ?? "";
  if (clean.length === 2) return `${clean[0]} and ${clean[1]}`;
  return `${clean.slice(0, -1).join(", ")} and ${clean.at(-1)}`;
}

function inferAgentKind(model: string | null, explicit?: AgentKind | null, backend?: string | null, recorded?: string | null): AgentKind {
  if (explicit) return explicit;
  // The lane's own agent (chosen at start, then as the engine recorded it) is the truth; the rest are older lanes' hints.
  const known = agentKindOf(recorded) ?? agentKindOf(backend);
  if (known) return known;
  const hinted = model ? AGENT_REGISTRY.find((entry) => entry.modelHint?.test(model)) : undefined;
  return hinted?.id ?? DEFAULT_AGENT;
}

function inferHostKind(name: string): HostKind {
  const lower = name.toLowerCase();
  if (lower === "cloud") return "cloud";
  if (lower === HOST.toLowerCase() || lower === "local") return "local";
  return "computer";
}

function resolveHost(option: LaneSummaryOptions["host"]): LaneHost | null {
  if (option === null) return null;
  if (option === undefined) return { name: HOST, kind: "local" };
  if (typeof option === "string") {
    const trimmed = option.trim();
    if (!trimmed) return null;
    return { name: trimmed, kind: inferHostKind(trimmed) };
  }
  const trimmed = option.name.trim();
  if (!trimmed) return null;
  return { name: trimmed, kind: option.kind ?? inferHostKind(trimmed) };
}

function splitStep(step: string): { action: string | null; target: string } {
  const clean = oneLine(step);
  if (!clean || !toolParts(clean).target) return { action: null, target: clean };
  const callMatch = STEP_CALL.exec(clean);
  if (callMatch && callMatch[1] && callMatch[2]) {
    return { action: callMatch[1], target: callMatch[2].trim() };
  }
  const verbMatch = STEP_VERB.exec(clean);
  if (verbMatch && verbMatch[1] && verbMatch[2]) {
    return { action: verbMatch[1], target: verbMatch[2].trim() };
  }
  return { action: null, target: clean };
}

function resolveWaiting(lane: Lane | null | undefined, allLanes?: readonly Lane[]): {
  blocked: boolean;
  waitingFor: string[];
  waitingText: string;
} {
  if (!lane) {
    return { blocked: false, waitingFor: [], waitingText: "Waiting" };
  }
  if (allLanes && allLanes.length > 0) {
    const order = orderLanes(allLanes);
    const blocked = order.blocked.find((entry) => entry.lane.id === lane.id);
    if (blocked) {
      return {
        blocked: true,
        waitingFor: [...blocked.blockedBy],
        waitingText: `Blocked by ${formatNameList(blocked.blockedBy)}`,
      };
    }
    const waiting = order.waiting.find((entry) => entry.lane.id === lane.id);
    if (waiting) {
      return {
        blocked: false,
        waitingFor: [...waiting.waitingOn],
        waitingText: `Waits for ${formatNameList(waiting.waitingOn)}`,
      };
    }
    return { blocked: false, waitingFor: [], waitingText: "Ready to start" };
  }
  if (lane.dependsOn.length > 0) {
    return {
      blocked: false,
      waitingFor: [...lane.dependsOn],
      waitingText: `Waits for ${formatNameList(lane.dependsOn)}`,
    };
  }
  return { blocked: false, waitingFor: [], waitingText: "Ready to start" };
}

function buildActivity(items: readonly ChatItem[], active: boolean, needsYou: boolean, maxLines: number): ActivityLine[] {
  const limit = Math.min(MAX_ACTIVITY_LINES, Math.max(MIN_ACTIVITY_LINES, Math.round(maxLines)));
  const lines: ActivityLine[] = [];
  for (const item of items) {
    if (item.kind === "you") continue;
    if (item.kind === "tool") {
      const text = oneLine(item.summary);
      if (!text) continue;
      const outcome = toolOutcome(item, active);
      const detail = item.reason ? oneLine(item.reason) : undefined;
      lines.push({
        id: item.id,
        kind: "tool",
        text,
        detail: detail || undefined,
        outcome,
        live: outcome === "Running" && !needsYou,
      });
      continue;
    }
    if (item.kind === "question") {
      const summary = plainLine(item.summary);
      const text = item.resolved ? `${item.unanswered ? "Not answered" : "Answered"}: ${summary || "Permission request"}` : summary || "Permission request";
      const detail = !item.resolved ? plainLine(item.reason) || "Waiting for your answer" : undefined;
      lines.push({
        id: item.id,
        kind: "question",
        text,
        detail,
        live: false,
      });
      continue;
    }
    if (item.kind === "notice") {
      const text = oneLine(item.text);
      if (!text) continue;
      lines.push({
        id: item.id,
        kind: "notice",
        text,
        outcome: item.tone === "failed" ? "Failed" : undefined,
        live: false,
      });
      continue;
    }
    if (item.kind === "agent") {
      const text = plainLine(item.text);
      if (!text) continue;
      lines.push({
        id: item.id,
        kind: "agent",
        text,
        live: false,
      });
    }
  }
  return lines.slice(-limit);
}

function resolveCurrentStep(
  thread: Thread,
  status: StateWord,
  active: boolean,
  needsYou: boolean,
): string {
  if (thread.stopping) return "Stopping the agent";
  if (needsYou) {
    const questions = openQuestions(thread);
    const latest = questions.at(-1);
    if (latest) {
      const text = plainLine(latest.summary);
      if (text) return text;
    }
    if (thread.task?.attention === "planApproval") {
      return "Review and approve the plan";
    }
    return "Waiting for your answer";
  }
  if (status.tone === "failed") {
    const failureMsg = thread.task?.failure?.message ? oneLine(thread.task.failure.message) : "";
    if (failureMsg) return failureMsg;
    for (let i = thread.items.length - 1; i >= 0; i -= 1) {
      const item = thread.items[i];
      if (item?.kind === "notice" && item.tone === "failed") {
        const text = oneLine(item.text);
        if (text) return text;
      }
    }
    return "Stopped with an error";
  }
  if (thread.task?.status === "stopped") return "Stopped";
  if (status.tone === "review") return "Ready for review";
  if (status.tone === "done") return "Finished";

  // Live or queued thread: prefer an in-flight tool, then the latest tool/agent event, then the status word.
  if (active) {
    for (let i = thread.items.length - 1; i >= 0; i -= 1) {
      const item = thread.items[i];
      if (item?.kind === "tool" && item.succeeded === undefined && item.allowed !== false) {
        const text = oneLine(item.summary);
        if (text) return text;
      }
    }
  }
  for (let i = thread.items.length - 1; i >= 0; i -= 1) {
    const item = thread.items[i];
    if (!item || item.kind === "you") continue;
    if (item.kind === "tool") {
      const text = oneLine(item.summary);
      if (text) return text;
    } else if (item.kind === "agent") {
      const text = plainLine(item.text);
      if (text) return text;
    }
  }
  return status.word;
}

/**
 * Pure summary of a lane for a Grid pane.
 * Pass `thread` (or `null` before the lane starts) and `lane` (optional when summarizing a standalone thread).
 */
export function laneSummary(
  thread: Thread | null,
  lane?: Lane | null,
  options: LaneSummaryOptions = {},
): LaneSummary {
  const now = options.now ?? Date.now();
  const model = thread?.task?.model?.trim() || lane?.cloud?.model?.trim() || null;
  const agentMark = inferAgentKind(model, options.agentKind, thread?.cloud?.backend ?? lane?.cloud?.backend, thread?.agent ?? lane?.agent);
  const agentName = agentVoice(agentMark);
  const host = options.host === undefined && (thread?.cloud || lane?.cloud)
    ? { name: CLOUD_HOST, kind: "cloud" as const }
    : resolveHost(options.host);
  const cost = options.cost !== undefined
    ? (options.cost?.trim() || null)
    : (thread?.cloud
      ? cloudCost(thread.cloud)
      : (lane?.cloud ? cloudCost({ costMilli: null, capMilli: lane.cloud.capMilli }) : null));
  const branch = options.branch?.trim() || null;
  const areas = lane ? [...lane.areas] : [];
  const brief = lane?.brief ? oneLine(lane.brief) : null;
  const id = lane?.id ?? thread?.id ?? "";

  if (!thread) {
    if (lane?.cancelled) {
      const name = lane.name.trim() || agentName;
      return {
        id,
        name,
        agentMark,
        agentName,
        host,
        model: null,
        status: taskStatusWord("stopped"),
        live: false,
        needsYou: false,
        waiting: false,
        blocked: false,
        elapsed: null,
        started: null,
        ended: null,
        cost,
        currentStep: "Stopped",
        currentStepAction: null,
        currentStepTarget: "Stopped",
        activity: [],
        waitingFor: [],
        waitingText: null,
        areas,
        brief,
        branch,
        files: 0,
        added: 0,
        removed: 0,
      };
    }
    const wait = resolveWaiting(lane, options.allLanes);
    let status: StateWord;
    if (lane?.baseConflict) {
      status = taskStatusWord("", "permission");
    } else if (lane && options.allLanes && options.allLanes.length > 0) {
      status = laneStateWord(lane, options.allLanes);
    } else if (lane?.started) {
      status = { word: "Starting", tone: "running" };
    } else if (wait.blocked) {
      status = { word: "Blocked", tone: "waiting" };
    } else if (wait.waitingFor.length > 0) {
      status = { word: "Waiting", tone: "waiting" };
    } else {
      status = { word: "Queued", tone: "waiting" };
    }
    const name = lane?.name.trim() || agentName;
    const step = lane?.baseConflict ? "Earlier changes conflict" : lane?.started ? "Starting the agent" : wait.waitingText;
    return {
      id,
      name,
      agentMark,
      agentName,
      host,
      model: model ? modelLabel(model) : null,
      status,
      live: status.tone === "running",
      needsYou: !!lane?.baseConflict,
      waiting: !lane?.started && !lane?.baseConflict,
      blocked: wait.blocked,
      elapsed: null,
      started: null,
      ended: null,
      cost,
      currentStep: step,
      currentStepAction: null,
      currentStepTarget: step,
      activity: [],
      waitingFor: wait.waitingFor,
      waitingText: lane?.started || lane?.baseConflict ? null : wait.waitingText,
      areas,
      brief,
      branch,
      files: 0,
      added: 0,
      removed: 0,
    };
  }

  const facts = laneFacts(thread);
  const status: StateWord = facts.status;
  const needsYou = status.tone === "needs-you";
  const live = facts.active && !needsYou && !thread.stopping && status.tone === "running";
  const currentStep = resolveCurrentStep(thread, status, facts.active, needsYou);
  const split = live || needsYou ? splitStep(currentStep) : { action: null, target: currentStep };
  const activity = buildActivity(thread.items, facts.active, needsYou, options.maxLines ?? DEFAULT_MAX_LINES);
  const files = finishedWithoutChanges(thread) ? 0 : Math.max(thread.task?.files ?? 0, thread.written.length);
  const added = thread.task?.added ?? 0;
  const removed = thread.task?.removed ?? 0;
  const name = lane?.name.trim() || thread.task?.title?.trim() || agentName;
  // A clock only while the agent works, as the tree, the lane's header and the plan show it.
  const clock = laneClock(facts, !!lane?.gone);

  return {
    id,
    name,
    agentMark,
    agentName,
    host,
    model: model ? modelLabel(model) : null,
    status,
    live,
    needsYou,
    waiting: false,
    blocked: false,
    elapsed: clock ? formatElapsed(clock, now) : null,
    started: facts.started,
    ended: facts.ended,
    cost,
    currentStep,
    currentStepAction: split.action,
    currentStepTarget: split.target,
    activity,
    waitingFor: [],
    waitingText: null,
    areas,
    brief,
    branch,
    files,
    added,
    removed,
  };
}
