// What the command palette and the native menu offer, built only from the store's state. Pure: no React, no DOM, so
// every item and every "can't now, because" is tested (tests/palette.test.ts). Nothing here is sample data; an item
// exists only because a request, a lane, a question or a command exists.

import type { Tone } from "@vixentio/ui";

import { REVIEW_ON_WEB } from "../../model/cloudWords.ts";
import { offersMessageAll } from "../../model/messageAll.ts";
import { reviewable } from "../../model/publication.ts";
import { laneAgent, laneStage, laneStateWord, needsYouItems, summariseRequest, visiblePublication, type NeedsYouItem, type Request } from "../../model/request.ts";
import { previousCheckpoint, rewindBlocker, type RewindContext } from "../../model/turns.ts";
import { requestLayout, type State } from "../../store.ts";
import { canUseGrid } from "../grid/switchLogic.ts";
import { agentNameFor, CLOUD_HOST, HOST, INBOX_GROUPS, inboxItems, laneFacts, requestTitle, requestTree } from "../selectors.ts";
import { THIS_HOST } from "../../model/words.ts";
import { agentKindOf, agentName } from "../../model/agents.ts";
import { resumable } from "../../model/restore.ts";
import { newAgentsBlocked, restartBlocked } from "../../model/engineHealth.ts";
import { commandBlocked, laneFeature } from "../../model/engineFeatures.ts";
import { clipAtWord } from "../../model/treeText.ts";
import { pauseWatched } from "../../model/laneControls.ts";
import { accountsFor, toolkitName, TOOLKITS } from "../../model/connectedAccounts.ts";
import { ACCOUNT_TEMPLATES, statusLine, TEMPLATES } from "../../model/localBots.ts";
import { checklistHidden } from "../../model/onboarding.ts";
import { previewRow } from "../../model/pickedElement.ts";
import { serverControls } from "../../model/environment.ts";
import { botState } from "../../model/bots.ts";
import { canRunNow, routineRights } from "../../model/routineEdit.ts";
import type { SettingsSection, View } from "../../store.ts";
import { besideView, terminalProject } from "../../model/terminalTabs.ts";
import { commandsFor, type SavedCommand } from "../../terminal/savedCommands.ts";
import { matchTier, rankGoTo } from "./goto.ts";
import type { ShortcutId } from "../shortcuts.ts";
import { rankText } from "./fuzzy.ts";
import { EMPTY_HISTORY, stepBack, stepForward } from "../../model/history.ts";
import { delivered } from "../../model/pushOnly.ts";

/** The project a new terminal opens in now, or null with none on this computer. */
export function projectOfTerminal(state: CommandState): string | null {
  const beside = besideView<View>(state.view, state.history ?? EMPTY_HISTORY, state, { kind: "new" });
  return terminalProject(state.view, beside, { projects: state.projects, requests: state.requests, terminalPages: state.terminalPages ?? [], composing: state.composing ?? null });
}

/** The project's terminal tab the person was on last, else its first; null when it has none. */
export function lastTerminal(state: CommandState, project: string | null): string | null {
  const mine = (state.terminalPages ?? []).filter((page) => page.project === project).map((page) => page.id);
  const visited = [...(state.history ?? EMPTY_HISTORY).back].reverse().find((view) => view.kind === "terminal" && mine.includes(view.id));
  return visited?.kind === "terminal" ? visited.id : mine[0] ?? null;
}

/** The followed lane's terminal can open: a started lane whose copy is on this computer. */
export function laneWithTerminal(state: CommandState): string | null {
  const request = currentRequest(state);
  const lane = request?.lanes.find((item) => item.threadId === request.followed);
  return lane?.thread?.task && !lane.thread.cloud && !lane.gone ? lane.threadId : null;
}

/** Command ids, shared with the native menu's item ids (src-tauri/src/menu.rs). */
export const COMMAND_IDS = [
  "new-request", "toggle-grid", "show-split", "next-lane", "previous-lane", "stop-lane", "stop-all", "answer-first",
  "answer-second", "approve-plan", "open-review", "publish", "settings", "hosting-settings", "add-project", "sign-out",
  "open-window", "toggle-sidebar", "palette", "shortcuts", "raw-view", "terminal", "new-terminal", "machine-terminal", "close-terminal", "next-tab", "previous-tab", "open-editor", "open-terminal", "reveal-copy",
  "rewind-last-turn", "undo-rewind", "turn-diff", "message-all", "rename-request", "request-notes", "remove-request", "restart-engine", "resume-lane", "go-needs-you", "go-team-work", "go-bots",
  "pause-lane", "continue-lane", "side-chat", "continue-with-agent",
  "fork-last-turn", "open-preview", "reload-preview", "pick-element", "close-preview", "show-diff", "show-activity",
  "dev-server", "open-dev-preview",
  "find-in-lane", "search-sessions", "go-back", "go-forward", "big-terminal", "send-feedback", "export-diagnostics",
  "zoom-in", "zoom-out", "zoom-reset",
] as const;
export type CommandId = (typeof COMMAND_IDS)[number];

export const isCommandId = (value: unknown): value is CommandId =>
  typeof value === "string" && (COMMAND_IDS as readonly string[]).includes(value);

export type PaletteGroup = "recent" | "projects" | "needs-you" | "requests" | "lanes" | "goto" | "lane" | "bots" | "commands";
export const GROUP_LABELS: Record<PaletteGroup, string> = {
  recent: "Recent requests",
  projects: "Recent projects",
  "needs-you": "Needs you",
  requests: "Requests",
  lanes: "Lanes",
  goto: "Go to",
  lane: "This lane",
  bots: "Bots",
  commands: "App",
};
/** With words typed: what waits on the person first, then what's found by name, then commands. */
const GROUP_ORDER: readonly PaletteGroup[] = ["needs-you", "requests", "lanes", "goto", "lane", "bots", "commands"];
/** With nothing typed (Jump to): the bots, the requests and lanes opened last and the projects
 *  worked in last, then what waits on the person, this lane and the app's commands. */
const IDLE_ORDER: readonly PaletteGroup[] = ["bots", "recent", "projects", "needs-you", "lane", "commands"];
/** Found by name only (rankGoTo): with no query these groups show nothing (Recent requests stands for them). */
const NAMED_GROUPS: ReadonlySet<PaletteGroup> = new Set(["requests", "lanes", "goto"]);
/** How many rows Recent requests and Recent projects keep. */
export const RECENT_SHOWN = 6;
export const PROJECTS_SHOWN = 4;
/** With nothing typed, Bots lists the four that ran last; typing finds every one. */
export const BOTS_SHOWN = 4;

export type PaletteTarget =
  | { kind: "command"; command: CommandId }
  | { kind: "showChecklist" }
  | { kind: "request"; requestId: string }
  | { kind: "lane"; requestId: string; threadId: string }
  | { kind: "asks" }
  | { kind: "bots" }
  | { kind: "newBot" }
  | { kind: "bot"; botId: string }
  | { kind: "goal"; goalId: string }
  | { kind: "savedCommand"; commandId: string }
  | { kind: "savedCommands" }
  | { kind: "newGoal" }
  | { kind: "archivedGoals" }
  | { kind: "runBot"; botId: string }
  | { kind: "usage" }
  /** Search sessions with the words the palette holds (Palette.tsx). */
  | { kind: "searchSessions"; query: string }
  | { kind: "tasks" }
  | { kind: "automations" }
  | { kind: "memory"; share: string; project: string }
  | { kind: "settings"; section: SettingsSection }
  | { kind: "botTab"; botId: string; tab: "sources" | "settings" }
  | { kind: "stopBot"; botId: string }
  | { kind: "newBotFrom"; template: (typeof TEMPLATES)[number]["id"] }
  | { kind: "routine"; routineId: string }
  | { kind: "routineRun"; routineId: string }
  | { kind: "routinePause"; routineId: string }
  | { kind: "routineResume"; routineId: string }
  | { kind: "newRoutine"; share: string };

export interface PaletteItem {
  /** Unique within one list. */
  id: string;
  group: PaletteGroup;
  label: string;
  /** Quiet words on the right: a project, a lane, a reason. */
  detail?: string;
  /** A status dot, for requests, lanes and questions. */
  tone?: Tone;
  shortcut?: ShortcutId;
  /** Set when it can't run now: the reason, in a few words. */
  disabled?: string;
  /** Extra words the ranker matches but the row doesn't show. */
  keywords?: string;
  /** A bot's face instead of a dot: a bot on this computer by id, or a team bot by its seed. */
  face?: { bot: string } | { seed: string };
  /** Listed only once the person types: a bot's or a routine's own actions, so the empty list stays short. */
  typed?: boolean;
  /** For things found by name: what it is (each kind keeps at most eight) and when it last changed. */
  kind?: string;
  recent?: number;
  /** Listed only while nothing is typed: Recent requests and Recent projects (typing finds each thing in its own group). */
  idle?: true;
  /** When it last changed or ran, ms: the row's age, in mono after its name. */
  at?: number;
  /** Where it is, as a quiet pill at the right: a project, "project · request", this computer. */
  place?: string;
  /** The agent whose mark the row shows (an agent id), or the planner's mark for a request of several agents. */
  mark?: string;
  target: PaletteTarget;
}

export type CommandState = Pick<State,
  "account" | "localOnly" | "view" | "requests" | "order" | "projects" | "environments" | "layouts" | "host" | "moves"> &
  Partial<Pick<State, "goals" | "checklistPreference" | "checkpoints" | "engine" | "inboxDone" | "laneControls" | "localBots" | "previewWindows" | "bots" | "recent" | "history" | "terminalPages" | "composing" | "projectGroups" | "teamProjects" | "teamMemory">>;

export interface CommandEnv {
  state: CommandState;
  sidebarHidden: boolean;
  /** Drawn in an extra window: what belongs to the main one can't run there. */
  extra?: boolean;
  /** Whether the page in front can have a window of its own: the reason it can't, or whether it has one already. */
  window?: { words: string | null; held: boolean };
  /** The commands the person saved for terminals (terminal/savedCommands.ts). */
  saved?: readonly SavedCommand[];
}

const signedInOrLocal = ({ account, localOnly }: CommandState) => !!account && (account.signedIn || localOnly);
const signedIn = ({ account, localOnly }: CommandState) => !!account?.signedIn && !localOnly;

export function currentRequest(state: Pick<CommandState, "view" | "requests">): Request | undefined {
  return state.view.kind === "thread" ? state.requests[state.view.id] : undefined;
}

/** The row j / k moves to: the tree's order, including lanes that haven't started. */
export function adjacentRow(state: Pick<CommandState, "view" | "requests" | "order" | "projects" | "projectGroups">, direction: 1 | -1) {
  const { rows } = requestTree(state);
  const request = currentRequest(state);
  const selected = request?.id ?? null;
  const followed = request?.followed ?? null;
  const index = rows.findIndex((row) => row.id === selected && row.thread === followed);
  return rows[direction === 1 ? index + 1 : index < 0 ? rows.length - 1 : index - 1] ?? null;
}

/** The question A and D answer: the first one in the request on screen, as the thread shows it. */
export function openQuestion(state: Pick<CommandState, "view" | "requests">) {
  const request = currentRequest(state);
  if (!request) return null;
  const item = needsYouItems(request).find((candidate) => candidate.kind === "permission");
  if (!item || item.kind !== "permission" || !item.threadId) return null;
  const thread = request.lanes.find((lane) => lane.threadId === item.threadId)?.thread;
  if (!thread) return null;
  const cloud = thread.cloud?.questions.find((question) => question.id === item.questionId) ?? null;
  return { request, item, thread, cloud };
}

const CLOUD_ANSWER_WORDS: Record<string, string> = {
  allow_once: "Allow once", allow_always: "Always allow", deny: "Deny", approve: "Approve", decline: "Decline",
  accept: "Accept", revert: "Revert", publish: "Publish",
};
const NEGATIVE = new Set(["deny", "decline", "revert"]);

/**
 * The answers A and D give, as the question card shows them: A is the first answer, D the one that says no.
 * Null where the card has no such key (a result has no "no" to refine).
 */
export function questionAnswers(question: NonNullable<ReturnType<typeof openQuestion>>) {
  if (!question.cloud) return { first: { answer: "allowOnce", word: "Allow once" }, second: { answer: "deny", word: "Deny" } } as const;
  const [first] = question.cloud.answers;
  const second = question.cloud.answers.find((answer) => NEGATIVE.has(answer));
  return {
    first: first && first !== "refine" ? { answer: first, word: CLOUD_ANSWER_WORDS[first] ?? first } : null,
    second: second ? { answer: second, word: CLOUD_ANSWER_WORDS[second] ?? second } : null,
  };
}

/** A plan waiting for approval in the request on screen: the request's own, or the followed (else first) lane's. */
export function pendingPlan(state: Pick<CommandState, "view" | "requests">) {
  const request = currentRequest(state);
  if (!request) return null;
  if (request.phase === "awaitingApproval" && (request.acrossPlan || request.proposal?.status === "planned")) return { kind: "request" as const, request };
  const lanes = [...request.lanes].sort((a, b) => Number(b.threadId === request.followed) - Number(a.threadId === request.followed));
  const lane = lanes.find((candidate) => candidate.thread?.task?.attention === "planApproval" && candidate.thread.task.plan &&
    !candidate.thread.stopping);
  return lane?.thread ? { kind: "lane" as const, request, thread: lane.thread, name: lane.name } : null;
}

/** The agent whose mark a lane's row shows; none for a cloud backend that isn't an agent id. */
const laneMarkOf = (lane: Request["lanes"][number]) => (lane.cloud && !agentKindOf(lane.cloud.backend) ? undefined : laneAgent(lane));

/** The mark a request of several agents shows: the planner's (AgentMarks.tsx's AgentMark), as its tab does. */
export const PLANNER_MARK = "planner";

const clip = (text: string, limit = 64) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > limit ? line.slice(0, limit - 1).trimEnd() + "…" : line;
};

interface CommandSpec {
  label: string;
  shortcut?: ShortcutId;
  detail?: string;
  disabled?: string;
  keywords?: string;
}

/** Every command with its label and, when it can't run now, why. */
export function commandSpecs(env: CommandEnv): Record<CommandId, CommandSpec> {
  const { state } = env;
  const ready = signedInOrLocal(state);
  const request = ready ? currentRequest(state) : undefined;
  const noRequest = "Open a request first";
  const grid = request ? requestLayout(state, request.id) === "grid" : false;
  const canGrid = !!request && canUseGrid(request.lanes.length);
  const lane = request?.lanes.find((item) => item.threadId === request.followed);

  let stopLane: string | undefined;
  if (!request) stopLane = noRequest;
  else if (!lane?.thread) stopLane = "Follow a running lane";
  else if (lane.thread.stopping) stopLane = "Stopping";
  else if (!["running", "needs-you"].includes(laneStage(lane, request.lanes))) stopLane = "This lane isn't running";

  // Resume goes on where a stopped agent left off (`thread.resume`), on this computer only.
  let resumeLane: string | undefined;
  if (!request) resumeLane = noRequest;
  else if (!lane?.thread) resumeLane = "Follow a stopped lane";
  else if (lane.thread.stopping) resumeLane = "Stopping";
  else if (!resumable(lane)) resumeLane = "This lane isn't stopped";

  // Pause, side chats and Continue with another agent (engine 1.10): the followed lane on this computer.
  const here = lane?.thread && !lane.thread.cloud && !lane.cloud && !lane.gone ? lane.thread : null;
  const pauses = !!here && laneFeature(state.engine, "pause");
  const paused = here ? state.laneControls?.[here.id]?.pause ?? null : null;
  let pauseLane: string | undefined = stopLane;
  if (!pauseLane && !laneFeature(state.engine, "pause")) pauseLane = "Update the engine first";
  else if (!pauseLane && !here) pauseLane = `Only for lanes on ${THIS_HOST.inSentence}`;
  else if (!pauseLane && pauseWatched(paused)) pauseLane = paused === "held" ? "Already paused" : "Pausing";
  else if (!pauseLane && !here?.task) pauseLane = "This lane isn't running";
  const continueLane = !request ? noRequest : !lane?.thread ? "Follow a paused lane" : pauseWatched(paused) ? undefined : "This lane isn't paused";
  let sideChat: string | undefined = !request ? noRequest : !lane?.thread ? "Follow a lane first" : undefined;
  if (!sideChat && !laneFeature(state.engine, "sideChat")) sideChat = "Update the engine first";
  else if (!sideChat && !here) sideChat = `Only for lanes on ${THIS_HOST.inSentence}`;
  else if (!sideChat && !here?.task) sideChat = "The lane hasn't started yet";
  let reassign: string | undefined = !request ? noRequest : !lane?.thread ? "Follow a lane first" : undefined;
  if (!reassign && !laneFeature(state.engine, "fork")) reassign = "Update the engine first";
  else if (!reassign && !here) reassign = `Only for lanes on ${THIS_HOST.inSentence}`;
  else if (!reassign && request?.localTeam) reassign = "A team request's review is the team's";
  else if (!reassign && (!here?.task || here.forkWaiting)) reassign = "The lane hasn't started yet";

  const counts = request ? summariseRequest(request).counts : null;
  let stopAll: string | undefined;
  if (!request) stopAll = noRequest;
  else if (request.phase !== "active" || !counts || !(counts.running || counts.needsYou || counts.waiting || counts.ready))
    stopAll = "Nothing is running";

  const question = ready ? openQuestion(state) : null;
  const answers = question && questionAnswers(question);
  const answerDetail = question ? `${question.item.laneName} · ${clip(question.item.summary, 48)}` : undefined;
  const noQuestion = request ? "No open question here" : noRequest;
  const answerProblem = !question ? noQuestion : question.thread.stopping ? "Stopping" : undefined;

  const plan = ready ? pendingPlan(state) : null;
  const planDetail = plan?.kind === "request" && plan.request.proposal?.status === "planned"
    ? `${plan.request.proposal.agents.length} agents` : plan?.kind === "lane" ? plan.name : undefined;

  const facts = lane?.thread ? laneFacts(lane.thread) : null;
  const publication = request && visiblePublication(request);
  const canReview = !!request && (reviewable(request) || !!publication || !!facts?.hasDiff);

  let publish: string | undefined;
  const publishRefused = commandBlocked(state.engine, "publish");
  if (!request) publish = noRequest;
  else if (delivered(publication)) publish = "Already published";
  else if (publishRefused) publish = publishRefused;
  else if (!publication) publish = canReview ? "Open review first" : "Nothing to publish yet";
  else if (publication.status === "publishing") publish = "Publishing";
  else if (publication.status !== "ready" || !reviewable(request) || !publication.title.trim()) publish = "Not ready to publish";
  else if (needsYouItems(request).some((item) => item.kind === "permission")) publish = "A question is open";

  // Raw view and Big terminal act on the followed lane. A lane's terminal needs its copy on this computer; with none in
  // front, Terminal is the project folder's (model/terminalTabs.ts).
  const followed = !request ? noRequest : lane?.thread ? undefined : "Follow a lane first";
  let wheel = followed;
  if (!wheel && !here) wheel = `Only for lanes on ${THIS_HOST.inSentence}`;
  else if (!wheel && !lane?.thread?.task) wheel = "The lane's copy isn't ready";

  // Rewind and a turn's diff act on the followed lane's checkpoints, on this computer only.
  const local = !followed && lane?.thread && !lane.thread.cloud ? lane.thread : null;
  const marks = local ? state.checkpoints?.[local.id] : undefined;
  const rewindContext: RewindContext = {
    lane: marks?.turns, unsupported: !!marks?.unsupported, taskState: local?.task?.state ?? null, busy: !!marks?.busy,
  };
  const back = previousCheckpoint(marks?.turns);
  const onThisComputer = followed ?? (local ? undefined : `Only for lanes on ${THIS_HOST.inSentence}`);
  let rewindLast = onThisComputer;
  if (!rewindLast) {
    if (back !== null) rewindLast = rewindBlocker(rewindContext, back) ?? undefined;
    else if (marks?.turns?.turns.length) rewindLast = "Already at the start";
    else rewindLast = rewindBlocker(rewindContext, 0) ?? "No checkpoint yet";
  }
  let undoRewind = onThisComputer;
  if (!undoRewind) undoRewind = !marks?.last || marks.last.undone ? "No rewind to undo" : rewindBlocker(rewindContext, marks.last.from) ?? undefined;
  let turnDiff = onThisComputer;
  if (!turnDiff && !marks?.turns?.turns.length) turnDiff = marks?.unsupported ? "Update Vix Code's engine to rewind" : "No checkpoint yet";

  // Fork from here… on the newest checkpoint, as the turn's own menu offers it (Turns.tsx).
  const turns = marks?.turns?.turns ?? [];
  const lastTurn = turns.length ? Math.max(...turns.map((turn) => turn.number)) : null;
  let forkLast = onThisComputer;
  if (!forkLast && !laneFeature(state.engine, "fork")) forkLast = "Update the engine first";
  else if (!forkLast && request?.localTeam) forkLast = "A team request's review is the team's";
  else if (!forkLast && lastTurn === null) forkLast = "No checkpoint yet";

  // The lane's preview window (Environment.tsx's row): offered only in the states its buttons are.
  const laneEnv = lane?.thread ? state.environments.lanes[lane.threadId] : undefined;
  const windows = state.previewWindows;
  const previewLane = lane && windows ? windows.lanes[lane.threadId] : undefined;
  const row = laneEnv && windows ? previewRow(laneEnv, windows.support, previewLane, lane ? windows.picked?.[lane.threadId]?.length ?? 0 : 0) : { kind: "hidden" as const };
  const noWindow = "The preview window isn't open";
  const openPreview = row.kind === "closed" ? previewLane?.busy ? "Opening" : undefined
    : row.kind === "open" ? "Already open" : row.kind === "hidden" ? "No preview here" : row.line;
  const pickElement = row.kind !== "open" ? noWindow : !row.pick.available ? row.pick.line ?? "Not available" : row.picking ? "Picking" : undefined;

  // The lane's dev server (Environment.tsx): Start or Stop server, and Open preview while it runs.
  const server = laneEnv ? serverControls(laneEnv) : null;
  const serverPending = !!lane && state.environments.prompts.some((prompt) => prompt.thread === lane.threadId);
  const devServer = !server?.action ? "No dev server here" : laneEnv?.busy || serverPending ? "Working" : undefined;
  const devPreview = !server?.open ? "The dev server isn't running" : laneEnv?.busy ? "Working" : undefined;

  const pages = state.terminalPages ?? [];
  const onTerminal = state.view.kind === "terminal";
  const terminalIn = ready ? projectOfTerminal(state) : null;
  const terminalProjectName = state.projects.find((project) => project.id === terminalIn)?.name;
  const tabStep = pages.length ? undefined : "No terminal tab is open";

  // Restart engine: Rust refuses it while the engine isn't running, a Publish runs or a move to the cloud seals.
  const restartEngine = restartBlocked({
    engine: state.engine ?? { state: "starting" },
    publishing: Object.values(state.requests).some((item) => item.publication?.status === "publishing"),
    moving: state.moves.pending,
  });
  const engineBlocked = state.engine ? newAgentsBlocked(state.engine) : null;

  // Back and Forward: where the work area has been this session (model/history.ts).
  const history = state.history ?? EMPTY_HISTORY;
  const canGoBack = ready && stepBack(history, state.view, state) !== null;
  const canGoForward = ready && stepForward(history, state.view, state) !== null;

  // An extra window keeps to its request's lanes, and to its one page.
  const near = (direction: 1 | -1) => {
    const row = ready ? adjacentRow(state, direction) : null;
    return row && (!env.extra || row.id === request?.id) ? row : null;
  };
  const next = near(1);
  const previous = near(-1);
  const mainOnly = env.extra ? "In the main window" : undefined;
  const signInFirst = "Sign in first";

  return {
    "new-request": { label: "New request", shortcut: "newRequest", disabled: ready ? undefined : signInFirst },
    "go-back": { label: "Go back", shortcut: "goBack", keywords: "history previous place", disabled: mainOnly ?? (canGoBack ? undefined : "Nowhere to go back to") },
    "go-forward": { label: "Go forward", shortcut: "goForward", keywords: "history next place", disabled: mainOnly ?? (canGoForward ? undefined : "Nowhere to go forward to") },
    // What was said in any session on this computer (SessionSearch.tsx).
    "search-sessions": { label: "Search sessions", shortcut: "searchSessions", keywords: "find chats messages history conversations words text claude code codex",
      disabled: mainOnly ?? (ready ? undefined : signInFirst) },
    "toggle-grid": {
      label: grid ? "Show Split" : "Show Grid", shortcut: "grid", keywords: "view layout split grid",
      disabled: canGrid ? undefined : request ? "Needs two or more agents" : noRequest,
    },
    "show-split": {
      label: "Show Split", keywords: "view layout",
      disabled: !request ? noRequest : grid ? undefined : "Already in Split",
    },
    "next-lane": { label: "Follow next lane", shortcut: "nextLane", keywords: "down", disabled: next ? undefined : "No next lane" },
    "previous-lane": {
      label: "Follow previous lane", shortcut: "previousLane", keywords: "up", disabled: previous ? undefined : "No previous lane",
    },
    "stop-lane": { label: lane ? `Stop ${lane.name}` : "Stop lane", detail: lane && !stopLane ? requestTitle(request!) : undefined,
      shortcut: pauses ? undefined : "stopLane", keywords: "stop lane cancel", disabled: stopLane },
    "resume-lane": { label: lane ? `Resume ${lane.name}` : "Resume lane", detail: lane && !resumeLane ? requestTitle(request!) : undefined,
      shortcut: pauses && pauseWatched(paused) ? undefined : "resumeLane", keywords: "resume continue go on", disabled: resumeLane },
    "pause-lane": { label: lane ? `Pause ${lane.name}` : "Pause lane", detail: lane && !pauseLane ? requestTitle(request!) : undefined,
      shortcut: pauses ? "stopLane" : undefined, keywords: "pause hold wait lane", disabled: pauseLane },
    "continue-lane": { label: lane ? `Continue ${lane.name}` : "Continue lane", detail: lane && !continueLane ? requestTitle(request!) : undefined,
      shortcut: pauseWatched(paused) ? "resumeLane" : undefined, keywords: "continue unpause go on", disabled: continueLane },
    "side-chat": { label: "Ask about this work", detail: lane && !sideChat ? lane.name : undefined,
      keywords: "side chat question ask /side why", disabled: sideChat },
    "continue-with-agent": { label: "Continue with another agent…", detail: lane && !reassign ? lane.name : undefined,
      keywords: "reassign fork agent codex gemini claude switch", disabled: reassign },
    "stop-all": { label: "Stop all", keywords: "stop every lane cancel", detail: stopAll ? undefined : requestTitle(request!), disabled: stopAll },
    "message-all": { label: "Message every agent…", keywords: "all lanes tell broadcast send", detail: request ? requestTitle(request) : undefined,
      disabled: !request ? noRequest : offersMessageAll(request) ? undefined : "This request has one agent" },
    "rename-request": { label: "Rename request…", keywords: "name title", detail: request ? requestTitle(request) : undefined,
      disabled: request ? undefined : noRequest },
    "request-notes": { label: "Notes on this request…", keywords: "write markdown context", detail: request ? requestTitle(request) : undefined,
      disabled: request ? undefined : noRequest },
    "remove-request": { label: "Remove request…", keywords: "archive delete forget copy", detail: request ? requestTitle(request) : undefined,
      disabled: request ? undefined : noRequest },
    "answer-first": {
      label: answers?.first ? `Answer: ${answers.first.word}` : "Answer the open question", shortcut: "answerFirst",
      keywords: "question allow approve yes", detail: answerProblem ? undefined : answerDetail,
      disabled: answerProblem ?? (answers?.first ? undefined : "No answer to choose"),
    },
    "answer-second": {
      label: answers?.second ? `Answer: ${answers.second.word}` : "Answer the open question: no", shortcut: "answerSecond",
      keywords: "question deny decline no", detail: answerProblem ? undefined : answerDetail,
      disabled: answerProblem ?? (answers?.second ? undefined : "No answer to choose"),
    },
    "approve-plan": {
      label: "Approve plan", shortcut: plan?.kind === "request" ? "answerFirst" : undefined, detail: planDetail,
      disabled: !plan ? (request ? "No plan waits for approval" : noRequest)
        : plan.kind === "lane" && !plan.thread.cloud && engineBlocked ? engineBlocked : undefined,
    },
    "open-review": {
      label: "Open review", keywords: "diff changes",
      disabled: !request ? noRequest : canReview ? undefined : "Nothing to review yet",
    },
    publish: { label: "Publish", keywords: "pull request pr github", detail: publish ? undefined : publication?.title,
      disabled: publish },
    settings: { label: "Settings", shortcut: "settings", keywords: "preferences", disabled: ready ? undefined : signInFirst },
    "hosting-settings": {
      label: "Hosting settings", keywords: "host this computer team", disabled: signedIn(state) ? undefined : "Sign in to host",
    },
    "add-project": { label: "New project", keywords: "add project folder open create clone repository git", disabled: ready ? undefined : signInFirst },
    "sign-out": { label: "Sign out", keywords: "account log out", disabled: signedIn(state) ? undefined : "Not signed in" },
    "open-window": {
      label: env.window?.held ? "Show its window" : "Open in new window", shortcut: "openWindow", keywords: "separate detach second screen side by side",
      disabled: ready ? env.window ? env.window.words ?? undefined : "Only on a Mac for now" : signInFirst,
    },
    "toggle-sidebar": {
      label: env.sidebarHidden ? "Show sidebar" : "Hide sidebar", shortcut: "toggleSidebar", keywords: "tree toggle",
      disabled: mainOnly ?? (ready ? undefined : signInFirst),
    },
    "raw-view": { label: "Raw view", shortcut: "rawView", keywords: "stream transcript output toggle",
      detail: followed ? undefined : lane?.name, disabled: followed },
    "open-editor": { label: "Open in editor", shortcut: "openEditor", keywords: "code cursor zed", detail: lane?.name, disabled: wheel },
    "open-terminal": { label: "Open in the Terminal app", keywords: "iterm shell", detail: lane?.name, disabled: wheel },
    "reveal-copy": { label: "Reveal in Finder", keywords: "open in finder folder copy files", detail: lane?.name, disabled: wheel },
    terminal: { label: "Terminal", shortcut: "terminal", keywords: "take the wheel shell console open show tab command line",
      detail: wheel ? terminalProjectName ?? "No project yet" : `${lane?.name}’s copy`, disabled: ready ? undefined : signInFirst },
    "new-terminal": { label: "New terminal", shortcut: "newTerminal", keywords: "take the wheel shell console tab project folder open command line",
      detail: terminalProjectName ?? "No project yet", disabled: ready ? undefined : signInFirst },
    "machine-terminal": { label: "Terminal on another machine…", keywords: "ssh remote server host linux connect",
      disabled: mainOnly ?? (!ready ? signInFirst : THIS_HOST.name === "This PC" ? "Not on Windows" : undefined) },
    "close-terminal": { label: "Close terminal tab", shortcut: "closeTerminal", keywords: "shell end",
      detail: onTerminal ? terminalProjectName : undefined, disabled: onTerminal ? undefined : "No terminal tab in front" },
    "next-tab": { label: "Next tab", shortcut: "nextTab", keywords: "terminal strip switch", disabled: mainOnly ?? tabStep },
    "previous-tab": { label: "Previous tab", shortcut: "previousTab", keywords: "terminal strip switch", disabled: mainOnly ?? tabStep },
    "big-terminal": { label: "Big terminal", shortcut: "bigTerminal", keywords: "terminal full maximize fill zoom shell console agent tui",
      detail: wheel ? undefined : lane?.name, disabled: wheel },
    "rewind-last-turn": {
      label: back === null ? "Rewind the last turn" : back === 0 ? "Rewind to the start" : `Rewind to turn ${back}`,
      keywords: "rewind checkpoint turn back restore", detail: rewindLast ? undefined : lane?.name, disabled: rewindLast,
    },
    "undo-rewind": { label: "Undo rewind", keywords: "rewind forward checkpoint", detail: undoRewind ? undefined : lane?.name,
      disabled: undoRewind },
    "turn-diff": { label: "Show this turn's changes", keywords: "diff checkpoint turn", detail: turnDiff ? undefined : lane?.name,
      disabled: turnDiff },
    palette: { label: "Command palette", shortcut: "palette", disabled: ready ? undefined : signInFirst },
    shortcuts: { label: "Keyboard shortcuts", shortcut: "shortcuts", keywords: "keys help", disabled: ready ? undefined : signInFirst },
    // Help never waits for an account: someone who can't sign in needs it most.
    "send-feedback": { label: "Send feedback", keywords: "feedback bug issue github report help support" },
    "export-diagnostics": { label: "Export diagnostics", keywords: "diagnostics logs debug report version help support" },
    "zoom-in": { label: "Zoom in", shortcut: "zoomIn", keywords: "text size larger bigger scale", disabled: ready ? undefined : signInFirst },
    "zoom-out": { label: "Zoom out", shortcut: "zoomOut", keywords: "text size smaller scale", disabled: ready ? undefined : signInFirst },
    "zoom-reset": { label: "Actual size", shortcut: "zoomReset", keywords: "zoom reset 100% default scale", disabled: ready ? undefined : signInFirst },
    "fork-last-turn": { label: lastTurn === null ? "Fork from the last turn…" : `Fork from turn ${lastTurn}…`,
      keywords: "fork checkpoint new request branch", detail: forkLast ? undefined : lane?.name, disabled: forkLast },
    "open-preview": { label: "Open preview window", keywords: "preview browser page window", detail: openPreview ? undefined : lane?.name,
      disabled: openPreview },
    "reload-preview": { label: "Reload preview", keywords: "preview refresh window", detail: row.kind === "open" ? lane?.name : undefined,
      disabled: row.kind === "open" ? undefined : noWindow },
    "pick-element": { label: "Pick an element", keywords: "preview select component inspect", detail: pickElement ? undefined : lane?.name,
      disabled: pickElement },
    "close-preview": { label: "Close preview window", keywords: "preview window", detail: row.kind === "open" ? lane?.name : undefined,
      disabled: row.kind === "open" ? undefined : noWindow },
    "dev-server": { label: server?.action === "Stop" ? "Stop server" : "Start server", keywords: "dev server run port",
      detail: devServer ? undefined : lane?.name, disabled: devServer },
    "open-dev-preview": { label: "Open preview", keywords: "dev server browser page", detail: devPreview ? undefined : laneEnv?.preview,
      disabled: devPreview },
    "show-diff": { label: "Show Diff", keywords: "tab changes files", detail: followed ? undefined : lane?.name, disabled: followed },
    "show-activity": { label: "Show Activity", keywords: "tab tools steps log", detail: followed ? undefined : lane?.name, disabled: followed },
    "go-needs-you": { label: "Go to Needs you", shortcut: "goNeedsYou", keywords: "inbox questions plans reviews",
      disabled: ready ? undefined : signInFirst },
    "go-team-work": { label: "Go to Team work", shortcut: "goTeamWork", keywords: "team requests shared",
      disabled: signedIn(state) ? undefined : "Sign in to see team work" },
    "go-bots": { label: "Go to Bots", shortcut: "goBots", keywords: "routines team agents",
      disabled: signedIn(state) ? undefined : "Sign in to see bots" },
    "restart-engine": {
      label: "Restart engine", keywords: "engine reaper stuck reload agents",
      detail: engineBlocked && !restartEngine ? "Needed before new agents start" : undefined, disabled: restartEngine ?? undefined,
    },
    "find-in-lane": { label: "Find in this lane", shortcut: "findInLane", keywords: "search text words error",
      // In Grid it shows the followed lane in Split first: find works in a lane's own stream.
      detail: request && grid && lane?.thread ? "Opens Split" : undefined,
      disabled: !request ? noRequest : !lane?.thread ? "Follow a lane first" : undefined },
  };
}

/**
 * The palette's commands, in the order they're listed, under This lane and App. "palette" itself and the
 * Split-only view switch are left out (Show Grid reads Show Split in Grid).
 */
const PALETTE_COMMANDS: readonly (readonly [CommandId, PaletteGroup])[] = [
  ...(["answer-first", "answer-second", "approve-plan", "open-review", "publish", "pause-lane", "continue-lane", "stop-lane",
    "resume-lane", "stop-all", "side-chat", "continue-with-agent", "fork-last-turn", "show-diff", "show-activity", "raw-view",
    "big-terminal", "open-editor", "open-terminal", "reveal-copy", "rewind-last-turn", "undo-rewind", "turn-diff", "dev-server", "open-dev-preview", "open-preview", "reload-preview", "pick-element",
    "close-preview", "find-in-lane", "next-lane", "previous-lane", "toggle-grid", "message-all", "rename-request", "request-notes",
    "remove-request"] as const).map((id) => [id, "lane"] as const),
  ...(["new-request", "terminal", "new-terminal", "machine-terminal", "close-terminal", "next-tab", "previous-tab", "search-sessions", "go-back", "go-forward", "open-window", "toggle-sidebar", "zoom-in", "zoom-out", "zoom-reset", "add-project", "settings", "hosting-settings", "restart-engine", "go-needs-you", "go-team-work",
    "go-bots", "shortcuts", "send-feedback", "export-diagnostics", "sign-out"] as const).map((id) => [id, "commands"] as const),
];
/** Offered only when they apply: what can't run now isn't listed at all. */
const ONLY_WHEN_THEY_APPLY: ReadonlySet<CommandId> = new Set([
  "open-editor", "open-terminal", "reveal-copy",
  "fork-last-turn", "open-preview", "reload-preview", "pick-element", "close-preview", "show-diff", "show-activity",
  "machine-terminal", "close-terminal", "next-tab", "previous-tab", "dev-server", "open-dev-preview", "message-all",
]);

/** Settings sections, by the words Settings.tsx shows (its column names them so: settingsNav.ts). */
const SETTINGS_PAGES: readonly { section: SettingsSection; label: string; keywords: string }[] = [
  { section: "general", label: "General", keywords: "appearance theme zoom text size notifications sound" },
  { section: "shortcuts", label: "Shortcuts", keywords: "keyboard shortcuts hotkeys keybindings reset" },
  { section: "agents", label: "Agents", keywords: "claude codex gemini models presets" },
  { section: "accounts", label: "AI accounts", keywords: "sign-in usage cost reported" },
  { section: "projects", label: "Projects", keywords: "folders" },
  { section: "connectors", label: "Connectors", keywords: "settings connectors connected accounts disconnect " + TOOLKITS.map((app) => app.name).join(" ") },
  { section: "slack", label: "Slack", keywords: "slack app workspace channel pilot work updates" },
  { section: "hosting", label: "Hosting", keywords: "this computer teammates" },
  { section: "account", label: "Teams", keywords: "account sign in sign out email" },
  { section: "about", label: "About", keywords: "version agpl feedback diagnostics support" },
  { section: "licences", label: "Licences", keywords: "open-source notices third party packages" },
];

function needsYouLabel(item: NeedsYouItem): string {
  switch (item.kind) {
    case "permission": return item.summary;
    case "clarification": return "Answer the planner: " + item.summary;
    case "requestPlanApproval": return "Approve the plan";
    case "lanePlanApproval": return "Approve the plan";
    case "baseConflict": return "Earlier changes conflict";
    case "cloudFiles": return item.summary;
    case "failed": return "Failed: " + item.summary;
    case "review": return "Review the change";
    case "reviewOnWeb": return REVIEW_ON_WEB.asked;
  }
}

/** Every item, in group order, before any query. */
export function paletteItems(env: CommandEnv): PaletteItem[] {
  const { state } = env;
  if (!signedInOrLocal(state)) return [];
  const items: PaletteItem[] = [];
  const tree = requestTree(state);
  const requests = [...tree.folders, ...tree.cloudFolders].flatMap((folder) => folder.requests);

  // The entries and the count are the Needs you page's (inboxItems), so the two never disagree; the palette keeps its
  // own wording for what a request asks.
  const asked = new Map<string, NeedsYouItem>();
  for (const request of requests) for (const item of needsYouItems(request)) asked.set(item.id, item);
  const inbox = inboxItems(state);
  for (const entry of inbox) {
    if (entry.target.kind === "pull") {
      items.push({ id: "needs:" + entry.id, group: "needs-you", label: clip(entry.asked, 80), detail: clip(entry.title, 48), tone: "failed",
        keywords: `${entry.project} keep it moving`, target: { kind: "request", requestId: entry.target.request } });
      continue;
    }
    if (entry.target.kind !== "request") continue;
    const item = asked.get(entry.id);
    const thread = item ? item.threadId : entry.target.thread;
    items.push({
      id: "needs:" + entry.id,
      group: "needs-you",
      label: clip(item ? needsYouLabel(item) : entry.asked, 80),
      detail: clip([item?.laneName, entry.title].filter(Boolean).join(" · "), 48),
      tone: item?.kind === "review" ? "review" : item?.kind === "failed" || (!item && entry.group === "stopped") ? "failed" : "needs-you",
      keywords: entry.project,
      target: thread ? { kind: "lane", requestId: entry.target.request, threadId: thread } : { kind: "request", requestId: entry.target.request },
    });
  }
  const hostNeeds = inbox.filter((entry) => entry.group === "host").length;
  if (hostNeeds) {
    items.push({ id: "needs:host", group: "needs-you", label: INBOX_GROUPS.find((group) => group.id === "host")!.label, detail: String(hostNeeds),
      tone: "needs-you", keywords: "hosting asks teammates", target: { kind: "asks" } });
  }

  for (const request of requests) {
    const { state: status } = summariseRequest(request);
    items.push({
      id: "request:" + request.id,
      group: "requests",
      label: clip(requestTitle(request), 80),
      detail: request.cloud ? `${request.projectName} · ${CLOUD_HOST}` : request.projectName,
      tone: status.tone,
      keywords: status.word,
      kind: "request",
      recent: request.updatedAt,
      at: request.updatedAt,
      ...(request.lanes.length === 1 ? (laneMarkOf(request.lanes[0]!) ? { mark: laneMarkOf(request.lanes[0]!)! } : {}) : { mark: PLANNER_MARK }),
      target: { kind: "request", requestId: request.id },
    });
  }

  // Lanes of the open request alone don't repeat its title (it's on screen); lanes of several requests name theirs.
  const laned = requests.filter((request) => request.lanes.length >= 2);
  const onlyOpen = laned.length === 1 && laned[0]!.id === currentRequest(state)?.id;
  for (const request of laned) {
    const title = requestTitle(request);
    for (const lane of request.lanes) {
      const word = laneStateWord(lane, request.lanes);
      const agent = lane.cloud && !agentKindOf(lane.cloud.backend) ? agentNameFor(lane.cloud.backend) : agentName(laneAgent(lane));
      items.push({
        id: "lane:" + lane.threadId,
        group: "lanes",
        label: lane.name,
        detail: clip(onlyOpen ? `${word.word} · ${agent}` : `${word.word} · ${agent} · ${title}`, 48),
        tone: word.tone,
        keywords: `${word.word} ${agent} ${request.projectName}`,
        kind: "lane",
        recent: request.updatedAt,
        at: lane.thread?.updatedAt ?? request.updatedAt,
        ...(laneMarkOf(lane) ? { mark: laneMarkOf(lane)! } : {}),
        target: { kind: "lane", requestId: request.id, threadId: lane.threadId },
      });
    }
  }

  // Jump to, with nothing typed: the requests and lanes opened last (the store's in-memory list), then the others by when
  // they last changed, up to six; then the projects worked in last.
  const byId = new Map(requests.map((request) => [request.id, request]));
  const recentRows: PaletteItem[] = [];
  const listed = new Set<string>();
  const recentRequest = (request: Request) => {
    if (listed.has(request.id)) return;
    listed.add(request.id);
    const { state: status } = summariseRequest(request);
    const mark = request.lanes.length === 1 ? laneMarkOf(request.lanes[0]!) : PLANNER_MARK;
    recentRows.push({ id: "recent:" + request.id, group: "recent", idle: true, label: clip(requestTitle(request), 80), detail: status.word,
      tone: status.tone, at: request.updatedAt, place: request.cloud ? `${request.projectName} · ${CLOUD_HOST}` : request.projectName,
      ...(mark ? { mark } : {}), target: { kind: "request", requestId: request.id } });
  };
  for (const entry of state.recent ?? []) {
    if (recentRows.length >= RECENT_SHOWN) break;
    const request = byId.get(entry.request);
    const lane = entry.thread && request && request.lanes.length > 1 ? request.lanes.find((item) => item.threadId === entry.thread) : undefined;
    if (!request) continue;
    if (!lane) {
      recentRequest(request);
      continue;
    }
    if (listed.has(lane.threadId)) continue;
    listed.add(lane.threadId).add(request.id);
    const word = laneStateWord(lane, request.lanes);
    const agent = lane.cloud && !agentKindOf(lane.cloud.backend) ? agentNameFor(lane.cloud.backend) : agentName(laneAgent(lane));
    const mark = laneMarkOf(lane);
    recentRows.push({ id: "recent:" + lane.threadId, group: "recent", idle: true, label: lane.name, detail: word.word, keywords: agent,
      tone: word.tone, at: lane.thread?.updatedAt ?? request.updatedAt, place: `${request.projectName} · ${clip(requestTitle(request), 40)}`,
      ...(mark ? { mark } : {}), target: { kind: "lane", requestId: request.id, threadId: lane.threadId } });
  }
  for (const request of [...requests].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (recentRows.length >= RECENT_SHOWN) break;
    recentRequest(request);
  }
  items.push(...recentRows);
  const latest = (folder: (typeof tree.folders)[number]) =>
    folder.requests.reduce<number | undefined>((at, request) => Math.max(at ?? 0, request.updatedAt), undefined);
  const worked = tree.folders.filter((folder) => state.projects.some((project) => project.id === folder.id))
    .map((folder, index) => ({ folder, index, at: latest(folder) }))
    .sort((a, b) => (a.at === undefined ? 1 : 0) - (b.at === undefined ? 1 : 0) || (b.at ?? 0) - (a.at ?? 0) || a.index - b.index)
    .slice(0, PROJECTS_SHOWN);
  for (const { folder, at } of worked) {
    items.push({ id: "recent-project:" + folder.id, group: "projects", idle: true, label: folder.name, kind: "project",
      ...(folder.root ? { detail: "`" + folder.root + "`" } : {}), place: HOST, ...(at === undefined ? {} : { at }),
      target: { kind: "settings", section: "projects" } });
  }

  // Go to by name (found only when the person types): projects and Settings' pages. A project opens its row in
  // Settings › Projects.
  for (const project of state.projects) {
    items.push({ id: "project:" + project.id, group: "goto", label: project.name, detail: "Project", keywords: project.root,
      kind: "project", target: { kind: "settings", section: "projects" } });
  }
  for (const goal of state.goals?.list ?? []) {
    items.push({ id: "goal:" + goal.id, group: "goto", label: clip(goal.name, 80), detail: "Goal", keywords: "goal outcome", kind: "goal", target: { kind: "goal", goalId: goal.id } });
  }
  // The person's own terminal commands: found by name or by what they run.
  const folder = projectOfTerminal(state);
  for (const one of env.extra ? [] : commandsFor(env.saved ?? [], folder)) {
    items.push({ typed: true, id: "saved:" + one.id, group: "commands", label: `Run ${one.name}`, detail: clip(one.command, 48), keywords: "terminal command saved " + one.command,
      target: { kind: "savedCommand", commandId: one.id } });
  }
  if (!env.extra) items.push({ typed: true, id: "page:saved-commands", group: "commands", label: "Saved commands…", keywords: "terminal shell script run snippet add edit",
    target: { kind: "savedCommands" } });
  for (const page of SETTINGS_PAGES) {
    if (page.section === "hosting" && !signedIn(state)) continue;
    items.push({ id: "settings:" + page.section, group: "goto", label: page.label, detail: "Settings", keywords: page.keywords,
      kind: "settings", target: { kind: "settings", section: page.section } });
  }

  // Bots on this computer (engine `botsV1`): New bot, each bot's home, Run now or Stop, its Sources and Settings.
  const botsHere = laneFeature(state.engine, "bots");
  // Making a bot, opening the Bots page and making a routine are the app's commands (after its own, below); Bots lists
  // the bots themselves, the one that ran last first.
  const makers: PaletteItem[] = [];
  if (state.goals && !state.goals.locked) {
    makers.push({ id: "goal:new", group: "commands", label: "New goal", keywords: "goal outcome milestone tasks notes", target: { kind: "newGoal" } });
  }
  if (Object.keys(state.goals?.team?.shares ?? {}).length) {
    makers.push({ id: "goal:archived", group: "commands", label: "Archived team goals", keywords: "goal archive team bring back", target: { kind: "archivedGoals" } });
  }
  makers.push({ id: "bot:new", group: "commands", label: "New bot", keywords: "bot brief schedule watch digest automation",
    disabled: botsHere ? undefined : "Update the engine first", target: { kind: "newBot" } });
  const localBots = [...(botsHere ? state.localBots?.list ?? [] : [])].sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0));
  for (const bot of localBots) {
    const name = clip(bot.name, 60);
    const busy = state.localBots?.pending[bot.id];
    const face = { bot: bot.id };
    // The bot itself is its name (as a routine's row is), so typing the name finds it before its own commands: its
    // face, when it last ran, what it last said, and its project as its place.
    items.push({ id: "bot:" + bot.id, group: "bots", label: name, detail: clipAtWord(statusLine(bot), 40),
      keywords: "bot open home messages", face, kind: "bot", recent: bot.lastRunAt ?? 0,
      ...(bot.lastRunAt == null ? {} : { at: bot.lastRunAt }), ...(bot.project ? { place: bot.project.name } : {}),
      target: { kind: "bot", botId: bot.id } });
    if (bot.state === "running") {
      if (!busy) items.push({ typed: true, id: "stopbot:" + bot.id, group: "bots", label: `Stop ${name}`, keywords: "bot stop run cancel", face,
        target: { kind: "stopBot", botId: bot.id } });
    } else {
      items.push({ typed: true, id: "bot-run:" + bot.id, group: "bots", label: `Run ${name} now`, keywords: "bot run now check", face,
        disabled: busy ? busy : bot.runsToday >= bot.dailyCap ? "Reached today’s cap" : undefined,
        target: { kind: "runBot", botId: bot.id } });
    }
    items.push({ typed: true, id: "sources:" + bot.id, group: "bots", label: `${name}: Connectors`, keywords: "bot connectors sources github git vercel",
      face, target: { kind: "botTab", botId: bot.id, tab: "sources" } });
    items.push({ typed: true, id: "setup:" + bot.id, group: "bots", label: `${name}: Settings`, keywords: "bot settings schedule turn off on delete",
      face, target: { kind: "botTab", botId: bot.id, tab: "settings" } });
  }
  if (botsHere) {
    const accounts = state.localBots?.accounts;
    const list = signedIn(state) && laneFeature(state.engine, "connectors") && accounts?.error?.reason !== "notSignedIn" ? accounts?.list : null;
    for (const template of [...TEMPLATES, ...ACCOUNT_TEMPLATES]) {
      const chosen = template.accounts ? accountsFor(template.accounts, list ?? null) : [];
      if (!chosen) continue;
      const keywords = ["bot template", template.summary, ...chosen.map((account) => toolkitName(account.toolkit))];
      if (template.title.includes("’")) keywords.push(template.title.replaceAll("’", "'"));
      items.push({ typed: true, id: "template:" + template.id, group: "bots", label: `New bot: ${template.title}`, detail: "Template",
        keywords: keywords.join(" "),
        target: { kind: "newBotFrom", template: template.id } });
    }
  }

  // The teams' routines (Bots.tsx), for a signed-in person, with the rights the page checks.
  if (state.account?.signedIn) {
    makers.push({ id: "page:bots", group: "commands", label: "Open Bots", keywords: "routines team agents automations schedule webhook run now pause",
      target: { kind: "bots" } });
    const pending = state.bots?.pending;
    for (const team of state.bots?.teams ?? []) {
      if (team.canEdit) makers.push({ id: "new-routine:" + team.share, group: "commands", label: "New routine", detail: clip(team.teamTitle, 48),
        keywords: "routine schedule webhook team", target: { kind: "newRoutine", share: team.share } });
      for (const routine of team.routines) {
        const title = clip(routine.title, 60);
        const word = botState(routine, team.pause);
        const face = { seed: routine.id };
        items.push({ id: "routine:" + routine.id, group: "goto", label: title, detail: `Routine · ${clip(team.teamTitle, 32)}`, tone: word.tone,
          keywords: `${word.word} ${routine.projectName}`, face, kind: "routine", target: { kind: "routine", routineId: routine.id } });
        const rights = routineRights(routine, team, state.account.userId ?? null);
        if (team.canEdit && routine.enabled) {
          items.push({ typed: true, id: "routine-run:" + routine.id, group: "bots", label: `Run ${title} now`, keywords: "routine run now", face,
            disabled: pending ? "Working" : canRunNow(routine, team) ? undefined : "The team’s agents are paused",
            target: { kind: "routineRun", routineId: routine.id } });
          items.push({ typed: true, id: "routine-pause:" + routine.id, group: "bots", label: `Pause ${title}`, keywords: "routine pause off", face,
            disabled: pending ? "Working" : undefined, target: { kind: "routinePause", routineId: routine.id } });
        }
        if (rights.resume) items.push({ typed: true, id: "routine-resume:" + routine.id, group: "bots", label: `Resume ${title}`, keywords: "routine resume on",
          face, disabled: pending ? "Working" : undefined, target: { kind: "routineResume", routineId: routine.id } });
      }
    }
  }

  // Each team project's memory (MemoryPage.tsx) this computer has a folder for, unless the server has none.
  if (state.account?.signedIn && state.teamMemory?.available !== false) {
    for (const link of (state.teamProjects ?? []).filter((each) => each.localProjectIds?.length).slice(0, 40)) {
      const waiting = state.teamMemory?.counts[`${link.share}:${link.project}`]?.asked ?? 0;
      items.push({ id: `memory:${link.share}:${link.project}`, group: "commands", label: `Open ${clip(link.name, 48)} memory`,
        detail: waiting ? `${waiting} waiting for a decision` : clip(link.teamTitle, 32),
        keywords: "memory team facts rules learned agents decide save refuse propose", target: { kind: "memory", share: link.share, project: link.project } });
    }
  }
  items.push({ id: "page:team-settings", group: "commands", label: "Open team prompts and variables", keywords: "team prompts instructions environment variables settings",
    target: { kind: "settings", section: "team" } });

  // What agents did and what it cost (Usage.tsx), as the sidebar offers it: local usage needs no account.
  items.push({ id: "page:usage", group: "commands", label: "Open Usage", keywords: "usage cost spend time vix credits subscription agents report",
    target: { kind: "usage" } });
  // The two table pages: pull requests and requests in a table; bots on a schedule, routines and their runs.
  items.push({ id: "page:tasks", group: "commands", label: "Open Tasks", keywords: "tasks pull requests prs requests table checks team work",
    target: { kind: "tasks" } });
  items.push({ id: "page:automations", group: "commands", label: "Open Automations", keywords: "automations bots routines schedule runs successful failed",
    target: { kind: "automations" } });

  const specs = commandSpecs(env);
  for (const [id, group] of PALETTE_COMMANDS) {
    const spec = specs[id];
    if (spec.disabled && ONLY_WHEN_THEY_APPLY.has(id)) continue;
    // With no request on screen, This lane has nothing to act on: its commands wait until one is open.
    if (group === "lane" && !currentRequest(state)) continue;
    items.push({
      id: "command:" + id,
      group,
      label: spec.label,
      ...(spec.detail ? { detail: clip(spec.detail, 48) } : {}),
      ...(spec.shortcut ? { shortcut: spec.shortcut } : {}),
      ...(spec.disabled ? { disabled: spec.disabled } : {}),
      ...(spec.keywords ? { keywords: spec.keywords } : {}),
      target: { kind: "command", command: id },
    });
  }
  if (checklistHidden(state.checklistPreference)) {
    items.push({ id: "show-checklist", group: "commands", label: "Show Getting started", keywords: "checklist setup onboarding sidebar",
      target: { kind: "showChecklist" } });
  }
  items.push(...makers);
  return items;
}

export interface PaletteSection {
  group: PaletteGroup;
  label: string;
  items: PaletteItem[];
}

/**
 * The list the palette shows for a query: grouped in a fixed order (Needs you, Requests, Lanes, Commands), best match
 * first within a group, items that don't match dropped. With no query, Jump to: Bots, Recent requests, Recent projects,
 * then Needs you, This lane and the app's commands, each in its own order.
 */
export function rankPalette(items: readonly PaletteItem[], query: string): PaletteSection[] {
  const trimmed = query.trim();
  // Things found by name rank by prefix, word start and contains, newest first, eight of a kind (goto.ts).
  const named = trimmed ? rankGoTo(items.filter((item) => NAMED_GROUPS.has(item.group)).map((item) => ({
    item, kind: item.kind ?? item.group, name: item.label, other: item.keywords, recent: item.recent,
  })), trimmed).map((entry) => entry.item) : [];
  const scored = items.filter((item) => (!NAMED_GROUPS.has(item.group) || !trimmed) && (trimmed ? !item.idle : !item.typed)).flatMap((item, index) => {
    const score = rankText(trimmed, item.label, [item.detail, item.keywords].filter(Boolean).join(" "));
    // Something that can run now outranks the same words that can't.
    return score === null ? [] : [{ item, index, score: score - (item.disabled && trimmed ? 15 : 0) }];
  });
  const sections = (trimmed ? GROUP_ORDER : IDLE_ORDER).flatMap((group) => {
    if (trimmed && NAMED_GROUPS.has(group)) {
      const found = named.filter((item) => item.group === group);
      return found.length ? [{ group, label: GROUP_LABELS[group], items: found }] : [];
    }
    const inGroup = scored.filter((entry) => entry.item.group === group)
      .sort((a, b) => (trimmed ? b.score - a.score : 0) || a.index - b.index)
      .map((entry) => entry.item)
      .slice(0, !trimmed && group === "bots" ? BOTS_SHOWN : undefined);
    return inGroup.length ? [{ group, label: GROUP_LABELS[group], items: inGroup }] : [];
  });
  if (!trimmed) return sections;
  // With words typed, the section whose best row matches them in its own name comes first (the first row is the one
  // Enter runs): "New request" finds the command before a bot template that only mentions requests in its keywords.
  // What waits on the person stays on top whenever it matches at all.
  const best = (section: PaletteSection) => section.group === "needs-you" ? -1
    : Math.min(...section.items.map((item) => (item.disabled ? 1 : 0) + (matchTier(trimmed, item.label) ?? 3) * 2));
  return sections.map((section, index) => ({ section, index, best: best(section) }))
    .sort((a, b) => a.best - b.best || a.index - b.index).map((entry) => entry.section);
}

/** What the native menu bar should enable and check. Ids are the menu's item ids. */
export function menuState(env: CommandEnv): { enabled: CommandId[]; checked: CommandId[] } {
  const specs = commandSpecs(env);
  const enabled = COMMAND_IDS.filter((id) => !specs[id].disabled);
  const request = signedInOrLocal(env.state) ? currentRequest(env.state) : undefined;
  const grid = request ? requestLayout(env.state, request.id) === "grid" : false;
  // The Split item stays enabled in Split so its check mark reads as the current view.
  if (request && !grid && !enabled.includes("show-split")) enabled.push("show-split");
  const checked: CommandId[] = request ? [grid ? "toggle-grid" : "show-split"] : [];
  return { enabled, checked };
}

/**
 * The command a lane key runs: `.` pauses the followed lane where the engine can pause it, else stops it; ⇧. lets a
 * paused lane go on, else resumes a stopped one. The menu bar's Stop Lane always stops.
 */
export function laneKeyCommand(env: CommandEnv, key: "stopLane" | "resumeLane"): CommandId {
  const specs = commandSpecs(env);
  if (key === "stopLane") return specs["pause-lane"].shortcut === "stopLane" ? "pause-lane" : "stop-lane";
  return specs["continue-lane"].shortcut === "resumeLane" ? "continue-lane" : "resume-lane";
}
