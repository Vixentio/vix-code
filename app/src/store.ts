// The app's state, in one place, read with useSyncExternalStore. Its ports are the IPC wrappers (src/ipc.ts) in the
// app and fakes in tests, so the routing of the engine's notifications is tested without Tauri.

import { DEFAULT_CHOICE, optionsParam, parseAgentProfiles, parseChoice, parseProfiles, resumeDelay, usageLimitReset, type CloudNames, type GatewayNames, type LaneChoice } from "./model/laneOptions.ts";
import {
  allPublished, branchUpdate, changedOutcome, checkedPublication, cloudReviewLanes, draftSince, followUpReady, generateDraft, joinOpen, listedFiles, mergeOpen, reopened, reviewable, roundNote, takesFollowUp, textOf, writers, type BranchUpdate, type Draft,
  type Publication,
} from "./model/publication.ts";
import { delivered, publishedAs } from "./model/pushOnly.ts";
import { deliveredPullRequest, isPullRequestLink, listedChange, readChange, type CloudChange } from "./model/cloudReview.ts";
import { parsePublishHoldup, type GitHubRecoveryAction } from "./model/host.ts";
import { createEnvironments, type Environments } from "./environmentStore.ts";
import { createCheckpoints, pendingRevert, reviewKey, type Checkpoints } from "./checkpointStore.ts";
import { createLaneControls, type LaneControls } from "./laneControlStore.ts";
import { createAiReviews, type AiReviews } from "./aiReviewStore.ts";
import { reviewInFlight, reviewPreferencesKey } from "./model/aiReview.ts";
import { createComputerNotes, readComputerNotes, type ComputerNotesState } from "./computerNoteStore.ts";
import { coordinatorNotes, COORDINATOR_WORDS } from "./model/computerNotes.ts";
import { createWalkthroughs, type Walkthroughs } from "./walkthroughStore.ts";
import { keptUsage, REVIEW_COSTS_KEPT, withPlanCost } from "./model/usage.ts";
import type { KeptUsage } from "./model/request.ts";
import { createShips, pausedShips, withShips, type Ships } from "./shipStore.ts";
import { createPreviewWindows, emptyPreviewWindows, type PreviewWindows } from "./previewWindowStore.ts";
import { createBrowsers, emptyBrowsers, type Browsers } from "./browserStore.ts";
import { CONTINUE_MESSAGE, forkModel, forkRefusalWords, parseForkResult, type ForkedFrom } from "./model/laneControls.ts";
import type { Inspection } from "./model/environment.ts";
import { createMoves, emptyMoves, type Moves } from "./moveStore.ts";
import { createHostGuidance, emptyHostGuidance, type HostGuidanceState } from "./hostGuidanceStore.ts";
import { createHosting, emptyHost, type Hosting } from "./hostStore.ts";
import { createComputers, emptyComputers, type ComputersState } from "./computerStore.ts";
import { createBots, emptyBots, type Bots } from "./botStore.ts";
import { createLessons, EMPTY_LESSONS, type LessonsState } from "./lessonStore.ts";
import { exportIndex, requestFile, requestText } from "./model/exportAll.ts";
import type { AgentPreset } from "./model/presets.ts";
import { createShares, EMPTY_SHARES, wholeHistory, type SharePorts, type SharesState } from "./shareStore.ts";
import type { SavedCommand } from "./terminal/savedCommands.ts";
import { createTeamMemory, emptyTeamMemory, type TeamMemoryState } from "./teamMemoryStore.ts";
import { createTeamPages, EMPTY_TEAM_PAGES, type PagePort, type PagePorts, type TeamPagesState } from "./teamPageStore.ts";
import { createTeamSetup, emptyTeamSetup, type TeamSetupState } from "./teamSetupStore.ts";
import { createCloudEnvironment, emptyCloudEnvironment, type CloudEnvironmentState } from "./cloudEnvironmentStore.ts";
import { createRoutineTriggers, emptyRoutineTriggers, type RoutineTriggersState } from "./routineTriggersStore.ts";
import { createSlack, emptySlack, type SlackPageState } from "./slackStore.ts";
import { createTeamPeople, emptyTeamPeople, type TeamPeopleState } from "./teamPeopleStore.ts";
import { createLocalBots, emptyLocalBots, type LocalBots } from "./localBotStore.ts";
import { formOf, prefillFrom, requestWords, suggestionKey, type Suggestion } from "./model/localBots.ts";
import { requestKey, startsItself } from "./model/botChat.ts";
import { commitFixDraft, FIX_GO } from "./model/commitFix.ts";
import { changeDraft, continueDraft, START_FROM_CHANGE } from "./model/continueHere.ts";
import {
  checklist, checklistPreference, hideChecklist, onboardingFacts, rememberChecklistDone, showChecklist,
  type Checklist, type ChecklistPreference, type GitHubReadiness,
} from "./model/onboarding.ts";
import { emptyAccounts } from "./model/connectedAccounts.ts";
import { recentAfter, type RecentEntry } from "./model/recent.ts";
import { afterClosing, besideView, stripTabs, type TerminalPage } from "./model/terminalTabs.ts";
import { EMPTY_HISTORY, placeKey, recordVisit, stepBack, stepForward, type ViewHistory } from "./model/history.ts";
import { createBases } from "./baseStore.ts";
import { createFinishedApps } from "./finishedAppStore.ts";
import { createReviews } from "./reviewStore.ts";
import {
  askedBefore, askedFor, basisThreads, checkUnfinished, exchangeNow, goOnUnfinished, goOnWith, inHand, lanesNow, leaveUnfinished, lostBase, nextExchange, putToWork, rests, saidMore, soFar, soFarNow, takesReply, waitsForAnswer, withAgents, withoutExchange,
} from "./model/exchange.ts";
import { canGoOnWithout, isOver, LANES, making, parsePage, passFits, settleFirst } from "./model/finish.ts";
import { allFindings, atRest, decided, holdsUp, moveTo, questions, settling, unmended } from "./model/findings.ts";
import { type Aside, ANSWER, mayAsk, MESSAGE, type Passed, withAside, withoutAside } from "./model/asides.ts";
import { hearers, parseRoute, whoWorks, type MessageRoute, type Worker } from "./model/routes.ts";
import { createTries } from "./folderTryStore.ts";
import type { Tries } from "./model/folderTry.ts";
import { createIssueReplies, type IssueReplies } from "./issueReplyStore.ts";
import { createLinearReplies, noLinearReplies, type LinearReplies } from "./linearReplyStore.ts";
import { createAcrossPlans, planAcrossHere } from "./acrossPlanStore.ts";
import { createAcross } from "./acrossStore.ts";
import { createLaneConflicts } from "./laneConflictStore.ts";
import { createLaneMessages } from "./laneMessageStore.ts";
import { agentText, passedOn, routedBy } from "./model/laneMessages.ts";
import { createSummaries } from "./summariseStore.ts";
import { WAITS_FOR_SUMMARY } from "./model/summarise.ts";
import type { LaneConflictState } from "./model/laneConflicts.ts";
import type { BaseState } from "./model/baseSync.ts";
import { createGlance, GLANCE_TEAMS, teamInView, type Glance } from "./glanceStore.ts";
import { laneID, watchTeam, type TeamState } from "./model/team.ts";
import type { UnsentNote } from "./model/teamNotes.ts";
import { createTeamLive, EMPTY_TEAM_LIVE, type TeamLivePorts, type TeamLiveState } from "./teamLiveStore.ts";
import { createFollows, EMPTY_FOLLOWS, type FollowState } from "./followStore.ts";
import { workOfRequest, type FollowLevel } from "./model/follow.ts";
import { createTeamInbox, EMPTY_TEAM_INBOX, type TeamInboxState } from "./teamInboxStore.ts";
import {
  listSharedChanges, readSharedChange, watchAgentChat, watchChangeShare, watchReviewWait, type AgentChatState, type ChangeShareState,
} from "./teamReviewWatch.ts";
import type { ReviewWait } from "./model/teamReview.ts";
import { watchLocalReview, type LocalReviewState } from "./localReviewWatch.ts";
import { ASK_FOR_PICTURE } from "./model/localReview.ts";
import { heldForFiles } from "./model/cloudFiles.ts";
import type { AssignedNote, AssignRole } from "./model/assign.ts";
import { pictureRefusal, PICTURE_WORDS, uploadGuidancePictures, type PicturePorts } from "./model/guidancePictures.ts";
import { runHintOf } from "./model/runHints.ts";
import { laneNotes, planFailure, planOutcome, type RunNote } from "./model/runNotes.ts";
import type { Focus, PresenceEvent, AccountSummary, EngineStatus, Failure, PlanContext, PlanGatewayResponse, Project } from "./ipc.ts";
import {
  addPlanAgents, CAP_RANGE, cloudPlanningPhase, createWork, optionProblem, planCapSummary, queuePlanAgents, readAccess,
  startRun, teamProjects,
  type AddedCloudPlan, type CloudAccess, type CloudOptions, type CloudPlanQueue, type PlanAgentCloudSettings,
  type PlanDraftAgentInput, type QueuedAgentInput, type Sharing, type TeamProject,
} from "./model/cloud.ts";
import { nextRunThread,
  cloudThread, findAgentRun, watchCloud, watchCloudPlanning, watchCloudPlanRuns,
  type CloudAnswer, type WatchTimers, TERMINAL_RUN_STATES,
} from "./model/cloudWatch.ts";
import { followUpAsk, followUpOffer } from "./model/cloudRounds.ts";
import { cloudWords } from "./model/cloudWords.ts";
import { ASKS_KEY, parseAsks, withAsk, type ButtonAsk, type ButtonAsks } from "./model/buttonAsks.ts";
import { acrossPlanLine, ASKED_LIMIT, canCross, partWords } from "./model/across.ts";
import { asksForPlan, buildPlanContext, PLAN_WORDS, parsePlanProposal, plainProposal, type PlanProposal } from "./model/plan.ts";
import { planMemoryLines } from "./model/teamMemory.ts";
import {
  resumable,
  beingPlanned,
  approvePlan, chooseLaneAgent, coordinatorTeam, isFinalPass, laneAgent, laneInstruction, lanesFromCloudPlan, lanesFromPlan, laneStage, matchedTeam, namedInstruction, newRequest, NOTES_LIMIT, orderLanes, planAtStart, renamedRequest, startLane, startsWith, teamRefusal, teamStart, wordsOf, type LaneAgentChoice, type TeamStart,
  canRevisePlan, planSoFar, planWords, serverPlan, requestAgentChoice, hasRoomFor, TOLD_KEPT, updateLaneThread, upstreamThreads, visiblePublication, withPlanError, withPlanProposal, type Request,
  type Lane,
  contextOf,
} from "./model/request.ts";
import type { ChangeCounts, StartPoint } from "./model/startPoint.ts";
import type { IssueRef } from "./model/issues.ts";
import { hearsLater, messageAll } from "./model/messageAll.ts";
import { canWin, contenders, raceComparable, raceCount, raceLanes, racing } from "./model/race.ts";
import {
  coordinatorActive, coordinatorRefused, coordinatorStarted, foldActivity, newCoordinator, parseActivity, stopAnswered, stopFailed,
  stoppedByRestart, stopping, type Coordinator, type CoordinatorChoice,
} from "./model/coordinator.ts";
import type { ArchivedLane } from "./model/workspaces.ts";
import { agentWords } from "./model/agentWords.ts";
import { replies } from "./model/replies.ts";
import { answeredTask, apply, copyBranch, idOf, isRunning, newThread, notice, said, stopSettled, unheard, withEarlier, type Sender, type Thread } from "./model/thread.ts";
import { ATTACHMENT_LIMITS, refsOf, WORDS as ATTACHMENT_WORDS, type Attachment, type AttachmentRef } from "./model/attachments.ts";
import { orphanRequest, parseEarlier, parseListed, parseSaved, parseStatuses, reconcileRequest, removalSummary, snapshotOf, stoppedWithEngine, holdIfStopped, type LaneStatus, type Snapshot } from "./model/restore.ts";
import { currentWork, workItems, type WorkItem } from "./model/work.ts";
import { requestOverlaps, type TeamOverlap } from "./model/overlaps.ts";
import type { DraftComment } from "./model/diffComment.ts";
import { addNotes, DIFF_NOTES_KEY, forgetNotes, noteOf, parseNotes, resolveNote, type DiffNotes } from "./model/diffNotes.ts";
import { addTodo, editTodo, forgetTodos, parseTodos, removeTodo, TODO_FULL, TODO_KEY, type Todo } from "./model/todo.ts";
import { parsePlaces, PLACES_KEY } from "./model/browserPlaces.ts";
import { forgetPrompt, HISTORY_KEY, parseHistory, rememberPrompt, type PromptHistory } from "./model/promptHistory.ts";
import {
  editQueued, enqueue, moveQueued, removeQueued, sendAll, sendFailed, sendNow, SEND_ALL_TOO_LONG, QUEUE_REFUSAL_WORDS, turnEnd, turnEnded, type LaneQueue,
  type QueuedMessage, type QueueRefusal,
} from "./model/queue.ts";
import { canQueue, canSteer, laneWorking } from "./model/steering.ts";
import { diskResults, mergeResults, searchLoaded, searchWords, SEARCH_LIMIT, type ChatResult } from "./model/chatSearch.ts";
import { laneHits, outsideHits, outsidePage, rankHits, requestFromSession, requestsIn, sinceTime, threadsIn, type OutsidePage, type OutsideSession, type SearchFilter, type SessionHit } from "./model/sessionSearch.ts";
import { agentName, agentState, agentVoice, DEFAULT_AGENT, modelsKey, parseAgents, parseOffered, rememberAgents, rememberModels, startModel, type AgentInfo, type AgentKind, type OfferedModels } from "./model/agents.ts";
import type { ModeID } from "./model/words.ts";
import type { ProjectGroup } from "./model/projectGroups.ts";
import { contextLine, passLine } from "./model/teamContext.ts";
import { newRequestMode, OFF as RUN_WITHOUT_ASKING_OFF, parseRunWithoutAsking, type OverrideChoice, type RunWithoutAsking } from "./model/runWithoutAsking.ts";
import { engineFailure } from "./model/engineHealth.ts";
import { followUpsHere, publishBaseHere, reviewsHere, updatesBranchHere, withheldHere, laneFeature } from "./model/engineFeatures.ts";
import { baseToSend, keptBase } from "./model/publishBase.ts";
import { attentionOf } from "./attentionLink.ts";
import { requestTitle } from "./ui/selectors.ts";
import { agentsAtWork, nextOpen, ofProject, stillWorks, stoppedWords, toStopFirst, withRemoved } from "./removeProject.ts";
import { createWorkspaces, EMPTY_WORKSPACES, type Workspaces } from "./workspaceStore.ts";
import { createDisk, EMPTY_DISK, type DiskState } from "./diskStore.ts";
import { createGoals, EMPTY_GOALS, goalRequest, teamRequest, type GoalsPort, type GoalsState, type GoalStart } from "./goalStore.ts";
import { withContext } from "./model/goalContext.ts";
import { createLinks, EMPTY_LINKS, type LinksPort, type LinksState } from "./linkStore.ts";
import { goalState } from "./model/goals.ts";
import { forFile } from "./model/goalShare.ts";
import { requestColumn } from "./ui/board.ts";
import { createRunning, EMPTY_RUNNING, type RunningState } from "./runningStore.ts";
import { canTryAgain, laneUnread, moveBefore, moveRequest, startFailed, startStepOf, takesWordsAgain, triesAgain, withoutCreating } from "./model/workspaces.ts";
import { createNewProject, type NewProjectPort, type NewProjectSheet } from "./newProjectStore.ts";
import { forgetFiles } from "./fileStore.ts";
import { createProfile, EMPTY_PROFILE, type ProfilePort, type ProfileState } from "./profileStore.ts";
import { titleOf } from "./model/scheduled.ts";
import { createScheduled, EMPTY_SCHEDULED, type ScheduledPort, type ScheduledState } from "./scheduledStore.ts";
import { createNight, EMPTY_NIGHT, type NightPort, type NightState } from "./nightStore.ts";
import type { TasksTab } from "./ui/taskRows.ts";
import type { AutomationsTab } from "./ui/automationRows.ts";

export type SettingsSection = "general" | "shortcuts" | "agents" | "accounts" | "connectors" | "slack" | "projects" | "workspaces" | "hosting" | "profile" | "account" | "team" | "about" | "licences";
export type View = { kind: "settings"; section: SettingsSection } | { kind: "hosting" } | { kind: "asks" } | { kind: "hosted"; id: string } | { kind: "new" } | { kind: "thread"; id: string; review?: boolean } | { kind: "goal"; id: string } | { kind: "work" } | { kind: "shared"; item: WorkItem } | { kind: "bots"; select?: string } | { kind: "bot"; id: string; tab?: BotTab } | { kind: "usage" }
  /** Search sessions (SessionSearch.tsx): the words and filters it opened with, and the request it was opened from. */
  | { kind: "search"; query?: string; request?: string; filter?: Pick<SearchFilter, "scope" | "agent" | "since"> }
  /** A Claude Code or Codex session from outside Vix Code, read-only (SessionPage.tsx), at one of its messages. */
  | { kind: "session"; agent: AgentKind; session: string; at?: number }
  | { kind: "tasks"; tab?: TasksTab } | { kind: "automations"; tab?: AutomationsTab }
  /** A published pull request's page (PullRequestPage.tsx), with the request it came from when there is one here. */
  | { kind: "pull"; url: string; request: string | null }
  /** Pages shared with the person's teams (TeamPages.tsx), and one of them with its comments. */
  | { kind: "pages" } | { kind: "page"; id: string }
  /** A team project's memory (its team and the team's project id). */
  | { kind: "memory"; share: string; project: string }
  /** A project's terminal, a tab of the strip (TerminalPage.tsx); an empty id has no project to open in yet. */
  | { kind: "terminal"; id: string }
  /** A browser tab of the strip (BrowserPage.tsx), by the lane id its page has in Rust. */
  | { kind: "browser"; id: string }
  /** Another Mac agents run on over ssh, and a request there by its machine and thread together (RemotePages.tsx). */
  | { kind: "machine"; id: string } | { kind: "remote"; machine: string; thread: string };
/** A local bot's home: its panel's tab. */
export type BotTab = "home" | "sources" | "chats" | "memory" | "settings";

/** New request filled from a bot's suggestion or a draft in To do: the words, the project, and where they came from.
 *  `suggestion` tells one filling from another; `todo` is the draft's id, and `bot` is "" for one. */
export interface RequestPrefill { text: string; project: string | null; bot: string; suggestion: string; todo?: string;
  /** Started from a goal: for these of its tasks, with Coordinate on when it hands them all over. */
  goal?: { id: string; tasks: readonly string[]; coordinate?: boolean };
  /** The words came from a link (linkStore.ts), which New request says. */
  link?: true;
  /** Where its copy starts (a worktree's branch, a pull request the next request builds on), and the branch its own pull
   *  request then goes into. */
  point?: StartPoint; into?: string;
  /** What a taken cloud result brings, said on New request. */
  brings?: ChangeCounts;
  /** The agent and model it opens with (the bot's own), still the person's to change. */
  agent?: { kind: AgentKind; model: string };
  /** Files a commit failed on: its copy starts with the person's changes to them. */
  changes?: readonly string[] }
/** What a start came from: an issue (and whether to assign it), a goal. */
export interface StartFrom { issue?: IssueRef; assign?: boolean; goal?: GoalStart }

export interface State {
  /** The initial account, projects and saved requests have all been read. */
  loaded: boolean;
  /** Getting started waits for the saved requests and any local bots before counting steps. */
  checklist: Checklist | null;
  checklistPreference: ChecklistPreference;
  /** GitHub CLI (`gh`) readiness for Publish; null until checked or when Publish isn't available here. */
  githubReady: GitHubReadiness | null;
  /** null until the core answered. */
  account: AccountSummary | null;
  /** The person chose to work without an account (local threads only). */
  localOnly: boolean;
  /** Setup shows over the window: a first open, or asked for in Settings. */
  setup: boolean;
  host: Hosting;
  /** The teams' routines and team agents (botStore.ts). */
  bots: Bots;
  /** Bots on this computer (localBotStore.ts, engine `botsV1`). */
  localBots: LocalBots;
  /** New request's words and project from a bot's suggestion, until a request is started or it's cleared. */
  requestPrefill: RequestPrefill | null;
  /** The project last chosen for New request, by a click on its folder in the sidebar (on any page) or in the composer;
   *  `seq` counts the choices, so the same folder chosen again applies once more. */
  composerProject: { id: string; seq: number } | null;
  /** The project terminals in the window's strip, as terminal/sessions.ts keeps them. */
  terminalPages: readonly TerminalPage[];
  /** New request's project, as last shown there: a new terminal opens in it. */
  composing: string | null;
  /** New request's words while a terminal tab beside it is on screen, terminal output added to them included. */
  newRequestDraft: string;
  /** The computers team projects can run on, and the person's requests to them (computerStore.ts). Never saved. */
  computers: ComputersState;
  /** The person's words about their own computers, kept on this one (computerNoteStore.ts). */
  computerNotes: ComputerNotesState;
  moves: Moves;
  /** Teammates' guidance for the runs this computer hosts (hostGuidanceStore.ts). */
  hostGuidance: HostGuidanceState;
  environments: Environments;
  /** Each local lane's turns, checkpoints and rewind (checkpointStore.ts), by thread id. */
  checkpoints: Checkpoints;
  /** Each local lane's side chat and pause (laneControlStore.ts), by thread id. Never saved. */
  laneControls: LaneControls;
  /** Each local lane's AI review of its change (aiReviewStore.ts), by thread id. Never saved. */
  aiReviews: AiReviews;
  /** Each change's walkthrough (walkthroughStore.ts), by `walkthroughKey`. Never saved. */
  walkthroughs: Walkthroughs;
  /** The person's review preferences, by project id, as read from this computer (aiReviewStore.ts). */
  reviewPreferences: Record<string, string>;
  /** Keep it moving, by pull request address (shipStore.ts). Saved watchers come back paused. */
  ships: Ships;
  /** The newest base of requests that aren't published yet, by request (baseStore.ts). Never saved. */
  bases: Record<string, BaseState>;
  /** Requests tried in the person's own folders, by project id (folderTryStore.ts). The engine keeps the record. */
  tries: Tries;
  /** Comments on the issues requests came from, by request (issueReplyStore.ts). Never saved. */
  issueReplies: IssueReplies;
  /** The same for Linear issues, through a connection of its own (linearReplyStore.ts). Never saved. */
  linearReplies: LinearReplies;
  /** The request's agents that changed the same lines, by request (laneConflictStore.ts). */
  laneConflicts: Record<string, LaneConflictState>;
  /** Changes across repositories whose pull requests are being linked, by their first request. */
  acrossLinking: Record<string, boolean>;
  /** Each lane's preview window and the element picked in it (previewWindowStore.ts). Never saved. */
  previewWindows: PreviewWindows;
  /** Each lane's browser: Rust's view of its tabs, and the view's own errors and console (browserStore.ts). Never saved. */
  browser: Browsers;
  /** Fork from here or Continue with another agent, while its sheet is open. */
  forking: ForkSheet | null;
  /** The New project sheet, while it's open (newProjectStore.ts). */
  newProject: NewProjectSheet | null;
  team: TeamState | null;
  /** The person's teams, live: which topics are joined and each request's live card (teamLiveStore.ts). */
  teamLive: TeamLiveState;
  /** Unread "assigned to you" notifications (model/assign.ts), newest first. */
  assigned: AssignedNote[];
  /** Agents' messages held for this person and their handovers (teamInboxStore.ts). */
  teamInbox: TeamInboxState;
  /** The team requests this person follows or muted (followStore.ts). */
  follows: FollowState;
  /** The month's Vix and the computers of each team the person looks at, by share (glanceStore.ts). */
  glance: Glance;
  /** Each team project's memory, and what waits in each (teamMemoryStore.ts). */
  teamMemory: TeamMemoryState;
  /** Pages shared with the person's teams (teamPageStore.ts). */
  teamPages: TeamPagesState;
  /** Each team's prompts and each team project's variables (teamSetupStore.ts). */
  teamSetup: TeamSetupState;
  /** Each team project's cloud environment recipe, template build and run power (cloudEnvironmentStore.ts). */
  cloudEnvironment: CloudEnvironmentState;
  /** Each team project's event triggers, deliveries and transient one-time webhook secret (routineTriggersStore.ts). */
  routineTriggers: RoutineTriggersState;
  /** Settings › Teams: the person's teams, each team's people and the invitations addressed to them (teamPeopleStore.ts). */
  teamPeople: TeamPeopleState;
  /** Settings › Slack, and which requests came from Slack (slackStore.ts). */
  slack: SlackPageState;
  /** Projects whose folded requests ("n more") are open, for this session (by the tree folder's id). */
  moreOpen: Record<string, boolean>;
  engine: EngineStatus;
  projects: Project[];
  /** The person's groups of this computer's projects, as Rust keeps them (none until it answers). */
  projectGroups: ProjectGroup[];
  teamProjects: TeamProject[];
  shareRequests: Record<string, boolean>;
  teamError: string | null;
  /** The one start in the cloud under way: of a waiting plan (its request), or of something new. */
  startingCloud: { request: string | null } | null;
  requests: Record<string, Request>;
  /** Index of the same snapshots as request.lanes[].thread, by engine thread id. */
  threads: Record<string, Thread>;
  /** Request ids, newest first. */
  order: string[];
  view: View;
  /** Where the work area has been this session, for Back and Forward (model/history.ts). Never saved. */
  history: ViewHistory<View>;
  work: { loading: boolean; items: WorkItem[]; failure: Failure | null; loadedAt: number | null };
  /** A sentence for a failure that has no better place (a project that couldn't be added). */
  banner: string | null;
  /** Native notifications (attention.ts): the person's switch, and whether this build can show them. */
  notifications: { on: boolean; available: boolean };
  /** Never ask as a default, and the projects and agents with their own default, as Rust keeps them (off until it answers). */
  runWithoutAsking: RunWithoutAsking;
  /** Remove request's confirmation, while it's open. */
  removing: { id: string; busy: boolean; error: string | null } | null;
  /** The project Remove Project asks about (removeProject.ts), while its dialog is open. `forever`: it's Permanently Remove
   *  Project Data that asks, of a project here or of one removed before. */
  removingProject: { id: string; busy: boolean; error: string | null; forever?: true } | null;
  /** The projects taken out of Vix Code, as Rust keeps them, and their conversations: in no list and saved with the others,
   *  until their folder is added again. */
  removedProjects: readonly Project[];
  removedRequests: readonly Request[];
  /** The request whose Rename is open. */
  renaming: string | null;
  /** The request whose notes are open. */
  noting: string | null;
  /** Message every agent, while it's open; `failed` are the lanes the last try didn't reach. */
  messaging: { id: string; busy: boolean; failed: string[] | null } | null;
  /** Archive, run actions and shared dependencies (workspaceStore.ts). */
  workspaces: Workspaces;
  /** What the copies take, and the clean-up (diskStore.ts). Never saved. */
  disk: DiskState;
  /** What runs in the copies (runningStore.ts). Never saved. */
  running: RunningState;
  /** Goals (goalStore.ts), kept on this computer. */
  goals: GoalsState;
  night: NightState;
  scheduled: ScheduledState;
  /** The person's own name and picture (profileStore.ts). */
  profile: ProfileState;
  /** Links to places here (linkStore.ts). */
  links: LinksState;
  /** Share this session: the sheet, and what was shared (shareStore.ts). */
  shares: SharesState;
  /** Lessons kept from corrections (lessonStore.ts). */
  lessons: LessonsState;
  /** Restart engine in progress or asked about. `quiet`: nothing worked here, so no question was asked (the press only
   *  holds the button until Rust answers, so a second press restarts nothing more). */
  restartingEngine: { busy: boolean; error: string | null; quiet?: true } | null;
  /** A long lane's earlier items being read back from disk, or the last read that failed, by thread id. */
  earlier: Record<string, "loading" | "failed">;
  /** The agents this computer has (`agents.list`); null until the engine answered. */
  agents: AgentInfo[] | null;
  /** The person's sign-ins per agent (`agents.profiles`); null until read, or from an engine without them. */
  /** What each agent's CLI said it offers (`modelsKey`); absent until a model menu asked. */
  agentModels: Record<string, OfferedModels>;
  profiles: import("./model/laneOptions.ts").AgentProfiles[] | null;
  /** The last sign-in change the engine refused, in its words. */
  profileProblem: string | null;
  /** Lanes stopped on a usage limit that resume by themselves at this time (ms), while Vix Code is open. */
  resumeAt: Record<string, number>;
  /** A cloud lane's change as Review last read it, by thread id, for the run it belongs to. */
  cloudChanges: Record<string, { run: string; change: CloudChange }>;
  /** A published cloud lane's pull request while it's looked for: asked, not there yet, refused by GitHub, or several of
   *  them (a stack published on the web). */
  cloudDeliveries: Record<string, "checking" | "pending" | "failed" | "stack">;
  /** Unsent words in a lane's composer, by request id then thread id. Kept here so a remount loses
   * nothing; never saved to disk, and gone with the request. */
  drafts: Record<string, Record<string, string>>;
  /** Lanes changing the same file (model/overlaps.ts): the team's overlaps of each working shared request, as last read,
   *  and the lines the person closed this session. Never saved. */
  overlaps: { team: Record<string, TeamOverlap[]>; seen: Record<string, true> };
  /** Requests written to start later (model/todo.ts), newest first. Kept in this window's storage only. */
  todos: readonly Todo[];
  /** What the person sent before, per project (model/promptHistory.ts). Kept in this window's storage only. */
  prompts: PromptHistory;
  /** The person's own words behind the buttons that send work to an agent (model/buttonAsks.ts). */
  asks: ButtonAsks;
  /** The person's own comments on diff lines, by thread id (model/diffNotes.ts). Kept in this window's storage only. */
  diffComments: DiffNotes;
  /** Needs you items the person marked done this session (`e`); gone on restart, and an item that comes back with a new
   * id shows again. */
  inboxDone: string[];
  /** The requests and lanes opened most recently, newest first (model/recent.ts): in memory only, for the palette. */
  recent: RecentEntry[];
}

/** The fork sheet: the source lane and turn, and what the new request starts with. */
export interface ForkSheet {
  request: string;
  source: string;
  /** The checkpoint; null: the one the source lane is at (Continue with another agent). */
  turn: number | null;
  /** Opened as Continue with another agent: the agent picker comes first. */
  reassign: boolean;
  agent: AgentKind;
  /** The model menu's id ("" is Auto or the agent's default). */
  model: string;
  mode: ModeID;
  message: string;
  busy: boolean;
  error: string | null;
}

/** Publishing calls an older set of ports may lack. */
type LaterPublishing = "openNew" | "updateBranch" | "baseNews" | "syncBase" | "undoSync" | "laneConflicts" | "joinLanes" | "undoJoin" | "review" | "shareReview" | "withoutReview";

export interface Ports {
  environments?: typeof import("./ipc.ts").environments;
  /** What runs in the lanes' copies; a build without it lists dev servers only. */
  running?: typeof import("./ipc.ts").running;
  /** Goals on this computer (src-tauri/src/goals.rs). */
  goals?: GoalsPort;
  night?: NightPort;
  scheduled?: ScheduledPort;
  profile?: ProfilePort;
  /** Links that open a place here (src-tauri/src/links.rs). */
  links?: LinksPort;
  /** Sharing a session with the team (src-tauri/src/session_share.rs), the engine's scanner and the lanes' diffs for it. */
  sessionShare?: SharePorts["sessionShare"];
  /** Reading an HTML file to share with the team, and showing a shared page (src-tauri/src/team_page.rs). */
  teamPage?: PagePort;
  preparePage?: PagePorts["preparePage"];
  scan?: SharePorts["scan"];
  changes?: SharePorts["changes"];
  /** Run actions, cancelling a start, shared dependencies and the archive (src-tauri/src/workspaces.rs). */
  workspaces?: typeof import("./ipc.ts").workspaces;
  checkpoints?: typeof import("./ipc.ts").checkpoints;
  /** What a request's agents made together, as one running app (`finishedAppV1`). */
  finishedApp?: typeof import("./ipc.ts").finishedApp;
  /** A request in the person's own folder (`folderTryV1`). */
  folderTry?: typeof import("./ipc.ts").folderTry;
  messaging?: typeof import("./ipc.ts").messaging;
  summarise?: typeof import("./ipc.ts").summarise;
  stopBackground?: typeof import("./ipc.ts").stopBackground;
  /** Side chats, fork, pause and usage (engine 1.10). */
  lanes?: typeof import("./ipc.ts").lanes;
  /** AI review of a lane's change (engine 1.14, `aiReviewV1`). */
  aiReview?: typeof import("./ipc.ts").aiReview;
  /** A coordinator that starts, follows and steers lanes (engine 1.15, `coordinateV1`). */
  coordinator?: typeof import("./ipc.ts").coordinator;
  /** One plan across the person's projects (engine `planAcrossV1`). */
  acrossPlan?: typeof import("./ipc.ts").acrossPlan;
  /** How one request is split, worked out on this computer (engine `planHereV1`). */
  herePlan?: typeof import("./ipc.ts").herePlan;
  /** A lane's preview window (macOS). */
  previewWindows?: typeof import("./ipc.ts").previewWindows;
  /** A lane's browser (macOS). */
  browser?: typeof import("./ipc.ts").browser;
  /** Bots on this computer (engine 1.11, `botsV1`). */
  bots?: typeof import("./ipc.ts").bots;
  /** Accounts connected through Vixentio (Rust's `connectors_*`); a bot reads one before its run. */
  connectedAccounts?: typeof import("./ipc.ts").connectedAccounts;
  /** Start from an issue: GitHub through the person's gh, Linear through a connected account (read-only). */
  issues?: typeof import("./ipc.ts").issues;
  /** A person's own comment on the Linear issue a request came from. */
  linearReply?: typeof import("./ipc.ts").linearReply;
  /** Of the later ones, `updateBranch` only from an engine with `updateBranchV1` (engineFeatures.ts), and the base before
   *  Publish from one with `syncBaseV1` (baseStore.ts), and the agents' own conflicts with `laneConflictsV1`. */
  publishing?: Omit<typeof import("./ipc.ts").publishing, LaterPublishing> & Partial<Pick<typeof import("./ipc.ts").publishing, LaterPublishing>>;
  /** Why a team request's queued agents or coordinator wait (ipc.ts). */
  workWaiting?: typeof import("./ipc.ts").workWaiting;
  /** The person's own gh: pull request pages, merges and logs (pull_request.rs); Keep it moving reads through it. */
  github?: typeof import("./ipc.ts").github;
  web?: typeof import("./ipc.ts").web;
  slack?: typeof import("./ipc.ts").slack;
  preferences?: Pick<Storage, "getItem" | "setItem"> & Partial<Pick<Storage, "removeItem">>;
  host?: typeof import("./ipc.ts").host;
  accountState(): Promise<AccountSummary>;
  signOut(): Promise<void>;
  engineStatus(): Promise<EngineStatus>;
  listProjects(): Promise<Project[]>;
  /** New project and Create on GitHub (new_project.rs). */
  newProject?: NewProjectPort;
  /** The project of requests with no project; without it there is none. */
  scratchProject?(): Promise<Project>;
  removeProject?(id: string): Promise<void>;
  /** Everything Vix Code keeps for a project deleted, one that was removed before too (erase_project.rs). */
  eraseProject?(id: string): Promise<void>;
  /** The projects that were removed and whose data is still kept. */
  removedProjects?(): Promise<Project[]>;
  /** Groups of projects (projects.rs); without it every project stands on its own. */
  projectGroups?: typeof import("./ipc.ts").projectGroups;
  sharing?: Sharing;
  /** Whether team memory is on for this account (src-tauri/src/rollout.rs): `{on: true | false | null}`. */
  memoryFeature?(): Promise<unknown>;
  /** A team project's "Show agents' changes to reviewers", turned on after the core's native question (ipc.ts). */
  teamChanges?: typeof import("./ipc.ts").teamChanges;
  /** Where a team project's code is (ipc.ts). */
  teamFolders?: typeof import("./ipc.ts").teamFolders;
  /** The person's teams live, "assigned to you" and the `chat` function's live cards (teamLiveStore.ts). */
  teamLive?: TeamLivePorts["teamLive"];
  assigned?: TeamLivePorts["assigned"];
  chat?: TeamLivePorts["chat"];
  /** Guidance pictures (model/guidancePictures.ts): a kept attachment's bytes, drawn again, and Rust's upload. */
  pictures?: Omit<PicturePorts, "newID">;
  track?(focus: Focus | null): Promise<void>;
  watchTimers?: WatchTimers;
  focusTarget?: EventTarget;
  workList(): Promise<unknown>;
  planRequest(project: string, instruction: string, context?: PlanContext): Promise<PlanGatewayResponse>;
  openCopy?: typeof import("./ipc.ts").threads.openCopy;
  start(thread: string, project: string, instruction: string, mode: string, after?: string[], agentName?: string, trustedSha256?: string, team?: TeamStart, choice?: LaneAgentChoice,
    attachments?: AttachmentRef[], startPoint?: StartPoint, restore?: boolean, changes?: readonly string[], settle?: boolean, planFirst?: boolean, planApproved?: boolean, maxTurns?: number): Promise<unknown>;
  /** Which agents this computer has (engine 1.9, `agents.list`). */
  listAgents?(): Promise<unknown>;
  /** The models an agent's own CLI offers a lane's sign-in, or a new lane's (`agentModelsV1`, `agents.models`). */
  listModels?(agent: string, thread: string | null): Promise<unknown>;
  /** A lane's model and options from its next turn (`laneOptionsV1`). */
  configure?(thread: string, model: string | null, options: { effort: string | null; thinking: boolean | null; fast: boolean | null } | null): Promise<unknown>;
  /** The person's sign-ins per agent (`agentProfilesV1`). */
  profiles?: {
    list(): Promise<unknown>;
    add(agent: string, name: string, provider?: CloudNames): Promise<unknown>;
    remove(agent: string, id: string): Promise<unknown>;
    order(agent: string, order: string[]): Promise<unknown>;
    check?(id: string): Promise<unknown>;
    addGateway?(name: string, gateway: GatewayNames, token: string): Promise<unknown>;
    gatewayToken?(id: string, token: string): Promise<unknown>;
  };
  /** The person's own agents: a name and the command that starts it (`agentLevelsV1`). */
  ownAgents?: {
    add(name: string, argv: string[]): Promise<unknown>;
    remove(agent: string): Promise<unknown>;
  };
  /** The core's native confirmation for Never ask (once per project, remembered across launches; none while Run
   *  without asking covers the project and the agent; always for a team's request). */
  confirmMode?(project: string, mode: string, agent?: string | null, team?: boolean): Promise<boolean>;
  /** Deletes a cloud result's change taken to this computer and never used. */
  discardChange?(change: string): Promise<unknown>;
  /** Never ask as a default (Rust keeps it; turning it on is a native yes). */
  runWithoutAsking?: typeof import("./ipc.ts").runWithoutAsking;
  answer(question: string, answer: "allowOnce" | "alwaysAllow" | "deny"): Promise<unknown>;
  approvePlan(thread: string, read?: import("./ipc.ts").PlanRead): Promise<unknown>;
  /** A message to a lane, with what the person attached (references to Rust's copies; model/attachments.ts). */
  steer(thread: string, text: string, attachments?: AttachmentRef[], message?: string): Promise<unknown>;
  stop(thread: string): Promise<unknown>;
  /** Rust's request store and the engine's lanes (restore.rs, engine protocol 1.8). */
  restoreRequests?(): Promise<unknown>;
  saveRequests?(snapshot: Snapshot): Promise<void>;
  /** A page of a lane's earlier items, ending just before position `before` of its history on disk. */
  laneHistory?(thread: string, before: number): Promise<unknown>;
  /** Lanes' earlier items on disk that contain the words (lane_history.rs `search`), in every lane or only in these. */
  searchHistory?(query: string, scope: { threads?: string[]; since?: number }): Promise<unknown>;
  /** The person's Claude Code and Codex sessions from outside Vix Code (session_search.rs); empty until turned on. */
  sessions?: {
    search(query: string, scope: { project?: string; agent?: string; since?: number; limit?: number }): Promise<unknown>;
    read(agent: string, session: string, from?: number, limit?: number): Promise<unknown>;
  };
  resume?(thread: string, text?: string): Promise<unknown>;
  archive?(thread: string): Promise<unknown>;
  /** The person's Restart engine (src-tauri/src/health.rs). */
  restartEngine?(): Promise<void>;
  /** Send feedback, diagnostics export and GitHub CLI recovery (src-tauri/src/diagnostics.rs). */
  diagnostics?: typeof import("./ipc.ts").diagnostics;
  newID(): string;
  now(): number;
}

// The engine's refusal while its child reaper isn't running always reads as the fixed sentence (engineHealth.ts).
const failureOf = (error: unknown): Failure =>
  error && typeof error === "object" && "reason" in error ? engineFailure(error as Failure) : { reason: "internal", message: "Something went wrong." };


/** Whether a lane's change is another one than before, its status unchanged. */
const changeDiffers = (before: Thread["task"] | undefined, after: Thread["task"] | undefined) => !!before && !!after && before.status === after.status &&
  (before.files !== after.files || before.added !== after.added || before.removed !== after.removed);

/** Coming back to the window asks for the team projects at most this often. */
const TEAMS_FRESH = 60_000;

const SETUP_KEY = "setup";

/** Setup shows itself once. A copy that was used before setup existed (signed in, without an account, or with projects)
 *  has been through its first open. */
function firstOpen(preferences: Ports["preferences"], signedIn: boolean, projects: number): boolean {
  if (!preferences || preferences.getItem(SETUP_KEY) === "done") return false;
  if (!signedIn && !projects && preferences.getItem("localOnly") === null) return true;
  preferences.setItem(SETUP_KEY, "done");
  return false;
}

export function createStore(ports: Ports) {
  let state: State = {
    loaded: false,
    checklist: null,
    checklistPreference: null,
    githubReady: null,
    account: null,
    host: emptyHost,
    bots: emptyBots,
    localBots: emptyLocalBots,
    requestPrefill: null,
    composerProject: null,
    terminalPages: [],
    composing: null,
    newRequestDraft: "",
    computers: emptyComputers,
    computerNotes: readComputerNotes(ports),
    moves: emptyMoves,
    hostGuidance: emptyHostGuidance,
    environments: { lanes: {}, prompts: [] },
    checkpoints: {},
    laneControls: {},
    aiReviews: {},
    walkthroughs: {},
    reviewPreferences: {},
    ships: {},
    bases: {},
    tries: {},
    issueReplies: {},
    linearReplies: noLinearReplies,
    laneConflicts: {},
    acrossLinking: {},
    previewWindows: emptyPreviewWindows,
    browser: { ...emptyBrowsers, places: parsePlaces(ports.preferences?.getItem(PLACES_KEY) ?? null) },
    forking: null,
    newProject: null,
    // Remembered across launches like the other preferences; a signed-in session still wins (load).
    localOnly: ports.preferences?.getItem("localOnly") === "yes",
    setup: false,
    team: null,
    teamLive: EMPTY_TEAM_LIVE,
    assigned: [],
    teamInbox: EMPTY_TEAM_INBOX,
    follows: EMPTY_FOLLOWS,
    glance: {},
    teamMemory: emptyTeamMemory,
    teamPages: EMPTY_TEAM_PAGES,
    teamSetup: emptyTeamSetup,
    cloudEnvironment: emptyCloudEnvironment,
    routineTriggers: emptyRoutineTriggers,
    teamPeople: emptyTeamPeople,
    slack: emptySlack,
    moreOpen: {},
    engine: { state: "starting", message: null },
    projects: [],
    projectGroups: [],
    teamProjects: [],
    shareRequests: {},
    teamError: null,
    startingCloud: null,
    requests: {},
    threads: {},
    order: [],
    view: { kind: "new" },
    history: EMPTY_HISTORY,
    work: { loading: false, items: [], failure: null, loadedAt: null },
    banner: null,
    notifications: { on: ports.preferences?.getItem("notifications") !== "off", available: false },
    runWithoutAsking: RUN_WITHOUT_ASKING_OFF,
    removing: null,
    removingProject: null,
    removedProjects: [],
    removedRequests: [],
    renaming: null,
    noting: null,
    messaging: null,
    workspaces: EMPTY_WORKSPACES,
    disk: EMPTY_DISK,
    running: EMPTY_RUNNING,
    goals: EMPTY_GOALS,
    night: EMPTY_NIGHT,
    scheduled: EMPTY_SCHEDULED,
    profile: EMPTY_PROFILE,
    links: EMPTY_LINKS,
    shares: EMPTY_SHARES,
    lessons: EMPTY_LESSONS,
    restartingEngine: null,
    earlier: {},
    agents: null,
    agentModels: {},
    profiles: null,
    profileProblem: null,
    resumeAt: {},
    cloudChanges: {},
    cloudDeliveries: {},
    drafts: {},
    overlaps: { team: {}, seen: {} },
    todos: parseTodos(ports.preferences?.getItem(TODO_KEY) ?? null),
    prompts: parseHistory(ports.preferences?.getItem(HISTORY_KEY) ?? null),
    asks: parseAsks(ports.preferences?.getItem(ASKS_KEY) ?? null),
    diffComments: parseNotes(ports.preferences?.getItem(DIFF_NOTES_KEY) ?? null),
    inboxDone: [],
    recent: [],
  };
  const listeners = new Set<() => void>();
  // An extra window's action runs with that window's page as the view (`inWindow`): nothing hears of it until the main
  // window's own page is back.
  let inExtra = false;
  /** Changes that belong to one event are told as one: nobody sees an agent that finished before what follows from it. */
  let asOneDepth = 0;
  let untold = false;
  const asOne = (work: () => void) => {
    asOneDepth += 1;
    try {
      work();
    } finally {
      asOneDepth -= 1;
      if (!asOneDepth && untold) {
        untold = false;
        for (const listener of listeners) listener();
      }
    }
  };
  /** The page whose team the watch follows, when an extra window's leads (windowStore.ts). */
  let teamPage: View | null = null;
  const set = (change: Partial<State> | ((current: State) => Partial<State>)) => {
    const before = state.view;
    const patch = typeof change === "function" ? change(state) : change;
    state = { ...state, ...patch };
    if (patch.loaded || patch.projects || patch.order || patch.requests || patch.engine || patch.localBots || "account" in patch
      || "agents" in patch || "profiles" in patch || "githubReady" in patch || "teamProjects" in patch || "teamPeople" in patch) {
      const available = state.engine.features?.bots === "available";
      const ready = state.loaded && state.engine.state !== "starting" && (!available || state.localBots.loadedAt !== null);
      const signedIn = state.account ? !!state.account.signedIn : null;
      const ownedShares = new Set<string>([
        ...state.teamProjects.filter((project) => project.role === "owner").map((project) => project.share),
        ...(state.teamPeople.teams.list ?? []).filter((team) => team.role === "owner").map((team) => team.share),
      ]);
      const teamInvited = [...ownedShares].some((share) => {
        const people = state.teamPeople.people[share];
        return !!people && ((people.members?.length ?? 0) > 1 || (people.invites?.length ?? 0) > 0);
      });
      const publishHere = state.engine.features?.publish !== "platform" && !!ports.github;
      state.checklist = ready ? checklist(onboardingFacts({
        ...(ports.listAgents ? { agents: state.agents, profiles: state.profiles } : {}),
        ...(publishHere ? { github: state.githubReady ?? "checking" } : {}),
        projects: state.projects, order: state.order, requests: state.requests,
        bots: { available, count: state.localBots.list.length },
        signedIn,
        ownsTeam: signedIn === true && ownedShares.size > 0,
        teamInvited,
      })) : null;
      if (state.checklist?.complete && state.checklistPreference === null) {
        rememberChecklistDone(ports.preferences);
        state.checklistPreference = "done";
      }
    }
    if (inExtra) return;
    // Every change of what the work area shows is a step Back can retrace, whatever made it; a change that writes the
    // record itself (Back, Forward, opening where the window was, signing out) is not.
    if (state.view !== before && !("history" in patch)) {
      const history = recordVisit(state.history, before, state.view, state);
      if (history !== state.history) state = { ...state, history };
    }
    // Whatever put a request on screen (the tree, the palette, a start, a follow), it's the newest one opened.
    const recent = recentAfter(state);
    if (recent !== state.recent) state = { ...state, recent };
    if (asOneDepth) { untold = true; return; }
    for (const listener of listeners) listener();
  };
  const owners = new Map<string, string>();
  let agentsAskedAt: number | null = null;
  let agentsAsking = false;
  const modelsAsking = new Map<string, object>();
  /** When the team projects were last asked for. */
  let teamsAt = 0;
  const keepModels = (agentModels: Record<string, OfferedModels>) => {
    rememberModels(agentModels);
    set({ agentModels });
  };
  /** For Export diagnostics and the log on this computer: ids, numbers and fixed words (model/runNotes.ts). An app without it notes nothing. */
  const noteRun = (note: RunNote) => void ports.diagnostics?.note?.(note).catch(() => undefined);
  function save(request: Request, again = false) {
    const before = state.requests[request.id];
    // What a restart reads back in was noted when it happened, and so was what comes back with its project.
    if (!again && (before || restored || !ports.restoreRequests)) for (const note of laneNotes(before, request)) noteRun(note);
    const threads = { ...state.threads };
    for (const lane of request.lanes) {
      if (!lane.thread) {
        owners.delete(lane.threadId);
        delete threads[lane.threadId];
        continue;
      }
      owners.set(lane.threadId, request.id);
      threads[lane.threadId] = lane.thread;
    }
    set({ requests: { ...state.requests, [request.id]: request }, threads });
  }

  function updateThread(id: string, change: (thread: Thread) => Thread) {
    const owner = owners.get(id);
    const request = owner && state.requests[owner];
    const thread = state.threads[id];
    if (!request || !thread) return;
    const next = change(thread);
    if (next !== thread) save(updateLaneThread(request, next));
  }

  /** A coordinated request's coordinator changed (model/coordinator.ts). */
  function updateCoordinator(id: string, change: (coordinator: Coordinator) => Coordinator) {
    const request = state.requests[id];
    if (!request?.coordinator) return;
    const next = change(request.coordinator);
    if (next !== request.coordinator) save({ ...request, coordinator: next, updatedAt: Math.max(request.updatedAt, ports.now()) });
  }

  /** The project file as each coordinator started with it, so its lanes' environments are configured as a lane this
   *  window starts is (`coordinatorEnvironmentsV1`). Coordinators live only in the running engine; so does this. */
  const coordinatorInspections = new Map<string, Inspection>();

  /** `coordinator.activity`: folded into the request whose coordinator it is; its new lanes are ordinary lanes from now. */
  function coordinatorActivity(params: Record<string, unknown>) {
    const now = ports.now();
    const activity = parseActivity(params, now);
    if (!activity) return;
    const request = Object.values(state.requests).find((each) => each.coordinator?.id === activity.coordinator);
    if (!request) return;
    // Its lane's environment is heard from now on (Rust routes its block from the same activity): the Dev server and
    // Preview window rows show as for a lane this window started. A lane that didn't start has none.
    const inspection = coordinatorInspections.get(activity.coordinator);
    if (activity.kind === "lane" && inspection) environment.configure(activity.lane, inspection);
    if (activity.kind === "laneFailed") environment.forget(activity.lane);
    if (activity.kind === "end") coordinatorInspections.delete(activity.coordinator);
    const next = foldActivity(request, activity, now);
    if (next === request) return;
    save(next);
    if (activity.kind === "end") void apps.settled(request.id);
    // The lane has its copy: the shared dependencies row reads it, as for a lane this window started.
    if (activity.kind === "laneStarted") void workspaces.dependencies(activity.lane);
  }

  const glance = createGlance(ports, () => state, (share, value) => set({ glance: { ...state.glance, [share]: value } }));
  const teamLive = createTeamLive(ports, () => state, (change) => set(change), {
    refreshWork: () => void workWatch?.refresh(),
    refreshGlance: (share) => void glance.refresh(share, true),
    goal: (share, goal) => goals.team.hint(share, goal),
  });
  listeners.add(teamLive.sync);
  const teamInbox = createTeamInbox(ports, () => state, (value) => set({ teamInbox: value }));
  const follows = createFollows(ports, () => state, (value) => set({ follows: value }), (words) => set({ banner: words }));
  /** The levels that can say something here first: the person's requests, the ones that name them, then the list. */
  function readFollows() {
    const me = state.account?.userId ?? null;
    const listed = state.work.items;
    const named = me ? listed.filter((item) => item.nextActionOwnerId === me || item.outcomeOwnerId === me) : [];
    const own = Object.values(state.requests).map(workOfRequest).filter((id) => id !== null);
    void follows.refresh([...own.filter((id) => listed.some((item) => item.id.toLowerCase() === id)), ...[...named, ...listed].map((item) => item.id)]);
  }
  /** Pictures uploaded for a guidance that didn't go yet, so sending it again uploads nothing twice. */
  const uploadedPictures = new Map<string, string>();
  function picturesFor(work: string, attachments: readonly Attachment[]) {
    return () => {
      if (!ports.pictures) throw { reason: "invalid_attachment" };
      return uploadGuidancePictures(work, attachments, { ...ports.pictures, newID: ports.newID }, uploadedPictures);
    };
  }
  /** The team in view's figures, and on the Team work page each listed team's (the meter in its header). */
  function refreshGlance() {
    void glance.refresh(teamInView(state));
    if (state.view.kind !== "work") return;
    for (const share of [...new Set(state.work.items.map((item) => item.share).filter(Boolean))].slice(0, GLANCE_TEAMS)) {
      void glance.refresh(share);
    }
  }

  // A view that shows another team (however it got there: a click, a start, a restore) reads that team's glance.
  let glancedView = "";
  listeners.add(() => {
    const key = `${state.view.kind}:${teamInView(state) ?? ""}:${state.account?.signedIn ? 1 : 0}`;
    if (key === glancedView) return;
    glancedView = key;
    refreshGlance();
  });

  const watches = new Map<string, ReturnType<typeof watchCloud>>();
  const planWatches = new Map<string, ReturnType<typeof watchCloudPlanRuns>>();
  const planningWatches = new Map<string, ReturnType<typeof watchCloudPlanning>>();
  const cloudPlanRetries = new Map<string, {
    link: TeamProject;
    work: string;
    createOp: string;
    planOp: string;
    workSaved: boolean;
    added: AddedCloudPlan | null;
    /** The server was asked to start its agents: they may run even when no answer came. */
    asked?: true;
    agentsSignature: string;
  }>();
  let retry: { link: TeamProject; instruction: string; plan: boolean; work: string; create: string; start: string; saved: boolean } | null = null;

  let team: ReturnType<typeof watchTeam> | undefined;
  let target: Focus | null = null;
  // Notes to the team that didn't go, by person and request: they wait with Retry while the person looks elsewhere.
  const unsentNotes = new Map<string, readonly UnsentNote[]>();
  // A thread watch leaves the page reads to its lanes. It cannot serve a Team request page.
  let watchingPage = false;
  let output: "diff" | "terminal" = "terminal";
  // A slow IPC call must never put us back in a request we left.
  let tracking = Promise.resolve();
  function track(focus: Focus | null) {
    tracking = tracking.then(() => ports.track?.(focus)).catch(() => undefined);
  }
  function syncTeam() {
    if (!ports.sharing) return;
    const { account } = state;
    const view = teamPage ?? state.view;
    const request = view.kind === "thread" ? state.requests[view.id] : null;
    const shared = view.kind === "shared" ? view.item : null;
    const local = request?.localTeam?.status === "shared" ? request : null;
    const work = shared?.id ?? request?.cloud?.work ?? local?.id;
    const share = shared?.share ?? request?.cloud?.share ?? local?.localTeam?.share;
    const user = account?.signedIn && !state.localOnly ? account.userId : null;
    const lane = request?.lanes.find(item => item.threadId === request.followed);
    if (!lane || target?.lane !== laneID(lane)) output = "terminal";
    const focus: Focus | null = user && work && share ? { user, share, work, lane: laneID(lane),
      tab: lane?.thread ? output : "thread" } : null;
    if (watchingPage === !!shared && target?.work === work && target?.share === share && target?.user === user && focus) {
      target = focus;
      team?.move(focus);
      return;
    }
    if (!focus && !target) return;
    team?.dispose();
    team = undefined;
    target = focus;
    watchingPage = !!shared;
    if (!focus) { set({ team: null }); return; }
    team = watchTeam({
      focus, track, moveProject: shared?.project, call: ports.sharing, newID: ports.newID, now: ports.now, ...ports.watchTimers,
      readGuidance: () => {
        const current = request && state.requests[request.id];
        return !current || current.lanes.length !== 1 || !current.lanes[0]?.thread?.cloud || current.lanes[0].thread.cloud.ended;
      },
      ...(shared ? { page: {
        asks: () => currentWork(state.work.items, shared).state === "needs_input",
        published: () => currentWork(state.work.items, shared).state === "delivered",
        ...(ports.workWaiting && { waiting: () => ports.workWaiting!(shared.id) }),
      } } : {}),
      unsentNotes: { get: () => unsentNotes.get(`${user}:${work}`) ?? [], set: (notes) => { unsentNotes.set(`${user}:${work}`, notes); } },
      update: team => set({ team }),
      refreshRuns() {
        if (!request) return;
        void planWatches.get(request.id)?.refresh();
        void planningWatches.get(request.id)?.refresh();
        for (const item of state.requests[request.id]?.lanes ?? []) {
          if (item.thread?.cloud) void watches.get(item.threadId)?.refresh();
        }
      },
    });
  }
  listeners.add(syncTeam);

  // Requests go to Rust's store a moment after they change (Rust writes the file after its own quiet period), and only
  // once the saved ones were read back: an empty window must never overwrite them.
  let restored = false;
  let persisted: Pick<State, "ships" | "requests" | "removedRequests" | "order" | "view"> | null = null;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;
  /** Scheduled resumes at a usage limit's reset, by thread (`resumeAtReset`). */
  const resumeTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Lanes whose Approve is on its way, and those the engine took it for that are still at their plan. */
  const approving = new Set<string>(), approved = new Set<string>();
  /** Lanes the engine was asked to take up again and hasn't answered for, and whether the person stopped them since. */
  const resuming = new Map<string, "wanted" | "stopped">();
  /** Failed lanes the person's Try again is on its way for. */
  const trying = new Set<string>();
  /** What is saved: every request, those of a removed project after the others. */
  const everyRequest = () => withShips(snapshotOf({ ...state, requests: withRemoved(state), order: [...state.order, ...state.removedRequests.map(({ id }) => id)] }), state.ships);
  function persist() {
    if (!restored || !ports.saveRequests || persistTimer) return;
    const { requests, removedRequests, order, view } = state;
    if (persisted && persisted.ships === state.ships && persisted.requests === requests && persisted.removedRequests === removedRequests && persisted.order === order && persisted.view === view) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persisted = { ships: state.ships, requests: state.requests, removedRequests: state.removedRequests, order: state.order, view: state.view };
      ports.saveRequests?.(everyRequest()).catch(() => {
        set({ banner: "Vix Code couldn’t save its requests. They’ll stay open until you quit." });
      });
    }, 250);
  }
  listeners.add(persist);

  /** The same, now: for what must be on disk before the next step. */
  async function persistNow() {
    if (!restored || !ports.saveRequests) return;
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = null;
    persisted = { ships: state.ships, requests: state.requests, removedRequests: state.removedRequests, order: state.order, view: state.view };
    try {
      await ports.saveRequests(everyRequest());
    } catch {
      persisted = null;
      throw { reason: "not_saved" };
    }
  }

  function watch(id: string, call: Sharing, requestId?: string) {
    watches.get(id)?.dispose();
    const controller = watchCloud({
      call, now: ports.now, newID: ports.newID, get: () => state.threads[id],
      update: (change) => {
        const ended = state.threads[id]?.cloud?.ended;
        updateThread(id, change);
        // A run that ends settles its Vix: read the team's month again.
        if (!ended && state.threads[id]?.cloud?.ended) {
          const owner = owners.get(id);
          void glance.refresh(owner ? state.requests[owner]?.cloud?.share ?? null : null, true);
        }
      },
      onSnapshot: requestId ? (runs) => { foldPlanRuns(requestId, runs, call); } : undefined,
      onError: (error) => updateThread(id, (t) => ({ ...t, watchError: cloudWords(error) })),
      onSuccess: () => updateThread(id, (t) => t.watchError ? { ...t, watchError: null } : t),
      ...ports.watchTimers,
    });
    watches.set(id, controller);
  }

  function hasQueuedCloudLanes(requestId: string): boolean {
    const request = state.requests[requestId];
    return Boolean(request?.phase === "active" && request.lanes.some((lane) => !lane.started && !lane.cancelled && lane.cloud));
  }

  /** A waiting plan goes another way: what a start of it in the cloud, whose answer never came, may have begun there ends. */
  function leaveCloudStart(id: string) {
    const attempt = cloudPlanRetries.get(id);
    const call = ports.sharing;
    cloudPlanRetries.delete(id);
    if (!attempt?.asked || !attempt.added || !call) return;
    const { work, added: { agents } } = attempt;
    void (async () => {
      await queuePlanAgents(call, work, [], { cap: "", model: "" });
      const snapshot = await call("runSnapshot", { work }) as { runs?: unknown[] } | null;
      const runs = Array.isArray(snapshot?.runs) ? snapshot.runs : [];
      await Promise.all(agents.map((agent) => findAgentRun(runs, agent.id)).filter((run) => run && !TERMINAL_RUN_STATES.has(String(run.state)))
        .map((run) => call("cloudRunStop", { run: run!.id })));
    })().catch((error) => set({ banner: `Agents of the plan before may still run in the cloud. ${cloudWords(error)}` }));
  }

  const sameAccount = (account: AccountSummary | null) => state.account?.userId === account?.userId;

  function foldPlanRuns(requestId: string, runs: readonly unknown[], call: Sharing): boolean {
    let request = state.requests[requestId];
    if (!request || request.phase !== "active" || !request.cloud) return false;
    const newlyStarted: string[] = [];
    for (const lane of request.lanes) {
      if (lane.started || lane.cancelled || !lane.cloud) continue;
      const rawRun = findAgentRun(runs, lane.cloud.agentId);
      if (!rawRun) continue;
      const now = ports.now();
      request = startLane(request, lane.id, now);
      const startedLane = request.lanes.find((candidate) => candidate.id === lane.id);
      if (!startedLane?.thread) continue;
      const seededRun = {
        ...rawRun,
        ...(rawRun.backend == null && lane.cloud.backend ? { backend: lane.cloud.backend } : {}),
        ...(rawRun.capMilli == null && rawRun.holdMilli == null && lane.cloud.capMilli !== null ? { capMilli: lane.cloud.capMilli } : {}),
        ...(rawRun.model == null && lane.cloud.model ? { model: lane.cloud.model } : {}),
      };
      try {
        const folded = cloudThread(startedLane.thread, seededRun, now);
        request = updateLaneThread(request, folded);
        newlyStarted.push(lane.threadId);
      } catch {
        // Ignore a malformed run row until the next snapshot.
      }
    }
    if (!newlyStarted.length) return false;
    const followed = request.followed;
    if (!followed || !request.lanes.find((l) => l.threadId === followed)?.started) {
      request = { ...request, followed: newlyStarted[0]! };
    }
    save(request);
    for (const threadId of newlyStarted) watch(threadId, call, requestId);
    if (!hasQueuedCloudLanes(requestId)) {
      planWatches.get(requestId)?.dispose();
      planWatches.delete(requestId);
    }
    return true;
  }

  /** Whether the server holds a plan's queued agents for files the cloud can't open (model/cloudFiles.ts). */
  const holdsRead = new Map<string, number>();
  async function readHolds(requestId: string, work: string) {
    // The snapshot comes every few seconds; why a start waits changes far less often.
    if (!ports.workWaiting || !hasQueuedCloudLanes(requestId) || ports.now() < (holdsRead.get(requestId) ?? 0)) return;
    holdsRead.set(requestId, ports.now() + 30_000);
    try {
      const { agents } = heldForFiles(await ports.workWaiting(work));
      const request = state.requests[requestId];
      const held = (lane: Lane) => !!lane.cloud && !lane.started && !lane.cancelled && agents.includes(lane.cloud.agentId.toLowerCase());
      if (!request || request.lanes.every((lane) => !lane.cloud || !!lane.cloud.filesHeld === held(lane))) return;
      save({ ...request, lanes: request.lanes.map((lane) => lane.cloud ? { ...lane, cloud: { ...lane.cloud, filesHeld: held(lane) || undefined } } : lane) });
    } catch {
      // Read again with the next snapshot.
    }
  }

  function ensurePlanWatch(requestId: string, work: string, call: Sharing) {
    planWatches.get(requestId)?.dispose();
    planWatches.delete(requestId);
    if (!hasQueuedCloudLanes(requestId)) return;
    const controller = watchCloudPlanRuns({
      call,
      work,
      hasQueued: () => hasQueuedCloudLanes(requestId),
      onRuns: (runs) => { void readHolds(requestId, work); return foldPlanRuns(requestId, runs, call); },
      now: ports.now,
      ...ports.watchTimers,
    });
    planWatches.set(requestId, controller);
  }

  /** Whether a teammate's run changes files one of the person's working requests shared with the team changes: read with
   *  the work list (30 s, or a teammate's run hint). Cloud lanes carry theirs with their own run's reads. */
  async function readOverlaps() {
    const call = ports.sharing;
    const works = !call || !state.account?.signedIn ? [] : Object.values(state.requests)
      .filter((request) => request.localTeam?.status === "shared" && request.lanes.some((lane) => lane.thread && isRunning(lane.thread))).slice(0, 10);
    const team = Object.fromEntries((await Promise.all(works.map(async ({ id }) => {
      try {
        return [id, requestOverlaps(await call!("runSnapshot", { work: id }))] as const;
      } catch {
        return [id, state.overlaps.team[id] ?? []] as const;
      }
    }))).filter(([, found]) => found.length));
    if (JSON.stringify(team) !== JSON.stringify(state.overlaps.team)) set({ overlaps: { ...state.overlaps, team } });
  }

  /** How many status events the engine has sent: `load` keeps a newer one over its own earlier snapshot. */
  let engineEvents = 0;
  let workWatch: ReturnType<typeof watchWork> | undefined;
  function watchWork() {
    const { visibilityTarget: doc = typeof document === "undefined" ? null : document,
      schedule = setTimeout, cancel = clearTimeout } = ports.watchTimers ?? {};
    const target = ports.focusTarget ?? (typeof window === "undefined" ? null : window);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let closed = false;
    let reading = false;
    let again = false;

    const visible = () => !closed && doc?.visibilityState !== "hidden";
    async function refresh() {
      cancel(timer);
      timer = undefined;
      if (!visible()) return;
      // An ask or a completion can arrive during a read. Follow it with one fresh snapshot.
      if (reading) { again = true; return; }
      reading = true;
      do {
        again = false;
        set({ work: { ...state.work, loading: true, failure: null } });
        try {
          const items = workItems(await ports.workList());
          if (!closed) {
            set({ work: { loading: false, items, failure: null, loadedAt: ports.now() } });
            refreshGlance();
            teamLive.afterWorkList();
            void readOverlaps();
            void teamInbox.refresh();
            readFollows();
            goals.team.refresh();
          }
        } catch (error) {
          if (!closed) set({ work: { ...state.work, loading: false, failure: failureOf(error) } });
        }
      } while (again && visible());
      reading = false;
      if (doc && visible()) timer = schedule(refresh, 30_000);
    }

    doc?.addEventListener("visibilitychange", refresh);
    target?.addEventListener("focus", refresh);
    return {
      refresh,
      dispose() {
        closed = true;
        cancel(timer);
        doc?.removeEventListener("visibilitychange", refresh);
        target?.removeEventListener("focus", refresh);
      },
    };
  }

  function startWorkWatch() {
    workWatch?.dispose();
    workWatch = state.account?.signedIn ? watchWork() : undefined;
    void workWatch?.refresh();
  }

  function disposeAllWatches() {
    workWatch?.dispose();
    workWatch = undefined;
    for (const controller of watches.values()) controller.dispose();
    watches.clear();
    for (const controller of planWatches.values()) controller.dispose();
    planWatches.clear();
    for (const controller of planningWatches.values()) controller.dispose();
    planningWatches.clear();
  }

  async function cloudAction(id: string, act: (controller: ReturnType<typeof watchCloud>) => Promise<void>) {
    const controller = watches.get(id);
    if (!controller) return false;
    updateThread(id, (t) => ({ ...t, cloudError: null }));
    try {
      await act(controller);
      return true;
    } catch (error) {
      updateThread(id, (t) => ({ ...t, cloudError: cloudWords(error) }));
      return false;
    }
  }

  function preference(project: string) {
    return `vix.shareRequests.${state.account?.userId}.${project}`;
  }

  function create(project: Project, instruction: string, mode: ModeID, share = true, choice?: LaneAgentChoice, attachments?: Attachment[], startPoint?: StartPoint, issue?: IssueRef, goal?: GoalStart, name = "", quiet = false) {
    const request = newRequest(ports.newID(), project.id, project.name, namedInstruction(name, instruction), ports.now(), mode);
    if (name) request.name = request.title = name;
    if (startPoint) request.startPoint = startPoint;
    if (issue) request.issue = issue;
    if (goal?.context?.trim()) request.goalContext = goal.context.trim();
    const kept = lessons.block(project.id);
    if (kept) request.lessons = kept;
    if (attachments?.length) request.attachments = attachments;
    if (choice && choice.agent !== DEFAULT_AGENT) request.agent = choice.agent;
    const model = choice && startModel(choice.agent, choice.model);
    if (model) request.model = model;
    if (choice?.options) request.options = choice.options;
    const id = request.id;
    const link = matchedTeam(project.id, state.teamProjects);
    if (share && link && state.account?.signedIn && !state.localOnly && state.shareRequests[project.id] !== false) {
      request.localTeam = { share: link.share, project: link.project, teamTitle: link.teamTitle, name: link.name, status: "pending" };
    }
    // `quiet`: the night shift or a schedule started it, so the person stays where they are.
    set({ requests: { ...state.requests, [id]: request }, order: [id, ...state.order], ...(quiet ? {} : { view: { kind: "thread" as const, id } }) });
    goals.started(goal, goalRequest(request));
    // Started from a draft in To do: it's a request now.
    if (!quiet && state.requestPrefill?.todo) setTodos(removeTodo(state.todos, state.requestPrefill.todo));
    return request;
  }

  /** A taken change (cloud_change.rs) that neither New request nor a request holds any more is deleted. */
  let taken: string | null = null;
  const changeOf = (point: StartPoint | undefined) => point?.kind === "change" ? point.change : null;
  listeners.add(() => {
    const held = changeOf(state.requestPrefill?.point);
    if (held === taken) return;
    const left = taken;
    taken = held;
    if (left && !Object.values(state.requests).some((request) => changeOf(request.startPoint) === left)) void ports.discardChange?.(left).catch(() => undefined);
  });

  /** The request New request sends: made, its issue assigned when that was ticked, its bot's suggestion used up. */
  function begin(project: Project, instruction: string, mode: ModeID, share: boolean, choice?: LaneAgentChoice, attachments?: Attachment[], startPoint?: StartPoint,
    from?: StartFrom, name?: string): Request {
    const request = create(project, instruction, mode, share, choice, attachments, startPoint, from?.issue, from?.goal, name);
    // "Assign me" was ticked: the one GitHub write, for the issue the person chose; the request starts either way.
    if (from?.assign && from.issue?.source === "github" && ports.issues) {
      const number = from.issue.number;
      void ports.issues.assign(project.id, number).catch((error) => {
        const reason = (error as { reason?: unknown } | null)?.reason;
        set({ banner: reason === "ghSignedOut"
          ? `Couldn’t assign you to #${number}: sign in to GitHub with gh. The request started anyway.`
          : `Couldn’t assign you to #${number}. The request started anyway.` });
      });
    }
    // Started from a bot's suggestion: its home lists it under Recent while the app holds it.
    const prefill = state.requestPrefill;
    if (prefill) {
      set({ requestPrefill: null });
      if (prefill.bot) localBots.started(prefill.bot, prefill.suggestion, request.id);
    }
    return request;
  }

  const environment = createEnvironments(ports, () => state, change => {
    set({ environments: { ...state.environments, ...change } });
  }, startReady, failureOf);
  const preview = createPreviewWindows(ports, () => state, change => {
    set({ previewWindows: { ...state.previewWindows, ...change } });
  }, failureOf);
  // The strip's tabs changed (terminals, browser tabs). When the one on screen closed, the tab beside it takes its place.
  const setTabs = (change: Partial<Pick<State, "terminalPages" | "browser">>) => {
    const { view } = state;
    const before: View[] = stripTabs(state);
    const left: View[] = stripTabs({ ...state, ...change });
    const has = (tabs: View[]) => tabs.some((tab) => placeKey(tab) === placeKey(view));
    set({ ...change, ...(has(before) && !has(left) ? { view: afterClosing(view, before, left, store.besideTabs()) } : {}) });
  };
  const browsers = createBrowsers(ports, () => state, change => {
    setTabs({ browser: { ...state.browser, ...change } });
  }, failureOf, { adopt: preview.adopt, held: (thread) => state.previewWindows.picked[thread]?.length ?? 0 }, (id) => display({ kind: "browser", id }));
  const checkpointing = createCheckpoints(ports, () => state, checkpoints => set({ checkpoints }), failureOf, changeMoved);
  const aiReviews = createAiReviews(ports, () => state, change => set(change), failureOf, (thread) => walkthroughs.busy(thread));
  const walkthroughs = createWalkthroughs(ports, () => state, walkthroughs => set({ walkthroughs }), failureOf);
  const draftOwner = (thread: string) => owners.get(thread);
  const laneControls = createLaneControls(ports, () => state, laneControls => set({ laneControls }), failureOf, {
    reread: () => store.restore(),
    draft: (thread) => state.drafts[draftOwner(thread) ?? ""]?.[thread] ?? "",
    setDraft: (thread, text) => {
      const owner = draftOwner(thread);
      if (owner) store.editDraft(owner, thread, text);
    },
  });

  /** A folder added to Vix Code. One that was here before has its old id (projects.rs), so what's kept for it is its own
   *  again: its conversations are back in the lists, their agents as the engine has them now. */
  function listed(project: Project) {
    void store.loadRunWithoutAsking();
    void store.loadProjectGroups();
    void store.loadRemovedProjects();
    const back = state.removedRequests.filter((request) => request.projectId === project.id);
    asOne(() => {
      for (const request of back) save(request, true);
      set({ projects: state.projects.some(({ id }) => id === project.id) ? state.projects : [...state.projects, project], banner: null,
        ...(back.length ? { removedRequests: state.removedRequests.filter((request) => !back.includes(request)), order: [...state.order, ...back.map(({ id }) => id)] } : {}) });
    });
    void localBots.projectBack(project.id);
    if (!back.length) return;
    void store.restore().then(() => {
      for (const { id } of back) for (const lane of state.requests[id]?.lanes ?? []) {
        if (lane.thread && !lane.thread.cloud && !lane.gone) void checkpointing.load(lane.threadId);
      }
    });
  }

  /** Requests removed for good, in the lists or put aside with their project: what the window keeps for them goes too. Their
   *  goal keeps the task's words; a team request stays in the goal, read from the team's list. `spent`: goalStore.ts. */
  function forgetRequests(gone: readonly Request[], spent?: Parameters<typeof goals.forget>[2]) {
    const requests = { ...state.requests }, threads = { ...state.threads }, checkpoints = { ...state.checkpoints };
    const laneControls = { ...state.laneControls }, aiReviews = { ...state.aiReviews }, drafts = { ...state.drafts };
    const ids = new Set(gone.map(({ id }) => id)), lanes = gone.flatMap((request) => request.lanes.map(({ threadId }) => threadId));
    for (const request of gone) {
      planWatches.get(request.id)?.dispose();
      planWatches.delete(request.id);
      goals.forget(request, request.cloud || request.localTeam?.status === "shared" ? null : goalState(requestColumn(request), request.phase === "cancelled"), spent);
      delete requests[request.id];
      delete drafts[request.id];
    }
    for (const thread of lanes) {
      watches.get(thread)?.dispose();
      watches.delete(thread);
      owners.delete(thread);
      delete threads[thread];
      delete checkpoints[thread];
      delete laneControls[thread];
      delete aiReviews[thread];
    }
    forgetFiles(lanes);
    set({ requests, threads, checkpoints, laneControls, aiReviews, walkthroughs: walkthroughs.without(lanes), drafts,
      order: state.order.filter((id) => !ids.has(id)), removedRequests: state.removedRequests.filter(({ id }) => !ids.has(id)) });
  }

  /** Permanently Remove Project Data: what the window keeps for a project that's out goes, as the core's did. */
  function forgetProjectData(project: string) {
    const gone = state.removedRequests.filter((request) => request.projectId === project);
    const threads = gone.flatMap(({ lanes }) => lanes.map(({ threadId }) => threadId));
    forgetRequests(gone);
    prompts.forget(project);
    setTodos(forgetTodos(state.todos, project));
    setDiffNotes(forgetNotes(Object.fromEntries(Object.entries(state.diffComments).filter(([thread]) => !threads.includes(thread))), project));
    lessons.forgetProject(project);
    scheduled.forgetProject(project);
    night.forgetProject(project);
    const keys = [reviewPreferencesKey(project), preference(project), ...threads.map(reviewKey)];
    for (const key of keys) try { ports.preferences?.removeItem?.(key); } catch { /* This computer's storage can't be changed. */ }
  }

  /** The conversations of a project that left go with it, as they are: their apps' tabs close and nothing here shows
   *  them. Whoever looked at one of them, or at a terminal in its folder, goes to one of a project that stays. */
  function putAside(project: string) {
    const { view } = state;
    const mine = ofProject(state.order.flatMap((id) => state.requests[id] ?? []), project).map(({ id }) => id);
    const shown = view.kind === "thread" ? view.id : view.kind === "pull" ? view.request : null;
    const open = shown ? mine.includes(shown) : view.kind === "terminal" && state.terminalPages.some((page) => page.id === view.id && page.project === project);
    for (const id of mine) {
      closeApps(id);
      environment.cancel(id);
      const { finish, candidate, lanes } = state.requests[id]!;
      for (const thread of [finish?.app, candidate?.app, ...lanes.map(({ threadId }) => threadId)]) if (thread) environment.forget(thread);
      for (const { threadId } of lanes) if (state.resumeAt[threadId] !== undefined) store.resumeAtReset(threadId, null);
      lookups.get(id)?.end();
      // Its servers stopped with the project. Try it makes the app again once the request is back.
      void apps.archive(id).catch(() => undefined);
    }
    setTabs({ terminalPages: state.terminalPages.filter((page) => page.project !== project) });
    // One of its tabs was in front, or it was open itself.
    const next = nextOpen(state);
    if (open || state.view !== view) display(next ? { kind: "thread", id: next.id } : { kind: "new" });
    // New request is about a project that's still here, now or the next time it opens.
    if (state.composerProject?.id === project || state.composing === project) {
      const pick = next?.projectId ?? state.projects[0]?.id;
      if (pick) store.pickProject(pick);
      else set({ composerProject: null });
    }
    const requests = { ...state.requests }, threads = { ...state.threads };
    // A question nobody looks up any more doesn't come back with its project.
    const removed = mine.map((id) => (requests[id]!.asides ?? []).reduce((request, aside) => aside.answer && aside.id !== lookups.get(id)?.aside ? request : withoutAside(request, aside.id), requests[id]!));
    for (const { id, lanes } of removed) {
      delete requests[id];
      for (const { threadId } of lanes) {
        owners.delete(threadId);
        delete threads[threadId];
      }
    }
    set({ requests, threads, removedRequests: [...state.removedRequests, ...removed], order: state.order.filter((id) => !mine.includes(id)) });
  }

  /** Restored lanes whose environment Rust routes again (`environmentPort`, `coordinatorEnvironmentsV1`): their Dev
   *  server and Preview window rows come back stopped, configured from the project file as it is now. Nothing starts:
   *  Start asks for trust as it does for any lane. */
  async function restoreEnvironments(statuses: Record<string, LaneStatus>) {
    const api = ports.environments;
    if (!api) return;
    const byProject = new Map<string, { thread: string; port: number; copy?: string }[]>();
    for (const [thread, status] of Object.entries(statuses)) {
      if (status.status !== "live" || status.lane.environmentPort === undefined || !owners.has(thread)) continue;
      const lanes = byProject.get(status.lane.projectId) ?? [];
      lanes.push({ thread, port: status.lane.environmentPort, ...(status.lane.copy ? { copy: status.lane.copy } : {}) });
      byProject.set(status.lane.projectId, lanes);
    }
    for (const [project, lanes] of byProject) {
      let inspection: Inspection;
      try { inspection = await api.inspect(project); } catch { inspection = { trusted: false }; }
      for (const lane of lanes) environment.restored(lane.thread, lane.port, inspection, lane.copy);
    }
  }

  /** Each lane's figures as the engine reports them now, read before it frees the lanes (it lists them no longer after):
   *  only what was reported, by thread; a lane it couldn't read keeps nothing. */
  async function keepUsage(threads: readonly string[]): Promise<Record<string, KeptUsage>> {
    const read = ports.lanes?.usage;
    const kept: Record<string, KeptUsage> = {};
    if (!read || state.engine.features?.usage !== "available") return kept;
    await Promise.all(threads.map(async (thread) => {
      try {
        const usage = keptUsage(await read(thread));
        if (usage) kept[thread] = usage;
      } catch { /* Nothing reported to keep. */ }
    }));
    return kept;
  }

  async function launch(request: Request) {
    const { readyToStart } = orderLanes(request.lanes);
    if (request.cloud || (!readyToStart.length && state.requests[request.id] === request)) return;
    save(request);
    if (!readyToStart.length) return;
    await environment.prepare(request.id);
  }

  const PASS_TURNS = 100;
  /** An agent's turn is over, as the engine says it. */
  const ENDED = new Set(["needsReview", "complete", "failed", "stopped"]);

  /** How often a lane's start was asked for again while the engine still had an earlier agent open. */
  const early = new Map<string, number>();

  async function startReady(id: string, inspection: Inspection, failure?: Failure) {
    let request = state.requests[id];
    if (!request || request.cloud) return;
    // Recompute after inspection or trust. Stop all and other lanes can have changed what's ready.
    const { readyToStart } = orderLanes(request.lanes);
    // Reserve every ready thread before crossing IPC. Even a synchronous task notification or a repeated
    // approval must never start a lane twice. A response belongs to its request regardless of navigation.
    if (!readyToStart.length) return;
    for (const lane of readyToStart) request = startLane(request, lane.id, ports.now());
    // What Review read is older than what this one changes. What is published stays: its change goes into the same pull request.
    if (request.publication && request.publication.status !== "publishing" && readyToStart.some((lane) => lane.writes)) {
      checks.delete(request.id);
      request = reopened(request);
    }
    save(request);
    const batch = request;
    await Promise.all(readyToStart.map(async (lane) => {
      try {
        if (failure) throw failure;
        environment.configure(lane.threadId, inspection);
        const after = upstreamThreads(batch, lane), asked = askedFor(batch, lane), plan = planAtStart(asked, lane), files = startsWith(asked, lane);
        // A change that was taken over is in the copy of the agent that began with it. A later message's agents begin where
        // the ones before them did: a branch may have moved since.
        const point = after.length && (lane.exchange || batch.startPoint?.kind === "change") ? undefined : batch.startPoint;
        // Only the agent the request started with: one added later starts from the commit, or after another.
        const changes = lane.id === batch.lanes[0]?.id ? batch.changes : undefined;
        // The lane shows at once, with a progress row and Cancel, while its copy is made (model/workspaces.ts).
        updateThread(lane.threadId, (t) => ({ ...t, creating: { since: ports.now(), setup: !!(inspection.trusted && inspection.file?.setup) } }));
        const started = await ports.start(lane.threadId, batch.projectId, laneInstruction(batch, lane), batch.mode,
          after.length ? after : undefined, lane.name, inspection.trusted ? inspection.file?.sha256 : undefined, teamStart(batch, lane),
          { agent: laneAgent(lane), model: lane.model ?? null, ...(lane.options ? { options: lane.options } : {}) }, files?.length ? refsOf(files) : undefined, point, undefined, changes,
          // An agent that changes files settles what those before it overlap in, also with a commit that came in since,
          // then builds on that.
          lane.writes && after.length && laneFeature(state.engine, "settles") ? true : undefined,
          plan === "first" || undefined, plan === "approved" || undefined,
          // Trying everything the plan lists in the app takes many small steps.
          isFinalPass(lane) && laneFeature(state.engine, "collab1") ? PASS_TURNS : undefined);
        early.delete(lane.threadId);
        if (lane.exchange && (started as { startedFrom?: unknown } | null)?.startedFrom === "earlierCommit") {
          updateThread(lane.threadId, (t) => notice(t, "info", "Your project’s folder is on another branch now. This goes on from the commit the earlier work began at.", ports.now()));
        }
        const overlaps = (started as { conflicts?: unknown } | null)?.conflicts;
        if (!isFinalPass(lane) && Array.isArray(overlaps) && overlaps.length) {
          updateThread(lane.threadId, (t) => notice(t, "info", `Starts by settling ${overlaps.length === 1 ? String(overlaps[0]) : `${overlaps.length} files`}, which ${after.length > 1 ? "earlier agents changed at the same place" : "changed at the same place in your project meanwhile"}.`, ports.now()));
        }
        // The lane's choices as it started with them, for its composer's model and options control.
        updateThread(lane.threadId, thread => ({ ...thread, choice: { model: lane.model ?? null, effort: lane.options?.effort ?? null,
          thinking: lane.options?.thinking ?? null, fast: lane.options?.fast ?? null } }));
        const { branch } = copyBranch((started as { branch?: unknown } | null)?.branch);
        updateThread(lane.threadId, thread => withoutCreating(branch ? { ...thread, branch } : thread));
        if (batch.mode === "bypassPermissions" && inspection.file && !inspection.trusted) {
          updateThread(lane.threadId, (t) => notice(t, "info", "Started without this project’s setup file, which you haven’t trusted yet.", ports.now()));
        }
        // Its copy waits with the person's changes, as a lane brought back does: their Send was the go.
        if (changes) {
          try {
            await ports.steer(lane.threadId, FIX_GO);
          } catch (error) {
            updateThread(lane.threadId, (t) => ({ ...notice(t, "failed", failureOf(error).message, ports.now()), forkWaiting: true }));
          }
        }
        void workspaces.dependencies(lane.threadId);
        void laneMessages.joined(batch.id);
        // A copy that starts with a change waits for a message (`restorePatchV1`). Send was the person's go: it begins now.
        if (point?.kind === "change") {
          updateThread(lane.threadId, (t) => ({ ...t, task: null, forkWaiting: true }));
          await store.steer(lane.threadId, START_FROM_CHANGE, undefined, "app");
        }
      } catch (error) {
        const failure = failureOf(error);
        if (failure.reason === "attachmentSecrets") prompts.forget(batch.projectId, wordsOf(batch));
        updateThread(lane.threadId, withoutCreating);
        const current = state.requests[id];
        if (failure.reason === "startCancelled" && current) {
          environment.forget(lane.threadId);
          save({ ...current, lanes: current.lanes.map((other) => other.id !== lane.id || !other.thread ? other
            : { ...other, cancelled: true, thread: notice({ ...withoutCreating(other.thread), startCancelled: true }, "info", "Cancelled before the agent began. Its copy was removed.", ports.now()) }) });
          return void apps.settled(id);
        }
        if (failure.reason !== "engineTimeout") environment.forget(lane.threadId);
        const tries = early.get(lane.threadId) ?? 0;
        early.delete(lane.threadId);
        if (failure.reason === "upstreamUnfinished" && current && tries < 6) {
          // It waits again, and the earlier agent's end starts it. One whose turn did end is closed by the engine a moment later.
          save({ ...current, lanes: current.lanes.map((other) => other.id === lane.id ? { ...other, started: false, thread: null, cancelled: !!other.thread?.stopping } : other) });
          if (orderLanes(state.requests[id]!.lanes).readyToStart.some((other) => other.id === lane.id)) {
            early.set(lane.threadId, tries + 1);
            (ports.watchTimers?.schedule ?? setTimeout)(() => { const waiting = state.requests[id]; if (waiting && !isOver(waiting)) void launch(waiting); }, 500);
          }
          return void apps.settled(id);
        }
        if (failure.reason === "projectFileChanged" && current && inspection.trusted) {
          const lanes = current.lanes.map(other => other.id === lane.id
            ? { ...other, started: false, thread: null, cancelled: !!other.thread?.stopping } : other);
          save({ ...current, lanes });
          await environment.prepare(id, undefined, true);
          return void apps.settled(id);
        }
        const settled = failure.reason === "baseConflict" && current && !lane.committedOnly && laneFeature(state.engine, "settles")
          && !current.lanes.some((other) => other.id === lane.id && other.thread?.stopping) ? settleFirst(current, lane, failure.files ?? [], ports.newID) : null;
        if (settled) return launch({ ...settled, updatedAt: ports.now() });
        if (failure.reason === "baseConflict" && current && !lane.committedOnly) {
          const lanes = current.lanes.map((other) => {
            if (other.id !== lane.id) return other;
            const cancelled = !!other.thread?.stopping;
            return { ...other, started: false, thread: null, cancelled, baseConflict: cancelled ? undefined : failure.files ?? [] };
          });
          save({ ...current, lanes, updatedAt: ports.now() });
          return void apps.settled(id);
        }
        updateThread(lane.threadId, (t) => {
          const failed = apply(t, "thread.failed", { message: failure.message }, ports.now());
          // A failed setup's last lines, for the lane's "Didn't start" row.
          return failure.reason === "setupFailed" && failure.lines?.length ? { ...failed, setupLog: failure.lines.slice(-20) } : failed;
        });
        void apps.settled(id);
      }
    }));
  }

  /** Restore's second half with an engine that takes a saved patch (`restorePatchV1`): each lane freed with its changes
   *  saved comes back as a new copy with them, waiting for a message (no agent runs until the person writes). */
  async function bringBack(id: string, threads: readonly string[]) {
    await Promise.all(threads.map(async (threadId) => {
      const request = state.requests[id];
      const lane = request?.lanes.find((each) => each.threadId === threadId);
      if (!request || request.archived || !lane?.thread || lane.gone !== "copy") return;
      // The lane is coming back: its progress row shows instead of "No longer on this Mac" while the copy is made.
      const setLane = (change: (lane: Lane) => Lane) => {
        const current = state.requests[id];
        if (current) save({ ...current, lanes: current.lanes.map((other) => other.threadId === threadId ? change(other) : other) });
      };
      setLane(({ gone: _, ...kept }) => ({ ...kept, thread: kept.thread && { ...kept.thread, creating: { since: ports.now(), setup: false, restoring: true } } }));
      try {
        const started = await ports.start(threadId, request.projectId, laneInstruction(request, lane), request.mode, undefined, lane.name, undefined, undefined,
          { agent: laneAgent(lane), model: lane.model ?? null, ...(lane.options ? { options: lane.options } : {}) }, undefined, undefined, true);
        const { branch } = copyBranch((started as { branch?: unknown } | null)?.branch);
        const current = state.requests[id];
        if (!current) return;
        save({ ...current, updatedAt: ports.now(), lanes: current.lanes.map((other) => {
          if (other.threadId !== threadId || !other.thread) return other;
          const back = { ...withoutCreating(other.thread), task: null, forkWaiting: true, ...(branch ? { branch } : {}) };
          return { ...other, thread: notice(back, "info", "Back with the changes saved when it was archived. Send a message to go on from them.", ports.now()) };
        }) });
        void workspaces.dependencies(threadId);
      } catch (error) {
        const failure = failureOf(error);
        // Still without a copy: it says so again, with why.
        setLane((other) => ({ ...other, gone: "copy", thread: other.thread && apply(withoutCreating(other.thread), "thread.failed", { message: failure.message }, ports.now()) }));
      }
    }));
  }

  /** Never ask needs the person's native yes before anything starts; a no leaves everything as it was. */
  async function modeAllowed(project: string, mode: string, agent?: string | null, team = false) {
    if (mode !== "bypassPermissions" || !ports.confirmMode) return true;
    try {
      return await ports.confirmMode(project, mode, agent ?? DEFAULT_AGENT, team);
    } catch {
      // The core asks again when the lane starts and reports its own refusal there.
      return true;
    }
  }

  /** Callers await this only for Never ask, so other starts keep their synchronous guards. After a yes, the
   *  request must still be the one asked about (a second press may have started it meanwhile). */
  async function bypassConfirmed(request: Request, localProject?: Project) {
    if (!(await modeAllowed(localProject?.id ?? request.projectId, request.mode, request.agent, !!request.localTeam))) return false;
    return state.requests[request.id] === request;
  }

  function runSingle(request: Request) {
    const lanes = lanesFromPlan({ status: "one_agent", readOnly: false, title: "", summary: "" }, request.instruction, [request.id],
      { single: requestAgentChoice(request) });
    return launch({ ...request, phase: "active", planError: null, cloud: undefined, cloudApprovalError: null, lanes });
  }

  /**
   * The planner's context for a team project's request: the project's name and its team's saved facts and rules
   * (`buildPlanContext`; words, components and routes only, never paths). Nothing extra for any other project, or when
   * the memory can't be read: the planner then plans from the project's name, as before. One part of a change across
   * repositories says so and names the others, so nothing is planned here for them.
   */
  async function planContext(request: Request): Promise<PlanContext | undefined> {
    const context = await teamContext(request);
    const part = acrossPlanLine(request);
    if (!part) return context;
    const { title, description, text } = context ?? buildPlanContext(request.projectName);
    return { title, description, text: `${part}\n\n${text}` };
  }

  async function teamContext(request: Request): Promise<PlanContext | undefined> {
    const link = state.account?.signedIn && !state.localOnly ? state.teamProjects.find((each) => each.localProjectIds?.includes(request.projectId)) : undefined;
    if (!link || state.teamMemory.available === false) return undefined;
    await teamMemory.load(link.share, link.project);
    const memory = state.teamMemory.pages[`${link.share}:${link.project}`]?.memory;
    if (!memory) return undefined;
    const { title, description, text } = buildPlanContext(request.projectName || link.name, planMemoryLines(memory.items));
    return { title, description, text };
  }

  /** The request while its plan is still being made: cancelled, removed or started meanwhile, a late answer is nobody's. */
  const planningNow = (id: string) => (state.requests[id]?.phase === "planning" ? state.requests[id]! : null);

  const planRuns = new Map<string, symbol>();

  interface PlanAnswer { proposal: PlanProposal; interactionId: string | null }

  /** Notes how a planner answered, and how long it took. */
  function planNote(request: string, source: "here" | "server") {
    const asked = ports.now();
    return (outcome: ReturnType<typeof planOutcome>) => noteRun({ step: "plan", request, source, ...outcome, seconds: Math.max(0, Math.round((ports.now() - asked) / 1000)) });
  }

  /** Vixentio's planner (`work.plan`: the words, never code), or null whenever it has no answer Vix Code can use: no
   *  connection, no Pro or team seat, a limit, a plan that isn't one. */
  async function planOnServer(request: Request, context: PlanContext | undefined): Promise<PlanAnswer | null> {
    if (state.localOnly || state.account?.signedIn === false) return null;
    const note = planNote(request.id, "server");
    try {
      const { title, description, text } = context ?? buildPlanContext(request.projectName);
      const asked = serverPlan(request, exchangeNow(request) ? { title, description, text: `${askedBefore(request)}\n\n${text}` } : context);
      const result = await ports.planRequest(request.projectId, asked.words, asked.context);
      if (result.redactedSecrets > 0) prompts.forget(request.projectId, wordsOf(request));
      const read = parsePlanProposal(result.proposal), knows = "plan_first" in (result.proposal as object);
      const proposal = read.status !== "unclear" && !knows && asksForPlan(request.instruction) ? { ...read, planFirst: true as const } : read;
      note(planOutcome(proposal));
      // It reads neither the project nor what was made: what it can't tell from the words, the agent can.
      return exchangeNow(request) && proposal.status === "unclear" ? null : { proposal, interactionId: result.interactionId };
    } catch (error) {
      note(planFailure(error));
      return null;
    }
  }

  /** The planner on this computer: Claude Code reads the project and says how to split the request (engine `planHereV1`).
   *  Only for a request that is Claude Code's: another agent's words never go to it. Null when it has no answer. */
  async function planHere(request: Request, context: PlanContext | undefined): Promise<PlanAnswer | { answered: string } | null> {
    if (!ports.herePlan || state.engine.features?.planHere !== "available" || requestAgentChoice(request).agent !== DEFAULT_AGENT) return null;
    const later = exchangeNow(request) > 0;
    if (later && !laneFeature(state.engine, "planFollowUps")) return null;
    // Whoever didn't finish has nothing to read yet: the planner is told of them. Before anything changed there is only the
    // project to read, and what was said.
    const after = later ? basisThreads(leaveUnfinished(request)) : [], before = later ? soFar(request, after.length && laneFeature(state.engine, "collab1") ? 20_000 : 12_000) : "";
    const known = [context?.text, later && !after.length ? `Earlier in this conversation:\n${before}` : null].filter(Boolean).join("\n\n") || null;
    const id = ports.newID();
    const started = ports.now();
    const note = planNote(request.id, "here");
    save({ ...request, herePlan: { id } });
    try {
      const answer = await ports.herePlan.make(id, request.projectId, planWords(request), known,
        ...(after.length ? [{ after, soFar: before }] : []));
      // Whatever became of the request meanwhile, the run cost what it cost.
      const current = state.requests[request.id];
      if (current && answer.costUSD !== undefined) save(withPlanCost(current, answer.costUSD, ports.now()));
      if (answer.succeeded && answer.answered && later) {
        // What it said is the answer: nobody has to work for it.
        herePlanSaid(id, { text: replies.end(id) });
        const now = planningNow(request.id), answered = now?.herePlan?.id === id ? now.herePlan.words : undefined;
        if (answered) { note({ outcome: "answered" }); return { answered }; }
      }
      const proposal = answer.succeeded ? parsePlanProposal(plainProposal(answer.proposal)) : null;
      note(proposal ? planOutcome(proposal) : planFailure(answer));
      if (proposal) {
        herePlanSaid(id, { text: replies.end(id) });
        const planned = planningNow(request.id);
        if (planned?.herePlan?.id === id) save({ ...planned, herePlan: { ...planned.herePlan, seconds: Math.max(1, Math.round((ports.now() - started) / 1000)) } });
        return { proposal, interactionId: null };
      }
    } catch (error) {
      // Below: as without an answer.
      note(planFailure(error));
    }
    // Another planner answers instead: what this one was thinking isn't about that plan.
    replies.end(id);
    const left = planningNow(request.id);
    if (left?.herePlan?.id === id) save({ ...left, herePlan: { id } });
    return null;
  }

  /** What the planner on this computer says while it thinks (`plan.hereActivity`): kept with its request, message by message. */
  function herePlanSaid(id: string, { text, reads }: { text?: string; reads?: true }) {
    const asked = text && Object.values(state.requests).find(({ asides }) => asides?.some((aside) => aside.id === id));
    if (asked) {
      const aside = asked.asides!.find((each) => each.id === id)!;
      return save(withAside(asked, { ...aside, answer: [aside.answer, text].filter(Boolean).join("\n\n").slice(0, ANSWER) }));
    }
    const request = Object.values(state.requests).find((each) => each.phase === "planning" && each.herePlan?.id === id);
    if (!request?.herePlan || (!text && (!reads || request.herePlan.reads))) return;
    const words = [request.herePlan.words, text].filter(Boolean).join("\n\n").slice(0, PLAN_WORDS);
    save({ ...request, herePlan: { ...request.herePlan, ...(words ? { words } : {}), ...(reads ? { reads } : {}) } });
  }

  /** Questions being looked up, by request. The person's next words end that, so everything they say arrives in the order
   *  they said it. */
  // (`lookedUp`; `say`, `writesMore` and the queue for words to one agent.)
  // `routed`: a message to nobody in particular, which more words can still join.
  const lookups = new Map<string, { aside: string; at: number; end(joined?: boolean): void; stop(): void; over: Promise<void>; routed?: { words: string; attached: Attachment[] } }>();
  /** The person asks something while work goes on: it is answered from what is known of it, and nobody at work is stopped or
   *  written to for it. When that doesn't answer it, it is a message like any other and is passed on to `threads`, who were
   *  at work or done when it was asked. With `who` works on it, it goes to those it concerns, each its own part. */
  function askAside(id: string, words: string, threads: readonly string[], who?: readonly Worker[], attached?: Attachment[]): Promise<void> {
    let end = (_joined?: boolean) => {}, joined = false, stopped = false;
    const ended = new Promise<null>((resolve) => { end = (more) => { joined = !!more; resolve(null); }; }), question = ports.newID();
    const over = (async () => {
      const left = await lookUp(id, question, words, ended, who, attached), found = lookups.get(id), still = state.requests[id];
      // On its way from here: what the person writes now is a message of its own.
      if (found?.aside === question) found.routed = undefined;
      if (joined && still) save(withoutAside(still, question));
      if (!left || joined) return;
      if (!stopped && (left.route ? await passParts(id, left.aside, left.route, who!, () => stopped) : await passOn(id, words, threads, attached))) return;
      // The words stay where the person sees them, and say that nobody has them.
      const now = state.requests[id];
      if (now) save(withAside(now, { ...left.aside, answer: NOT_PASSED }));
    })().finally(() => { if (lookups.get(id)?.over === over) lookups.delete(id); });
    lookups.set(id, { aside: question, at: ports.now(), end, stop: () => { stopped = true; end(); }, over, ...(who ? { routed: { words, attached: attached ?? [] } } : {}) });
    return over;
  }
  /** Each agent it concerns gets its own part of the person's message, and what it is stays beside the work. False: nobody
   *  got anything, or there was only something to try and that can't be. `stopped`: the person stopped all of it meanwhile. */
  async function passParts(id: string, aside: Aside, route: MessageRoute, who: readonly Worker[], stopped: () => boolean): Promise<boolean> {
    const now = state.requests[id];
    if (!now || now.archived || now.phase === "cancelled" || isOver(now)) return false;
    // Stopped by the person since, or failed: this doesn't start it again.
    const broke = ({ lane, agent }: Worker, request = state.requests[id]!) => {
      const at = request.lanes.find(({ threadId }) => threadId === lane.threadId), stage = at && laneStage(at, request.lanes);
      return !at || !!at.cancelled || ((stage === "stopped" || stage === "failed") && stage !== agent.stands);
    };
    // Everyone is done by now: it's the next thing the person asks for, and is seen with all of the work there.
    if (takesReply(now) && !who.some((each) => broke(each, now))) {
      save(withoutAside(now, aside.id));
      if (await store.reply(id, aside.question, aside.attachments, true)) return true;
    }
    if (route.everyone) {
      save(withoutAside(state.requests[id]!, aside.id));
      return tellThem(id, aside.question, who.filter((each) => !broke(each) && !hearsLater(each.lane)).map(({ lane }) => lane), aside.attachments);
    }
    const to: Passed[] = route.to.map(({ thread, words }) => ({ thread, words, state: "going" }));
    // Kept after each one: whoever closes the app now finds who has theirs.
    const put = () => {
      const left = state.requests[id];
      if (left) save(withAside(left, { ...aside, answer: route.said || "I’m on it.", ...(to.length ? { to: [...to] } : {}), ...(route.together.length ? { together: route.together } : {}) }));
    };
    put();
    for (const [index, { thread, words }] of route.to.entries()) {
      const lane = state.requests[id]?.lanes.find(({ threadId }) => threadId === thread), text = passedOn(words, aside.question), from = { routed: aside.id };
      const became: Passed["state"] = !lane || stopped() || broke(who.find((each) => each.lane.threadId === thread)!) ? "missed"
        : hearsLater(lane) ? (tellLater(id, [lane], text, aside.attachments, from).length ? "missed" : "waits")
        : await store.steer(thread, text, aside.attachments, from) ? "sent" : "missed";
      to[index] = { thread, words, state: became };
      put();
    }
    return to.length ? to.some(({ state }) => state !== "missed") : route.together.length > 0;
  }
  /** For agents that haven't begun: they read it in their first words, or after the turn that is starting. Those it didn't
   *  fit into any more. */
  function tellLater(id: string, lanes: readonly Lane[], words: string, attached?: Attachment[], from?: Exclude<Sender, "app">): string[] {
    const request = state.requests[id];
    if (!request) return lanes.map(({ threadId }) => threadId);
    const later = lanes.map(({ threadId }) => request.lanes.find((lane) => lane.threadId === threadId)!);
    const full = later.filter((lane) => !lane.started && !hasRoomFor(request, lane, words));
    const reads = later.filter((lane) => !lane.started && !full.includes(lane) && lane.told?.at(-1) !== words);
    if (reads.length) {
      save({ ...request, lanes: request.lanes.map((lane) => {
        if (!reads.includes(lane)) return lane;
        const files = [...(lane.attached ?? []), ...(attached ?? [])];
        return { ...lane, told: [...(lane.told ?? []), words].slice(-TOLD_KEPT), ...(files.length && (startsWith(request, { attached: files })?.length ?? 0) <= ATTACHMENT_LIMITS.count ? { attached: files } : {}) };
      }) });
    }
    for (const lane of later) if (lane.started && lane.queued?.items.at(-1)?.text !== words && queueing.add(lane.threadId, words, from)) full.push(lane);
    return full.map((lane) => lane.threadId);
  }
  const NOT_PASSED = "This needs an agent, and work had stopped by the time that was clear. Nobody got it, so send it again if you still want it.";
  /** Where a question goes that nothing known of the work answers: to those it was for, unless the person stopped them
   *  meanwhile; as the next message once they are all done; or to whoever has everyone's work by then. False: to nobody. */
  async function passOn(id: string, words: string, threads: readonly string[], attached?: Attachment[]): Promise<boolean> {
    const now = state.requests[id];
    if (!now || now.archived || now.phase === "cancelled" || isOver(now)) return false;
    const stage = (lane: Lane) => laneStage(lane, now.lanes), busy = (lane: Lane) => ["running", "needs-you"].includes(stage(lane));
    const mine = now.lanes.filter(({ threadId }) => threads.includes(threadId)), left = mine.filter((lane) => !["stopped", "failed"].includes(stage(lane)));
    if (!left.length) return false;
    if (left.length === mine.length && takesReply(now) && await store.reply(id, words, attached, true)) return true;
    // A reviewer changes nothing: with only one of those at work, they go to everyone a message reaches now.
    const others = now.lanes.filter((lane) => lane.thread && !lane.cloud && lane.writes && busy(lane));
    const to = left.some(busy) ? left : others.length ? others
      : messageAll(now, followUpsHere(state.engine), laneFeature(state.engine, "plans2")).gets.filter((lane) => !["stopped", "failed"].includes(stage(lane)));
    return tellThem(id, words, to, attached);
  }
  /** The person's own words to several, by itself: who it didn't reach is said above the page. False: nobody has them. */
  async function tellThem(id: string, words: string, to: readonly Lane[], attached?: Attachment[]): Promise<boolean> {
    if (!to.length) return false;
    // Somebody who hasn't started may be missed as well: whether anybody has the words is about those they were sent to.
    const missed = await store.tellAll(id, words, to.map(({ threadId }) => threadId), attached), now = state.requests[id]!;
    if (to.every(({ threadId }) => missed.includes(threadId))) return false;
    // One that hasn't started has no room for more words, and would have none the next time either.
    const names = (began: boolean) => now.lanes.filter(({ threadId, started }) => missed.includes(threadId) && !!started === began).map(({ name }) => name).join(", ");
    if (missed.length) set({ banner: [names(true) && `Your message didn’t reach ${names(true)}. Send it again.`, names(false) && `Your message didn’t fit into what ${names(false)} will read.`].filter(Boolean).join(" ") });
    return true;
  }
  /** Null once it is answered, and else the question as it was asked, with who has something to do because of it. */
  async function lookUp(id: string, aside: string, words: string, ended: Promise<null>, who?: readonly Worker[], attached?: Attachment[]): Promise<{ aside: Aside; route?: MessageRoute | null } | null> {
    const request = state.requests[id];
    if (!request || !ports.herePlan) return null;
    const note = planNote(id, "here"), asked: Aside = { id: aside, at: ports.now(), question: words, exchange: exchangeNow(request), ...(attached?.length ? { attachments: attached } : {}) };
    save(withAside(request, asked));
    const now = () => state.requests[id]?.asides?.find((each) => each.id === aside);
    let answered = false, route: MessageRoute | null = null;
    try {
      const answer = await Promise.race([ports.herePlan.make(aside, request.projectId, words, null, { soFar: soFarNow(request), atWork: true, ...(who ? { agents: who.map(({ agent }) => agent), together: becomesOne(request) } : {}) }), ended]);
      if (!answer) {
        void ports.herePlan.stop(aside).catch(() => undefined);
        throw { reason: "cancelled", message: "The person wrote again." };
      }
      const current = state.requests[id];
      if (current && answer.costUSD !== undefined) save(withPlanCost(current, answer.costUSD, ports.now()));
      if (answer.succeeded && answer.answered) herePlanSaid(aside, { text: replies.end(aside) });
      answered = !!answer.succeeded && !!answer.answered && !!now()?.answer;
      if (who && !answered && answer.succeeded) route = parseRoute(answer.route, who);
      note(answered ? { outcome: "answered" } : answer.succeeded ? { outcome: "one" } : planFailure(answer));
    } catch (error) {
      note(planFailure(error));
    }
    replies.end(aside);
    const left = state.requests[id];
    if (!answered && !route && left) save(withoutAside(left, aside));
    return answered ? null : { aside: asked, route };
  }
  /** Whether everyone's work is put into one app at the end, where what needs all of it can be tried (finishedAppStore.ts). */
  const becomesOne = (request: Request): boolean => laneFeature(state.engine, "finishedApp") && laneFeature(state.engine, "settles") && request.mode !== "alwaysAsk" && !request.coordinator && !racing(request) &&
    contenders(request).filter((lane) => lane.writes && !lane.cancelled).length > 1;
  /** The person writes again: what they asked before goes on first. */
  async function lookedUp(id: string) {
    lookups.get(id)!.end();
    await lookups.get(id)?.over;
  }
  /** Whether a question may be answered that way: by Claude Code here, for a request that is Claude Code's. */
  const answersAsides = (request: Request, words: string, attached?: Attachment[]): boolean => mayAsk(words) && !attached?.length && asksHere(request);
  const asksHere = (request: Request): boolean => !request.cloud && !request.coordinator && !request.acrossPlan &&
    !!ports.herePlan && laneFeature(state.engine, "collab1") && laneFeature(state.engine, "planHere") && requestAgentChoice(request).agent === DEFAULT_AGENT;

  /** What a request was before the message that is being planned, for one that turns out to need no work. */
  const undone = new Map<string, Request>();
  /** The planner answered the person's newest message itself: it is no message to work for. What was there before it stands,
   *  its app and its review too. False when that isn't known any more. */
  function answeredBy(request: Request, answer: string): boolean {
    const before = undone.get(request.id);
    undone.delete(request.id);
    if (!before || exchangeNow(before) + 1 !== exchangeNow(request)) return false;
    save({
      ...withAside(withoutExchange(request, before), { id: request.herePlan!.id, at: request.askedAt ?? ports.now(), question: request.instruction, answer, exchange: exchangeNow(before), rest: true }),
      ...(request.planCosts ? { planCosts: request.planCosts } : {}), updatedAt: ports.now(),
    });
    return true;
  }

  const FULL = "This conversation has as many agents as it can hold. Publish what is here, or start a new request.";

  /** Whether a later message's plan would take more agents than a conversation can hold. */
  const tooMany = (request: Request): boolean => exchangeNow(request) > 0 && request.proposal?.status === "planned" && contenders(leaveUnfinished(request)).length + request.proposal.agents.length > LANES;

  /** One agent takes the person's newest message: the one that has everyone's work in its hands goes on with it, and else a
   *  new one starts on that work. */
  async function oneGoesOn(request: Request): Promise<void> {
    const plan = request.proposal?.status === "one_agent" ? request.proposal : null;
    const ready = plan?.readOnly ? request : leaveUnfinished(request);
    const lane = plan?.planFirst ? undefined : inHand(ready);
    // It goes to the very agent that waits for the person's answer: that is one, and nobody who waits for that is left out.
    if (lane && !plan?.readOnly && questions(request).some((question) => question.lane.threadId === lane.threadId)) return unfinishedGoesOn(request);
    if (lane) {
      return tellOne({ ...goOnWith(ready, [lane.threadId], !!plan?.readOnly), planError: null, updatedAt: ports.now() }, lane);
    }
    if (!passFits(ready)) return save(withPlanError(request, { reason: "local", message: FULL }, ports.now()));
    await launch({ ...ready, phase: "active", planError: null, updatedAt: ports.now(), lanes: [...ready.lanes, ...withAgents(leaveUnfinished(ready), () => ports.newID(), { single: requestAgentChoice(request) })] });
  }

  /** The person's newest message goes to an agent that is there. When it can't take it now, that is said where the message
   *  stands, with another try. */
  async function tellOne(request: Request, lane: Lane) {
    save(request);
    if (await store.steer(lane.threadId, request.instruction, request.attachments)) return;
    const now = state.requests[request.id];
    if (now && exchangeNow(now) === exchangeNow(request)) save(withPlanError(now, { reason: "local", message: "This message couldn’t be sent on. Nothing was changed for it." }, ports.now()));
  }

  /** The person wants what was left unfinished: whoever broke off goes on where it stopped, and whoever waited for it starts
   *  after it. */
  async function unfinishedGoesOn(request: Request): Promise<void> {
    const [question, ...more] = questions(request);
    if (question) {
      // The person answers what an agent asked about something a review found: it goes on, and whoever waited for that
      // starts once it is settled.
      const all = [question, ...more], open = goOnUnfinished(request), now = ports.now();
      let next = goOnWith(open.goesOn?.length ? open : request, all.map(({ lane }) => lane.threadId));
      for (const { lane, findings } of all) next = moveTo(next, new Set(findings.map(({ id }) => id)), { state: "repairing", at: now, by: lane.threadId, go: true, words: `The person was asked, and said: ${request.instruction.trim().slice(0, 400)}` });
      for (const { lane } of more) void store.steer(lane.threadId, request.instruction, request.attachments);
      return tellOne({ ...next, planError: null, updatedAt: now }, question.lane);
    }
    const asked = waitsForAnswer(request);
    if (asked) {
      // It may answer what is still open of a review too: whoever has everyone's work says what comes of that.
      const now = ports.now(), open = new Set(allFindings(request).filter(holdsUp).map(({ id }) => id));
      return tellOne({ ...moveTo(goOnWith(request, [asked.threadId]), open, { state: "repairing", at: now, by: asked.threadId, go: true }), planError: null, updatedAt: now }, asked);
    }
    const unchecked = checkUnfinished(request);
    if (unchecked) {
      save({ ...unchecked, planError: null, updatedAt: ports.now() });
      return apps.again(request.id);
    }
    const next = { ...goOnUnfinished(request), planError: null, updatedAt: ports.now() };
    if (!next.goesOn?.length) {
      const open = unmended(request);
      // Nothing is unfinished, whatever the planner took it for: the message is one agent's.
      if (!open.length) {
        const { proposal } = request;
        return oneGoesOn(proposal?.status === "one_agent" ? { ...request, proposal: { ...proposal, continues: undefined, tries: undefined } } : request);
      }
      // What a review found goes back to whose work it is, as if the person had pressed Fix it.
      save({ ...open.reduce((each, { lane, findings }) => moveTo(each, new Set(findings.map(({ id }) => id)), { state: "reported", at: next.updatedAt, by: lane.threadId, go: true }), goOnWith(request, open.map(({ lane }) => lane.threadId))), planError: null, updatedAt: next.updatedAt });
      return apps.settled(request.id);
    }
    const threads = new Set(next.goesOn.map(({ thread }) => thread));
    save(next);
    // They go on by themselves, and hear files only with a message of their own.
    if (request.attachments?.length) for (const thread of threads) if (state.threads[thread]) updateThread(thread, (t) => notice(t, "info", ATTACHMENT_WORDS.resume, ports.now()));
    await Promise.all(next.lanes.filter((lane) => threads.has(lane.threadId) && lane.started).map((lane) => startFailed(lane) ? store.retryLane(lane.threadId) : store.resume(lane.threadId, request.instruction)));
    const now = state.requests[request.id];
    if (now) await launch(now);
  }

  /** The person won't wait for the plan: its run on this computer ends. */
  function stopPlanning(request: Request) {
    acrossPlans.stop(request);
    if (request.phase === "planning" && request.herePlan) void ports.herePlan?.stop(request.herePlan.id).catch(() => undefined);
  }

  /**
   * Send: works out whether the request is one agent's or several's, and starts them. The planner on this computer is asked
   * first: it can read the project, and it says what it thinks while it does. Vixentio's answers when that one can't, and
   * without either one agent takes the request as written: planning
   * never keeps work from starting. Always Ask shows a plan of several first, and so does every mode when the person asked
   * to see one; a question waits for the person in it and
   * in Auto. Never ask starts nothing before the person's native yes, and its question goes to one agent, unless it is
   * about a change to a plan they asked to see.
   */
  async function askPlanner({ id }: Request) {
    // Cancelled and tried again meanwhile, the plan it asked for now is another one.
    const run = Symbol(id);
    planRuns.set(id, run);
    const asking = () => (planRuns.get(id) === run ? planningNow(id) : null);
    const lost = asking() && lostBase(state.requests[id]!);
    if (lost) return save(withPlanError(state.requests[id]!, { reason: "local", message: lost }, ports.now()));
    const context = await planContext(state.requests[id]!).catch(() => undefined);
    let request = asking();
    const here = request && await planHere(request, context);
    request = asking();
    if (request && here && "answered" in here && answeredBy(request, here.answered)) return;
    if (request) undone.delete(id);
    // Nothing is left to go back to: one agent that only reads answers.
    let answer: PlanAnswer | null = here && "answered" in here ? { proposal: { status: "one_agent", title: "", summary: "", readOnly: true }, interactionId: null } : here;
    if (request && !answer) answer = await planOnServer(request, context);
    request = asking();
    if (!request) return;
    // They asked for a change to see what comes of it: without a new plan nothing starts, and a new one waits for them.
    if (!answer && request.planBefore) return save(withPlanError(request, { reason: "local", message: "The plan couldn’t be changed, and nothing started." }, ports.now()));
    if (!answer) noteRun({ step: "plan", request: id, source: "none", outcome: "one" });
    const later = exchangeNow(request) > 0;
    const proposal = answer && (request.planBefore && answer.proposal.status !== "unclear" ? { ...answer.proposal, planFirst: true as const } : answer.proposal);
    const planned = answer && proposal ? withPlanProposal(request, proposal, answer.interactionId, ports.now()) : null;
    const split = planned?.proposal?.status === "planned" ? planned.proposal : null, several = !!split, unclear = planned?.phase === "unclear";
    if (later && split && tooMany(planned!)) return save(withPlanError(planned!, { reason: "local", message: FULL }, ports.now()));
    if (planned && ((split && (planned.mode === "alwaysAsk" || split.planFirst)) || (unclear && (planned.mode !== "bypassPermissions" || request.planBefore)))) return save(planned);
    const starting = planned ?? request;
    // Later messages go on under what the person confirmed for the request, unless that takes several new agents.
    if (starting.mode === "bypassPermissions" && (later ? several : planned?.proposal?.status !== "one_agent")) {
      // A no leaves what there is: the plan to approve, the question, or one agent to start.
      if (planned) save(planned);
      if (!(await bypassConfirmed(starting))) {
        if (!planned && asking()) save(withPlanError(starting, { reason: "local", message: "Never ask wasn’t confirmed, so nothing started." }, ports.now()));
        return;
      }
    }
    if (later && !several) return (starting.proposal?.status === "one_agent" && starting.proposal.continues) || (!answer && waitsForAnswer(starting)) ? unfinishedGoesOn(starting) : oneGoesOn(starting);
    if (!planned || unclear) await runSingle(starting);
    else await launch(approvePlan(planned, several ? () => ports.newID() : [planned.id], ports.now()));
  }

  const acrossPlans = createAcrossPlans(ports, () => state, {
    save, failureOf, modeAllowed, run: runSingle,
    part: (project, title, words, mode, plan, quiet) => create(project, words, mode, true,
      { agent: plan.agent ?? DEFAULT_AGENT, model: plan.model ?? null, options: plan.options ?? null }, undefined, undefined,
      // The issue is the first project's: its pull request is the one that closes it.
      project.id === plan.projectId ? plan.issue : undefined, undefined, title, quiet),
  });

  const bots = createBots(ports, () => state, change => set({ bots: { ...state.bots, ...change } }));
  const teamMemory = createTeamMemory(ports, () => state, change => set({ teamMemory: { ...state.teamMemory, ...change } }));
  const teamSetup = createTeamSetup(ports, () => state, change => set({ teamSetup: { ...state.teamSetup, ...change } }));
  const cloudEnvironment = createCloudEnvironment(ports, () => state, change => set({ cloudEnvironment: { ...state.cloudEnvironment, ...change } }));
  const routineTriggers = createRoutineTriggers(ports, () => state, change => set({ routineTriggers: { ...state.routineTriggers, ...change } }));
  const teamPeople = createTeamPeople({ ...ports, joined: () => store.loadTeams() }, () => state,
    change => set({ teamPeople: { ...state.teamPeople, ...change } }));
  const slack = createSlack(ports, () => state, (change) => set({ slack: { ...state.slack, ...change } }));
  listeners.add(() => void slack.sync());
  const localBots = createLocalBots(ports, () => ({
    localBots: state.localBots,
    available: state.engine.features?.bots === "available",
    viewing: state.view.kind === "bot" && (typeof document === "undefined" || document.hasFocus()) ? state.view.id : null,
    projects: state.projects,
    signedIn: !!state.account?.signedIn && !state.localOnly,
    user: state.localOnly ? null : state.account ? state.account.userId : undefined,
    accountsAvailable: state.engine.features?.connectors === "available",
    memoryAvailable: state.engine.features?.botMemory === "available",
    chatAvailable: state.engine.features?.botChat === "available",
    agents: state.agents,
  }), change => set({ localBots: { ...state.localBots, ...change } }), (bot, answer) => void startBotWork(bot, answer.id, false));

  const startingBotWork = new Set<string>();
  /**
   * Work on code from a bot's thread: a request of the bot's project, one agent, no planner and no team, started without
   * leaving the thread. Its instruction is the person's own words (or, for a suggestion they pressed, Vix Code's one
   * sentence); what the bot wrote is quoted in it. Without a press it starts only when the person asked for it in words
   * and the project's mode asks before it goes further (`startsItself`).
   */
  async function startBotWork(bot: string, answer: string, pressed: boolean, choice?: LaneAgentChoice) {
    const entry = state.localBots.list.find((b) => b.id === bot);
    const items = state.localBots.messages[bot]?.items ?? [];
    const found = items.find((m) => m.id === answer);
    const asked = items.find((m) => m.id === found?.reply);
    const project = state.projects.find((p) => p.id === entry?.project?.id);
    const key = requestKey(answer);
    if (!entry || !found?.request || !project || startingBotWork.has(answer) || state.localBots.started[bot]?.some((s) => s.suggestion === key)) return;
    // The bot's own agent and model unless the person chose others on the card.
    const by = choice ?? { agent: entry.agent, model: entry.model || null };
    const mode = newRequestMode({ project: project.id, agent: by.agent, settings: state.runWithoutAsking });
    if (!agentState(by.agent, state.agents, mode).usable && state.agents) return;
    if (!pressed && !(asked?.kind === "say" && startsItself(found.request, mode))) return;
    startingBotWork.add(answer);
    try {
      if (!(await modeAllowed(project.id, mode))) return;
      const request = create(project, requestWords(entry.name, asked, found.request.text), mode, false, by, undefined, undefined, undefined, undefined, "", true);
      // A pressed suggestion's request is listed by what it is about, not by the sentence every one starts with.
      if (asked?.kind === "do") request.title = asked.text;
      localBots.started(bot, key, request.id);
      await runSingle(request);
    } finally {
      startingBotWork.delete(answer);
    }
  }
  const moved = new Set<string>();
  const hosting = createHosting(ports, () => state, change => {
    if (change.live && moved.size) change.live.tasks = change.live.tasks.filter(t => !moved.has(t.id));
    // Ignore host heartbeats and progress counters. Only asks and run transitions affect the list.
    const before = state.host.live;
    const next = change.live;
    const changed = next && (next.incoming.length !== before.incoming.length ||
      next.incoming.some(ask => !before.incoming.some(old => old.id === ask.id)) ||
      next.tasks.length !== before.tasks.length || next.tasks.some(task => {
        const old = before.tasks.find(item => item.id === task.id);
        return !old || old.run !== task.run || old.state !== task.state || old.status?.word !== task.status?.word;
      }));
    set({ host: { ...state.host, ...change } });
    if (changed) void store.loadWork();
  });
  const moving = createMoves(ports, () => state, change => set({ moves: { ...state.moves, ...change } }), (task, option, run) => {
    // Activation is authoritative. Let the normal watcher fill in the first snapshot, even if temporarily offline.
    const now = ports.now();
    const { link, capMilli } = option;
    const base = newRequest(run, link.project, link.name, task.title, now, task.modeId ?? undefined);
    const lanes = lanesFromPlan({ status: "one_agent", readOnly: false, title: task.title, summary: "" }, task.title, [run]);
    if (task.agent) lanes[0]!.name = task.agent;
    const cloud = { movedFromMac: true, share: link.share, teamTitle: link.teamTitle, plan: false, work: task.work };
    const request = startLane({ ...base, title: task.title, phase: "active", lanes, cloud }, "main", now);
    const thread = request.lanes[0]!.thread!;
    thread.cloud = {
      work: task.work, run, revision: 0, ended: false, agent: task.agentId || null, backend: null, mode: task.modeId,
      capMilli, costMilli: null, after: 0, trace: 0, questions: [], steering: null,
    };
    thread.items.push({ kind: "notice", id: run, text: "Moved from This Mac to Cloud.", tone: "info" });
    moved.add(task.id);
    save(request);
    const { host, view } = state;
    set({
      host: { ...host, live: { ...host.live, tasks: host.live.tasks.filter(t => !moved.has(t.id)) } },
      order: [run, ...state.order],
      view: view.kind === "hosted" && view.id === task.id || view.kind === "asks" ? { kind: "thread", id: run } : view,
    });
    watch(run, ports.sharing!);
  });
  listeners.add(moving.sync);
  const hostGuidance = createHostGuidance(ports, () => state, change => set({ hostGuidance: { ...state.hostGuidance, ...change } }), hosting.refresh);
  listeners.add(hostGuidance.sync);

  /** The work is about to change: what Review read of it is old, so it's read again before anything is published. */
  function readAnew(request: Request) {
    checks.delete(request.id);
    save(reopened(request));
  }

  /** The follow-up never began: the published request is as it was. */
  function unfollow(owner: string | undefined, before: Publication | undefined) {
    const now = owner ? state.requests[owner] : undefined;
    if (before && now?.publication?.followUp && now.publication.status === "published") save({ ...now, publication: before });
  }

  function updatePublication(id: string, change: Partial<Publication>) {
    const request = state.requests[id];
    if (request?.publication) save({ ...request, publication: { ...request.publication, ...change } });
  }

  function publishError(id: string, error: unknown) {
    const failure = failureOf(error);
    updatePublication(id, {
      status: failure.reason === "unsupportedHost" ? "unavailable" : "failed", error: failure.message, reason: failure.reason,
      conflicts: ["integrationConflict", "conflictMarkers", "newestBaseConflict"].includes(failure.reason) ? failure.files : undefined,
    });
  }

  /** A preflight's answer for the request, keeping the person's pick of where the pull request goes only while the new
   *  list still offers it (publishBase.ts). */
  function preflightAnswer(id: string, raw: unknown): Partial<Publication> {
    const checked = checkedPublication(raw), request = state.requests[id];
    // Now that the pull request's files are known, the description leaves out what isn't among them. Words the person
    // wrote stay theirs, and so does a published description.
    const told = request?.publication && !delivered(request.publication) && request.described?.body === undefined && checked.files && !checked.truncated
      ? { body: generateDraft(request, turnsOf(request), checked.files.map((file) => file.path)).body } : {};
    return { ...checked, ...told, base: keptBase(request?.publication?.base, checked.bases) };
  }

  const turnsOf = (request: Request) => Object.fromEntries(request.lanes.map((lane) => [lane.threadId, state.checkpoints[lane.threadId]?.turns]));

  /** A lane's change moved without a turn (a revert or its undo): an open review is checked again, so Publish, its file
   *  list and the team's review go by what the lane has now. */
  function changeMoved(thread: string) {
    const owner = owners.get(thread);
    const publication = owner ? state.requests[owner]?.publication : undefined;
    if (!publication || (publication.status === "unavailable" && !publication.reason)) return;
    // Of a published request, only what a follow-up's check already read.
    if (!delivered(publication) || (publication.followUp && publication.status !== "published")) void checkPublish(owner!);
  }

  // Ignore an old preflight if a follow-up turn invalidated its review while it was running.
  const checks = new Map<string, symbol>();
  async function checkPublish(id: string) {
    let request = state.requests[id];
    if (!request || !reviewable(request) || request.publication?.status === "publishing") return;
    // A revert from before the engine followed them is taken over before Publish reads the lane's change.
    const owing = writers(request).filter((lane) => checkpointing.owed(lane.threadId).length);
    let refused: unknown;
    if (owing.length) {
      await Promise.all(owing.map((lane) => checkpointing.carry(lane.threadId).catch((error) => { refused = error; })));
      request = state.requests[id];
      if (!request || !reviewable(request) || request.publication?.status === "publishing") return;
    }
    // A published request is checked again only for a follow-up round, with an engine that adds it to the same pull
    // request: the pull request, its title and its description stay.
    const published = delivered(request.publication) ? request.publication : undefined;
    if (published && !(published.followUp && followUpsHere(state.engine))) return;
    const check = Symbol();
    checks.set(id, check);
    // The person's own words stay, and so does text from before what they wrote was kept apart.
    const described = request.described ?? (request.publication ? textOf(request.publication) : {});
    const { title, body, draft } = published ?? { ...generateDraft(request, turnsOf(request)), ...described };
    if (!published) request = { ...request, described };
    // Where the engine withholds Publish (Windows), nothing is asked: the review says so (engineFeatures.ts).
    if (!published && withheldHere(state.engine, "publish")) {
      save({ ...request, publication: { title, body, draft, status: "unavailable" } });
      return;
    }
    save({ ...request, publication: published
      ? { ...published, status: "checking", error: undefined, reason: undefined, conflicts: undefined, files: undefined, truncated: undefined }
      : { title, body, draft, status: "checking", base: request.publication?.base } });
    try {
      if (refused) throw refused;
      const lanes = writers(request).map((lane) => lane.threadId);
      let answer: unknown;
      for (let tries = 0; ; tries++) {
        try {
          answer = await ports.publishing?.preflight(lanes);
          break;
        } catch (error) {
          // The turn's end reaches the app a moment before the engine has closed it: ask again rather than say so.
          if (failureOf(error).reason !== "upstreamUnfinished" || tries === 6 || checks.get(id) !== check) throw error;
          await new Promise<void>((resolve) => (ports.watchTimers?.schedule ?? setTimeout)(resolve, 500));
        }
      }
      if (checks.get(id) !== check) return;
      const checked = preflightAnswer(id, answer);
      if (checked.replaces) {
        // The pull request was merged or closed, so it takes nothing more: what was made since is published by itself, with
        // words of its own. Without anything new there is nothing to publish.
        const now = state.requests[id]!;
        if (published && !checked.files?.length) return updatePublication(id, { ...published, followUp: undefined, status: "published" });
        const { publication: _old, ...rest } = now, described = published ? {} : now.described ?? {};
        return save({ ...rest, described, publication: { ...generateDraft(now, turnsOf(now)), ...draftSince(now), ...described, ...checked, status: checked.status ?? "ready" } });
      }
      // A follow-up that changed nothing (a new picture, an answer) leaves the pull request as it was: published.
      if (published && checked.status === "ready" && !checked.files?.length && !checked.merge && !joinOpen(checked.joins)) {
        updatePublication(id, { ...published, followUp: undefined, status: "published" });
      } else updatePublication(id, checked);
    } catch (error) {
      if (checks.get(id) === check) {
        publishError(id, error);
        if (["integrationConflict", "conflictMarkers", "joinUnfinished"].includes(failureOf(error).reason)) void laneConflicts.look(id);
      }
    } finally {
      if (checks.get(id) === check) checks.delete(id);
    }
  }

  /** A lane's queued follow-ups (queue.ts): kept on the lane, so they're saved with the request. */
  const queueing = (() => {
    function laneOf(thread: string) {
      const owner = owners.get(thread);
      const request = owner ? state.requests[owner] : undefined;
      const lane = request?.lanes.find((item) => item.threadId === thread);
      return request && lane ? { request, lane } : null;
    }
    function put(thread: string, queued: LaneQueue | undefined) {
      const found = laneOf(thread);
      if (!found) return;
      const { request } = found;
      save({ ...request, lanes: request.lanes.map((lane) => {
        if (lane.threadId !== thread) return lane;
        const { queued: _old, ...rest } = lane;
        return queued ? { ...rest, queued } : rest;
      }) });
    }
    async function send(thread: string, message: QueuedMessage) {
      if (await store.steer(thread, message.text, undefined, message.from, true)) return;
      put(thread, sendFailed(laneOf(thread)?.lane.queued, message));
      // Nothing is on its way to it after all: what waited for its work goes on.
      const request = laneOf(thread)?.request;
      if (!request) return;
      void apps.settled(request.id);
      void launch(state.requests[request.id]!);
    }
    return {
      /** After a notification: a turn that ended sends the first queued message, or holds the queue. True when it sent. */
      turn(thread: string, before: Thread | undefined) {
        const found = laneOf(thread);
        if (!found?.lane.queued) return;
        const end = turnEnd(before, state.threads[thread]);
        if (!end) return;
        const result = turnEnded(found.lane.queued, end);
        put(thread, result.queue);
        if (result.send) void send(thread, result.send);
        return !!result.send;
      },
      /** The lane takes words again without a turn having ended (its agent summarised the conversation). */
      settled(thread: string) {
        const found = laneOf(thread);
        if (!found?.lane.queued || !canSteer(found.lane, takesFollowUp(found.request, found.lane, followUpsHere(state.engine))) || laneWorking(found.lane.thread!)) return;
        const result = turnEnded(found.lane.queued, "followUp");
        put(thread, result.queue);
        if (result.send) void send(thread, result.send);
      },
      /** ⌥⏎: queued at the end, or why not. `asked`: when the person said it, for a question that was looked up first: it
       *  goes before what they queued since. */
      add(thread: string, text: string, from?: QueuedMessage["from"], asked?: number): QueueRefusal | null {
        // These wait for the turn's end; a question that is looked up goes to the agent before that.
        if (!from) lookups.get(owners.get(thread) ?? "")?.end();
        const found = laneOf(thread);
        if (!found || !canQueue(found.lane)) return "full";
        const result = enqueue(found.lane.queued, { id: ports.newID(), text, at: ports.now(), ...(from ? { from } : {}) });
        if ("refused" in result) return result.refused;
        const items = [...result.queue.items], since = asked === undefined ? -1 : items.slice(0, -1).findIndex(({ at, from: other }) => !other && at >= asked);
        if (since >= 0) items.splice(since, 0, items.pop()!);
        put(thread, { ...result.queue, items });
        return null;
      },
      edit(thread: string, id: string, text: string) {
        const queued = laneOf(thread)?.lane.queued;
        if (queued) put(thread, editQueued(queued, id, text));
      },
      remove(thread: string, id: string) {
        const found = laneOf(thread), queued = found?.lane.queued;
        if (!queued) return;
        put(thread, removeQueued(queued, id));
        // A part of the person's message that Vix Code passed on: this agent doesn't get it any more.
        const part = routedBy(queued.items.find((item) => item.id === id)?.from), now = state.requests[found.request.id]!, aside = now.asides?.find((each) => each.id === part);
        if (aside?.to) save(withAside(now, { ...aside, to: aside.to.map((each) => (each.thread === thread ? { ...each, state: "missed" } : each)) }));
      },
      /** Drag or ⌥↑/⌥↓: the message moves to position `to`. */
      move(thread: string, id: string, to: number) {
        const queued = laneOf(thread)?.lane.queued;
        if (queued) put(thread, moveQueued(queued, id, to));
      },
      /** Send all now: one message, at once; null when it went (or is on its way), else why not. A refused send puts
       *  the queue back as it was, held, so nothing is lost or merged by accident. */
      async sendAll(thread: string): Promise<string | null> {
        const queued = laneOf(thread)?.lane.queued;
        if (!queued) return null;
        const result = sendAll(queued);
        if ("refused" in result) return result.refused === "tooLong" ? SEND_ALL_TOO_LONG : null;
        put(thread, undefined);
        if (await store.steer(thread, result.send.text, undefined, result.send.from, true)) return null;
        put(thread, { items: queued.items, held: "notSent" });
        return null;
      },
      /** The person's Send now: that message goes through the composer's own path at once. */
      sendNow(thread: string, id: string) {
        const queued = laneOf(thread)?.lane.queued;
        if (!queued) return;
        const result = sendNow(queued, id);
        put(thread, result.queue);
        if (result.send) void send(thread, result.send);
      },
    };
  })();

  /** Says that a plan was approved once the engine took it and the agent went on, whichever it told first. */
  function planLeft(id: string) {
    const thread = state.threads[id];
    // A draft that goes back to work is making its plan anew: nobody approved that.
    if (!approved.has(id) || thread?.task?.attention === "planApproval" || thread?.task?.isDraft) return;
    approved.delete(id);
    if (thread?.task && isRunning(thread)) updateThread(id, (t) => notice(t, "info", "Plan approved. The agent is making the changes.", ports.now()));
  }

  /** Asks the engine to take a lane up again. A Stop pressed before it answered counts for what it then started. */
  async function takeUp(thread: string, words?: string) {
    resuming.set(thread, "wanted");
    try {
      await ports.resume!(thread, words);
      if (resuming.get(thread) === "stopped") void endRun(thread);
    } finally {
      resuming.delete(thread);
    }
  }

  /** Why the engine didn't take a turn, in its conversation. One the person stopped before it began isn't a failure. */
  function refusedTurn(thread: Thread, error: unknown): Thread {
    const { reason, message } = failureOf(error);
    return notice(thread, reason === "turnStopped" ? "info" : "failed", message, ports.now());
  }

  /** Words to an agent, once. The engine answers when the agent has them, which can take longer than anybody waits here: it
   *  is asked again under the same id, and says that they are there. */
  async function deliver(thread: string, text: string, attachments?: AttachmentRef[]): Promise<unknown> {
    if (!laneFeature(state.engine, "collab1")) return ports.steer(thread, text, attachments);
    const message = ports.newID();
    try {
      return await ports.steer(thread, text, attachments, message);
    } catch (error) {
      if (failureOf(error).reason !== "engineTimeout") throw error;
      return ports.steer(thread, text, attachments, message);
    }
  }

  /** Asks the engine to stop a lane, which says where it stands then. */
  async function endRun(thread: string) {
    updateThread(thread, ({ again: _again, ...t }) => ({ ...t, stopping: true }));
    try {
      const task = answeredTask(await ports.stop(thread));
      if (!task) return;
      store.notification("thread.task", { ...task, thread });
      updateThread(thread, stopSettled);
    } catch (error) {
      updateThread(thread, (t) => notice({ ...t, stopping: false }, "failed", failureOf(error).message, ports.now()));
    }
  }

  /** A run that broke off is tried again by itself. That it was is on disk before the engine is asked, so a restart in between
   *  doesn't try it a second time. */
  async function tryOnceMore(thread: string) {
    try {
      await persistNow();
      // Stopped meanwhile.
      if (state.threads[thread]?.again) await takeUp(thread);
    } catch (error) {
      updateThread(thread, ({ again: _again, ...t }) => refusedTurn(t, error));
      void apps.settled(owners.get(thread) ?? "");
    }
  }

  /** An agent is put to work: by the person's own words once everything before them is done, that begins an exchange. `anew`:
   *  what Review read is old from here on, but only after the exchange before was kept as it ended, published. */
  function worksOn(thread: string, words?: string, attachments?: Attachment[], anew = false) {
    const request = state.requests[owners.get(thread) ?? ""];
    if (!request) return;
    const next = putToWork(request, thread, words?.trim() ? { words, attachments, now: ports.now() } : undefined);
    if (anew) readAnew(next); else if (next !== request) save(next);
  }

  /** An agent the person went on without works again because they asked it to: what it makes counts like the others'. */
  function countAgain(thread: string) {
    const request = state.requests[owners.get(thread) ?? ""];
    if (request?.lanes.some((lane) => lane.threadId === thread && lane.leftOut)) {
      save({ ...request, lanes: request.lanes.map(({ leftOut, ...lane }) => (lane.threadId === thread || !leftOut ? lane : { ...lane, leftOut })) });
    }
  }

  /** The person has seen a request's news: on opening it and on leaving it. Only written when something was unread. */
  function markSeen(id: string) {
    const request = state.requests[id];
    if (request && request.lanes.some((lane) => laneUnread(request, lane))) save({ ...request, seenAt: ports.now() });
  }

  function display(view: View, history?: ViewHistory<View>) {
    const before = state.view;
    if (before.kind === "thread" && (view.kind !== "thread" || view.id !== before.id)) markSeen(before.id);
    if (view.kind === "thread") markSeen(view.id);
    set({ view, banner: null, ...(history ? { history } : {}) });
    readTurns();
  }

  /** The open conversation's agents say what their turns changed. One that ended before the app was opened is asked. */
  function readTurns() {
    const request = state.view.kind === "thread" ? state.requests[state.view.id] : undefined;
    for (const { thread, gone } of request?.lanes ?? []) {
      const kept = thread && state.checkpoints[thread.id];
      if (thread && !thread.cloud && !gone && !kept?.turns && !kept?.unsupported) void checkpointing.load(thread.id);
    }
  }

  const ships = createShips(ports, () => state, (next) => set({ ships: next }), {
    steer: (thread, text) => store.steer(thread, text, undefined, "app"),
    resume: thread => store.resume(thread),
    checkPublish, publish: (id, round) => store.publish(id, round),
    updateBranch: (id, base) => store.updateBranch(id, base),
    save: persistNow,
    nextRun(thread, run, words) {
      updateThread(thread, (t) => nextRunThread(t, run, words, ports.now()));
      const owner = owners.get(thread);
      watch(thread, ports.sharing!, owner && state.requests[owner]?.cloud?.plan ? owner : undefined);
    },
    publishCloud: (thread) => store.publishCloud(thread),
  });
  const startWaiting = (id: string) => { const request = state.requests[id]; if (request) void launch(request); };
  const tellFromApp = (thread: string, words: string) => store.steer(thread, words, undefined, "app");
  const reviews = createReviews(ports, () => state, { save, start: startWaiting, tell: tellFromApp, again: (id) => void apps.settled(id),
    async mention(thread, words) {
      try {
        await deliver(thread, words);
        updateThread(thread, (t) => said(t, agentText(words, "app"), ports.now(), undefined, "app"));
      } catch { /* What it does is checked with everyone's work once that is put together. */ }
    } });
  const apps = createFinishedApps(ports, () => state, {
    save,
    start: startWaiting,
    reviewed: (id) => reviews.settled(id),
    now: () => ports.now(),
    // As a message to an agent does: what Review checked is of the older work.
    note: (step) => void ports.diagnostics?.finish(step).catch(() => undefined),
    reopened,
    tell: tellFromApp,
    stopAgent: (thread) => void store.stop(thread),
    adopt: (app) => environment.adopt(app),
    // Not the server row's Stop: while the app is made there is no server yet.
    stop: async (app) => { await ports.environments?.stop(app); },
    archive: (app) => environment.archive(app),
    openPage: async (app, port, fresh, front) => {
      if (state.browser.support?.available !== true) return environment.open(app);
      const owner = Object.values(state.requests).find((request) => request.finish?.app === app || request.candidate?.app === app);
      await browsers.openApp(app, port, fresh, front, owner?.id);
    },
    closePage: (thread, tab) => browsers.close(thread, tab),
    look: async (app, port) => (state.browser.support?.available === true && ports.browser ? parsePage(await ports.browser.checkPage(app, port)) : null),
  }, failureOf);
  const tries = createTries(ports, () => state, (next) => set({ tries: next }), failureOf);
  const issueReplies = createIssueReplies(ports, () => state, (next) => set({ issueReplies: next }), failureOf);
  const linearReplies = createLinearReplies(ports, () => state, (next) => set({ linearReplies: next }), failureOf);
  const bases = createBases(ports, () => state, (next) => set({ bases: next }), failureOf, {
    async moved(id) {
      checks.delete(id);
      await checkPublish(id);
    },
    steer: (thread, text) => store.steer(thread, text, undefined, "app"),
    note: (thread, words) => updateThread(thread, (t) => notice(t, "info", words, ports.now())),
  });
  const laneMessages = createLaneMessages(ports, () => state, { save, update: updateThread, failureOf, say: (words) => set({ banner: words }) });
  const summaries = createSummaries(ports, () => state, { update: updateThread, settled: (thread) => queueing.settled(thread), failureOf });
  const across = createAcross(ports, () => state, (next) => set({ acrossLinking: next }), save, failureOf);
  const laneConflicts = createLaneConflicts(ports, () => state, (next) => set({ laneConflicts: next }), failureOf, {
    async moved(id) {
      checks.delete(id);
      await checkPublish(id);
    },
    steer: (thread, text) => store.steer(thread, text, undefined, "app"),
  });
  /** A request is put away or removed: its app's tab goes, and its agents' own. Publishing leaves them open. */
  const closeApps = (id: string) => browsers.closeApps([id, ...(state.requests[id]?.lanes ?? []).map((lane) => lane.threadId)]);
  const workspaces = createWorkspaces(ports, () => state, (change) => set({ workspaces: { ...state.workspaces, ...change } }), failureOf, {
    save,
    stopServer: (thread) => environment.stop(thread),
    closeApp: (id) => { closeApps(id); return apps.archive(id); },
    leave: (id) => { if (state.view.kind === "thread" && state.view.id === id) display({ kind: "new" }); },
    bringBack: (id, threads) => bringBack(id, threads),
    keepUsage,
    say: (words) => set({ banner: words }),
  });
  listeners.add(() => workspaces.watchShips());
  const disk = createDisk(ports, () => state, (change) => set({ disk: { ...state.disk, ...change } }), failureOf, { save, keepUsage, wentAway: workspaces.wentAway });
  const goals = createGoals(ports, () => state, (change) => set({ goals: { ...state.goals, ...change } }), failureOf, {
    open: (id) => display({ kind: "goal", id }),
    leave: (id) => { if (state.view.kind === "goal" && state.view.id === id) display({ kind: "new" }); },
    begin: (requestPrefill) => { set({ requestPrefill }); display({ kind: "new" }); },
  });
  const links = createLinks(ports, () => state, (change) => set({ links: { ...state.links, ...change } }), {
    show: (view) => display(view),
    work: (item) => store.openWork(item),
    loadWork: () => store.loadWork(),
    loadInvitations: () => teamPeople.loadInvitations(true),
    pickProject: (id) => store.pickProject(id),
    begin: (requestPrefill) => { set({ requestPrefill }); display({ kind: "new" }); },
    say: (words) => set({ banner: words }),
  });
  const shares = createShares(ports, () => state, (change) => set({ shares: { ...state.shares, ...change } }), failureOf);
  const teamPages = createTeamPages(ports, () => state, (change) => set({ teamPages: { ...state.teamPages, ...change } }), failureOf, (request, thread, words) => {
    const before = state.drafts[request]?.[thread]?.trimEnd();
    store.editDraft(request, thread, before ? `${before}\n\n${words}` : words);
    display({ kind: "thread", id: request });
  });
  const lessons = createLessons(ports, () => state, (change) => set({ lessons: { ...state.lessons, ...change } }), {
    memory: teamMemory, tookBack: (thread) => checkpointing.tookBack(thread),
  });
  const newProject = createNewProject(ports, () => state.newProject, (sheet) => set({ newProject: sheet }), failureOf, {
    added(project) {
      listed(project);
      void store.loadTeams();
    },
    land(project) {
      store.pickProject(project.id);
      store.show({ kind: "new" });
    },
    published: (request) => void checkPublish(request),
  });
  const night = createNight(ports, () => state, (change) => set({ night: { ...state.night, ...change } }), failureOf, {
    confirm: (project, mode, agent) => modeAllowed(project, mode, agent),
    start(project, words, mode, agent, goal) {
      const request = create(project, words, mode, true, { agent, model: null }, undefined, undefined, undefined, goal, "", true);
      void runSingle(request);
      return request.id;
    },
    dropTodo: (id) => setTodos(removeTodo(state.todos, id)),
    resume: (thread) => void store.resume(thread),
    stop: (thread) => void store.stop(thread),
  });
  listeners.add(() => night.sync());
  const profile = createProfile(ports, () => state, (change) => set({ profile: { ...state.profile, ...change } }), failureOf);
  const scheduled = createScheduled(ports, () => state, (change) => set({ scheduled: { ...state.scheduled, ...change } }), failureOf, {
    start(project, title, words, mode, agent) {
      // A task without a name of its own is titled by its words, which go in once.
      const name = title === titleOf("", words) ? undefined : title;
      const request = create(project, words, mode, true, { agent, model: null }, undefined, undefined, undefined, undefined, name, true);
      void runSingle(request);
      return request.id;
    },
  });
  const running = createRunning(ports, () => state, (change) => set({ running: { ...state.running, ...change } }), failureOf);
  const computers = createComputers(ports, () => state, (change) => set({ computers: { ...state.computers, ...change } }), {
    refreshWork: () => void store.loadWork(),
    open: (item) => store.openWork(item),
    say: (words) => set({ banner: words }),
    saved: (goal, request) => goals.started(goal, request),
  });
  listeners.add(computers.sync);
  const computerNotes = createComputerNotes(ports, () => state, (computerNotes) => set({ computerNotes }));

  /** Prompt history: every change is written at once; a full or missing storage only means nothing to bring back later. */
  function setPrompts(next: PromptHistory) {
    if (next === state.prompts) return;
    set({ prompts: next });
    try { ports.preferences?.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* Kept for this session. */ }
  }
  const prompts = {
    remember: (project: string, text: string) => setPrompts(rememberPrompt(state.prompts, project, text, ports.now())),
    /** One prompt, or (no words) all of the project's. */
    forget: (project: string, text?: string) => setPrompts(forgetPrompt(state.prompts, project, text)),
  };

  function setTodos(next: readonly Todo[]) {
    if (next === state.todos) return;
    set({ todos: next });
    try {
      ports.preferences?.setItem(TODO_KEY, JSON.stringify(next));
    } catch {
      set({ banner: "Vix Code couldn’t save To do on this computer. It stays until you quit." });
    }
  }
  function setDiffNotes(next: DiffNotes) {
    if (next === state.diffComments) return;
    set({ diffComments: next });
    try {
      ports.preferences?.setItem(DIFF_NOTES_KEY, JSON.stringify(next));
    } catch {
      set({ banner: "Vix Code couldn’t save your comments on this computer. They stay until you quit." });
    }
  }
  const todo = {
    /** Answers why it wasn't kept, or null. */
    add(project: string, text: string): string | null {
      const next = addTodo(state.todos, { id: ports.newID(), project, text, at: ports.now() });
      if (!next) return TODO_FULL;
      setTodos(next);
      return null;
    },
    edit: (id: string, text: string) => setTodos(editTodo(state.todos, id, text)),
    remove: (id: string) => setTodos(removeTodo(state.todos, id)),
    /** Start: New request with the draft's words and project. The draft goes once the request starts. */
    open(id: string) {
      const found = state.todos.find((each) => each.id === id);
      if (!found) return;
      set({ requestPrefill: { text: found.text, project: found.project, bot: "", suggestion: `todo:${id}`, todo: id } });
      display({ kind: "new" });
    },
  };

  const store = {
    prompts,
    todo,
    environment,
    workspaces,
    disk,
    running,
    goals,
    night,
    scheduled,
    profile,
    newProject,
    links,
    shares,
    lessons,
    ships,
    checkpoints: checkpointing,
    lanes: laneControls,
    aiReviews,
    walkthroughs,
    preview,
    browser: browsers,
    hosting,
    computers,
    computerNotes,
    moving,
    hostGuidance,
    bots,
    teamMemory,
    teamPages,
    teamSetup,
    cloudEnvironment,
    routineTriggers,
    teamPeople,
    slack,
    localBots,
    get: () => state,
    /** "Start a request…" on a bot's suggestion: New request, filled; nothing is sent until the person starts it. */
    startFromSuggestion(bot: string, message: string, index: number, suggestion: Suggestion) {
      const entry = state.localBots.list.find((b) => b.id === bot);
      if (!entry) return;
      set({ requestPrefill: { ...prefillFrom(entry, suggestion, state.projects), bot, suggestion: suggestionKey(message, index) }, view: { kind: "new" } });
    },
    /** Start on a request card in a bot's thread. */
    startBotWork: (bot: string, answer: string, choice?: LaneAgentChoice) => startBotWork(bot, answer, true, choice),
    /** The project a bot without one works on. */
    async chooseBotProject(bot: string, project: string) {
      const entry = state.localBots.list.find((b) => b.id === bot);
      if (entry) await localBots.save({ ...formOf(entry), project });
    },
    /** New request for a project, starting from one of its branches (a worktree's). Nothing starts. */
    startFromBranch(project: string, reference: string) {
      set({ requestPrefill: { text: "", project, bot: "", suggestion: `branch:${ports.newID()}`, point: { kind: "branch", reference } } });
      display({ kind: "new" });
    },
    /** New request that builds on an open pull request (PullOrder.tsx): it starts from that one's commit, and the engine
     *  offers its branch first for the new pull request. Nothing starts. */
    startFromPull(project: string, pull: { number: number; oid: string }, into: string) {
      set({ requestPrefill: { text: "", project, bot: "", suggestion: `pull:${ports.newID()}`, point: { kind: "pull", ...pull }, into } });
      display({ kind: "new" });
    },
    /** New request that continues a cloud result here from the change Rust took of it (cloud_change.rs). Nothing starts. */
    continueFromChange(project: string, change: string, brings: ChangeCounts, words: string | null) {
      set({ requestPrefill: { text: changeDraft(words), project, bot: "", suggestion: `continue:${ports.newID()}`, point: { kind: "change", change }, brings } });
      display({ kind: "new" });
    },
    /** New request that continues a team's published one here (ContinueHere.tsx), from its pull request's commit. The
     *  agent, the model and the mode stay the person's and the project's own. Nothing starts. */
    continueFromPull(project: string, pull: { number: number; oid: string }, words: string | null) {
      set({ requestPrefill: { text: continueDraft(pull.number, words), project, bot: "", suggestion: `continue:${ports.newID()}`, point: { kind: "pull", ...pull } } });
      display({ kind: "new" });
    },
    /** "Ask an agent to fix it" after a commit failed: New request, with the files and what the check said. */
    fixCommit(project: string, changes: readonly string[], lines: readonly string[]) {
      set({ requestPrefill: { text: commitFixDraft(lines), project, bot: "", suggestion: `commit:${ports.newID()}`, changes } });
      display({ kind: "new" });
    },
    clearPrefill() {
      if (state.requestPrefill) set({ requestPrefill: null });
    },
    /** The person closed an overlap's line: said once for each of its files. */
    closeOverlap(keys: readonly string[]) {
      set({ overlaps: { ...state.overlaps, seen: { ...state.overlaps.seen, ...Object.fromEntries(keys.map((key) => [key, true as const])) } } });
    },
    /** A click on a project in the sidebar (which then opens New request), or the composer's Project menu: New request's
     *  project, now while it's open and otherwise the next time it opens. The page on screen stays. */
    pickProject(id: string) {
      if (!state.projects.some((project) => project.id === id)) return;
      set({ composerProject: { id, seq: (state.composerProject?.seq ?? 0) + 1 } });
    },
    /** The project terminals changed: one opened, was named or closed. */
    setTerminalPages(pages: readonly TerminalPage[]) {
      if (pages !== state.terminalPages) setTabs({ terminalPages: pages });
    },
    /** The page the strip's other tabs stand beside (model/terminalTabs.ts). */
    besideTabs: (): View => besideView<View>(state.view, state.history, state, { kind: "new" }),
    /** New request shows this project; its words are kept when a terminal tab takes its place. */
    composing(project: string | null) {
      if (project !== state.composing) set({ composing: project });
    },
    keepNewRequest(text: string) {
      if (!text) links.came(false);
      if (text !== state.newRequestDraft) set({ newRequestDraft: text });
    },
    /** One sentence over the work area, until the person goes elsewhere. */
    tell(message: string) {
      set({ banner: message });
    },
    setChecklistShown(shown: boolean) {
      if (shown) {
        set({ checklistPreference: showChecklist(ports.preferences, state.checklist) });
      } else {
        hideChecklist(ports.preferences);
        set({ checklistPreference: "hidden" });
      }
    },
    /** The person's words for what a button asks an agent, or "" for Vix Code's own. */
    setAsk(ask: ButtonAsk, words: string) {
      const asks = withAsk(state.asks, ask, words);
      try { ports.preferences?.setItem(ASKS_KEY, JSON.stringify(asks)); } catch { /* Kept for this session. */ }
      set({ asks });
    },
    setNotifications(on: boolean) {
      ports.preferences?.setItem("notifications", on ? "on" : "off");
      set({ notifications: { ...state.notifications, on } });
    },
    notificationsAvailable(available: boolean) {
      set({ notifications: { ...state.notifications, available } });
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async load() {
      const heard = engineEvents;
      const [account, engine, projects] = await Promise.all([
        ports.accountState(),
        ports.engineStatus(),
        ports.listProjects(),
      ]);
      // The account can take a while (its stored session may wait on the Keychain). A status the engine sent meanwhile
      // is newer than the snapshot asked for at the start, and stays.
      set({ account, projects, checklistPreference: checklistPreference(ports.preferences),
        localOnly: !account.signedIn && state.localOnly, setup: firstOpen(ports.preferences, account.signedIn, projects.length), ...(heard === engineEvents ? { engine } : {}) });
      void store.loadProjectGroups();
      void store.loadRunWithoutAsking();
      void store.loadRemovedProjects();
      void goals.load();
      void night.load();
      void scheduled.load();
      lessons.load();
      startWorkWatch();
      if (account.signedIn) { void store.loadTeams(); void teamPeople.loadInvitations(); void profile.load(); await hosting.refresh(); }
      await store.restore();
      set({ loaded: true });
      localBots.restoreStarted();
      void localBots.load();
      void tries.load();
    },

    /**
     * The saved requests again, reconciled with the engine's lanes: live lanes take the engine's state, lanes it no
     * longer has are marked gone, cloud lanes are watched again. After the first time (the engine restarted while the
     * app ran) only the lanes in the window are reconciled.
     */
    async restore() {
      if (!ports.restoreRequests) { restored = true; return; }
      let answer: Record<string, unknown>;
      try {
        const raw = await ports.restoreRequests();
        answer = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
      } catch (error) {
        // Never enable saving over a snapshot that couldn't be read on first load.
        if (!restored) throw error;
        return;
      }
      const statuses = parseStatuses(answer.lanes);
      laneControls.listed(statuses);
      if (restored) {
        for (const request of Object.values(state.requests)) {
          const next = reconcileRequest(request, statuses);
          if (next !== request) save(next);
        }
        void restoreEnvironments(statuses);
        // The app can be open before its engine is.
        readTurns();
        return;
      }
      const now = ports.now();
      // The app last closed because the person quit it (said once, on this launch's first read).
      const quit = answer.quit === true;
      const saved = answer.saved && typeof answer.saved === "object" ? (answer.saved as Record<string, unknown>) : {};
      const requests = (Array.isArray(saved.requests) ? saved.requests : []).flatMap((raw) => {
        const request = parseSaved(raw, now);
        // Nobody is at what a review found any more: how it stands says so.
        return request && !state.requests[request.id] ? [atRest(reconcileRequest(request, statuses, quit), now)] : [];
      });
      const orphans = (Array.isArray(answer.orphans) ? answer.orphans : []).flatMap((raw) => {
        const listed = parseListed(raw);
        return listed && !state.requests[listed.thread] && !requests.some((r) => r.id === listed.thread) ? [orphanRequest(listed, now, quit)] : [];
      });
      // A folder the person took out of Vix Code took its conversations with it (Rust remembers which).
      const removed = new Set(Array.isArray(answer.removed) ? answer.removed : []);
      const away = (request: Request) => !request.cloud && removed.has(request.projectId) && !state.projects.some(({ id }) => id === request.projectId);
      const all = [...orphans, ...requests];
      const restoredRequests = all.filter((request) => !away(request));
      for (const request of restoredRequests) save(request);
      const selected = typeof saved.selected === "string" && restoredRequests.some((r) => r.id === saved.selected) ? saved.selected : null;
      set({
        ships: { ...pausedShips(all), ...state.ships },
        removedRequests: all.filter(away),
        order: [...state.order, ...restoredRequests.map((r) => r.id)],
        // Opening where the window was is not a step the person took: nothing to go back to.
        ...(selected && state.view.kind === "new" ? { view: { kind: "thread" as const, id: selected }, history: state.history } : {}),
        ...(answer.setAside === true ? { banner: "Vix Code couldn’t read its saved requests, so it set that file aside and started fresh." } : {}),
      });
      restored = true;
      persisted = { ships: state.ships, requests: state.requests, removedRequests: state.removedRequests, order: state.order, view: state.view };
      void restoreEnvironments(statuses);
      // Cloud lanes go back to being watched; local lanes' checkpoints are read again.
      const call = state.account?.signedIn && !state.localOnly ? ports.sharing : undefined;
      for (const request of restoredRequests) {
        for (const lane of request.lanes) {
          if (lane.thread?.cloud && call && !lane.thread.cloud.ended) watch(lane.threadId, call, request.cloud?.plan ? request.id : undefined);
          else if (lane.thread && !lane.thread.cloud && !lane.gone && statuses[lane.threadId]?.status === "live") void checkpointing.load(lane.threadId);
        }
        if (call && request.cloud?.plan && request.cloud.work && request.phase === "active") ensurePlanWatch(request.id, request.cloud.work, call);
      }
    },

    /** Cancel a lane whose copy is still being made: it goes once the engine has made it (workspaces.rs). False when there
     *  is nothing to cancel any more. */
    async cancelCreation(thread: string): Promise<boolean> {
      const creating = state.threads[thread]?.creating;
      if (!creating || !ports.workspaces) return false;
      if (creating.cancelling) return true;
      updateThread(thread, (t) => t.creating ? { ...t, creating: { ...t.creating, cancelling: true } } : t);
      let cancelled = false;
      try {
        const answer = await ports.workspaces.cancelStart(thread);
        cancelled = answer.cancelled;
        // The engine stops the copy or setup now (`startProgressV1`): say so while the start answers.
        if (answer.stopping) updateThread(thread, (t) => t.creating ? { ...t, creating: { ...t.creating, stopping: true } } : t);
      } catch { /* The start answers for itself. */ }
      if (!cancelled) updateThread(thread, (t) => t.creating ? { ...t, creating: { ...t.creating, cancelling: false } } : t);
      return cancelled;
    },

    /** Start a lane again whose copy, files or setup failed before its agent began. */
    async retryLane(thread: string) {
      const owner = owners.get(thread);
      const request = owner ? state.requests[owner] : undefined;
      const lane = request?.lanes.find((each) => each.threadId === thread);
      if (!request || !lane || !startFailed(lane)) return;
      save({ ...request, lanes: request.lanes.map((each) => each === lane ? { ...each, started: false, thread: null, leftOut: undefined } : each), updatedAt: ports.now() });
      await environment.prepare(request.id);
    },

    /** The person's Try again on an agent that failed (`canTryAgain`). Who waits for it starts once it is done. */
    async tryAgain(id: string, laneID: string) {
      const lane = state.requests[id]?.lanes.find((each) => each.id === laneID);
      if (!lane || trying.has(lane.threadId) || !canTryAgain(lane, laneFeature(state.engine, "retryFailed"))) return;
      trying.add(lane.threadId);
      if (startFailed(lane)) await store.retryLane(lane.threadId);
      else await store.resume(lane.threadId);
      trying.delete(lane.threadId);
    },

    /** The person decides about something a review found: it stays as it is, or it is to be put right. */
    async decideFinding(id: string, finding: string, how: "leave" | "fix") {
      await apps.decided(id, (request) => decided(request, finding, how, ports.now()));
      const now = state.requests[id];
      if (now) await launch(now);
    },

    /** The person goes on without an agent that failed or was stopped (`leftOut`): who waited for it starts, and the others'
     *  work is put together. */
    goOnWithout(id: string, laneID: string) {
      const request = state.requests[id];
      const lane = request?.lanes.find((each) => each.id === laneID);
      if (!request || !lane || trying.has(lane.threadId) || !canGoOnWithout(request, lane)) return;
      save({ ...request, lanes: request.lanes.map((each) => (each === lane ? { ...each, leftOut: true } : each)), updatedAt: ports.now() });
      void apps.settled(id);
      void launch(state.requests[id]!);
    },

    /** Pin a request to the top of its project, or unpin it. */
    pin(id: string) {
      const request = state.requests[id];
      if (request && !request.archived) save({ ...request, pinned: request.pinned ? undefined : true });
    },

    askRename(id: string | null) {
      set({ renaming: id && state.requests[id] ? id : null });
    },

    /** The person's own name for a request, or none for Vix Code's. It isn't news: the request keeps its place. */
    rename(id: string, name: string) {
      const request = state.requests[id];
      if (request) save(renamedRequest(request, name));
      set({ renaming: null });
    },

    askNotes(id: string | null) {
      set({ noting: id && state.requests[id] ? id : null });
    },

    keepNotes(id: string, text: string) {
      const request = state.requests[id];
      const notes = text.trim() ? text.slice(0, NOTES_LIMIT) : undefined;
      if (request && request.notes !== notes) save({ ...request, notes });
    },

    askMessageAll(id: string | null) {
      if (!state.messaging?.busy) set({ messaging: id && state.requests[id] ? { id, busy: false, failed: null } : null });
    },

    /** The person's words to several of a request's agents, each as its own message. One that isn't reached doesn't
     *  hold the others, and stays named for another try. */
    async messageAll(id: string, text: string, threads: string[]) {
      const words = text.trim();
      if (!words || state.messaging?.id !== id || state.messaging.busy) return;
      set({ messaging: { id, busy: true, failed: null } });
      await store.writesMore(id);
      const failed = await store.tellAll(id, words, threads);
      set({ messaging: failed.length ? { id, busy: false, failed } : null });
    },

    /** What `messageAll` sends: to the agents in `threads` now, and for the others to read when they start, once each. The
     *  threads that weren't reached. */
    async tellAll(id: string, text: string, threads: string[], attached?: Attachment[]): Promise<string[]> {
      const words = text.trim();
      const request = state.requests[id];
      if (!words || !request) return [];
      const failed = tellLater(id, contenders(request).filter((lane) => hearsLater(lane) && !threads.includes(lane.threadId)), words, attached);
      // To several at once it's still one message.
      const now = state.requests[id]!;
      const opened = threads.length > 1 && rests(now);
      if (opened) save(nextExchange(now, { words, attachments: attached, now: ports.now(), goesOn: threads }));
      // One after the other: each may take the request's publication back first.
      let reached = 0;
      for (const thread of threads) if (await store.steer(thread, words, attached)) reached += 1; else failed.push(thread);
      // Nobody took it: it isn't a message of the conversation, and the words stay with the person.
      const left = state.requests[id];
      if (opened && !reached && left && exchangeNow(left) === exchangeNow(now) + 1) save(withoutExchange(left, now));
      return failed;
    },

    /** What the person writes in the conversation itself, to nobody in particular. Once everything before it is done it's a
     *  message of its own (model/exchange.ts): it is planned like the first one, from the work as it is now. While that plan
     *  is made it adds to it. False when it has to go to an agent. */
    async reply(id: string, text: string, attachments?: Attachment[], asked = false): Promise<boolean> {
      if (!asked && lookups.has(id)) await lookedUp(id);
      const request = state.requests[id], words = text.trim();
      if (!request || !words || !takesReply(request)) return false;
      const files = [...(request.attachments ?? []), ...(attachments ?? [])];
      if (request.phase !== "active" && beingPlanned(request) && files.length > ATTACHMENT_LIMITS.count) { set({ banner: ATTACHMENT_WORDS.tooMany }); return false; }
      if (request.phase === "unclear" && exchangeNow(request)) { void store.clarify(id, words, attachments); return true; }
      if (request.phase === "planning") {
        stopPlanning(request);
        const next: Request = { ...saidMore(request, words, ports.now()), ...(files.length ? { attachments: files } : {}), herePlan: undefined, updatedAt: ports.now() };
        save(next);
        void askPlanner(next);
        return true;
      }
      // What is being checked is of the work before this message.
      const cut = making(request.finish);
      if (cut && !asked && answersAsides(request, words, attachments)) {
        // A question about work that is being checked: that goes on, unless there is more to it.
        void askAside(id, words, lanesNow(request).filter(({ thread, cloud, leftOut, rechecks }) => thread && !cloud && !leftOut && !rechecks).map(({ threadId }) => threadId));
        return true;
      }
      if (cut) void apps.stop(id);
      const before = state.requests[id]!, [only, ...others] = before.lanes;
      const plans = laneFeature(state.engine, "planFollowUps") && laneFeature(state.engine, "planHere") && requestAgentChoice(before).agent === DEFAULT_AGENT;
      // One agent's own conversation goes on with it when nobody here can tell whether the message takes more.
      if (!plans && only && !others.length) return store.steer(only.threadId, words, attachments);
      const next = nextExchange(before, { words, attachments, now: ports.now(), cut });
      if (cut) undone.delete(id); else undone.set(id, before);
      save(next);
      void askPlanner(next);
      return true;
    },

    /** What the person writes to nobody in particular while several agents work: those it concerns get their part of it, and
     *  whoever is done with theirs is left alone (model/routes.ts). When nobody here can tell who that is, it goes to those at
     *  work. The ones it didn't reach. */
    async write(id: string, text: string, attached: Attachment[] = []): Promise<string[]> {
      let words = text.trim(), files = attached;
      const before = lookups.get(id), both = before?.routed && { words: `${before.routed.words}\n\n${words}`, files: [...before.routed.attached, ...files] };
      // More words while it is seen who the ones before are for: they are one message.
      if (both && both.words.length <= MESSAGE && both.files.length <= ATTACHMENT_LIMITS.count) {
        before.end(true);
        await before.over;
        ({ words, files } = both);
      } else if (before) await lookedUp(id);
      const request = state.requests[id];
      if (!request || !words) return [];
      const who = whoWorks(request, followUpsHere(state.engine), laneFeature(state.engine, "plans2")), threads = hearers(who, words);
      if (who.length > 1 && words.length <= MESSAGE && asksHere(request) && laneFeature(state.engine, "messageRoutes")) {
        void askAside(id, words, threads, who, files);
        return [];
      }
      return threads.length ? store.askOrTell(id, words, threads, files) : store.tellAll(id, words, threads, files);
    },

    /** What the person writes to everyone at work. A question that what is known of the work answers is answered at once, and
     *  nobody is interrupted; everything else goes to the agents (`tellAll`). The ones it didn't reach. */
    async askOrTell(id: string, text: string, threads: string[], attached?: Attachment[]): Promise<string[]> {
      if (lookups.has(id)) await lookedUp(id);
      const request = state.requests[id], words = text.trim();
      if (!request || !threads.length || !answersAsides(request, words, attached)) return store.tellAll(id, text, threads, attached);
      void askAside(id, words, threads);
      return [];
    },

    /** Pin a lane to the top of its request's lanes, or unpin it. */
    pinLane(thread: string) {
      const owner = owners.get(thread);
      const request = owner ? state.requests[owner] : undefined;
      if (!request) return;
      save({ ...request, lanes: request.lanes.map((lane) => lane.threadId === thread ? { ...lane, pinned: lane.pinned ? undefined : true } : lane) });
    },

    /** Move a request one place up or down among its project's requests (the sidebar's order, kept on this Mac). */
    moveRequest(id: string, delta: -1 | 1) {
      const order = moveRequest(state.order, state.requests, id, delta);
      if (order !== state.order) set({ order: [...order] });
    },

    /** A dragged request dropped on another row: placed before it. */
    dropRequest(id: string, before: string) {
      const order = moveBefore(state.order, state.requests, id, before);
      if (order !== state.order) set({ order: [...order] });
    },

    /** Remove request: its confirmation first (what's deleted and what isn't). */
    askRemove(id: string) {
      if (state.requests[id]) set({ removing: { id, busy: false, error: null } });
    },

    cancelRemove() {
      if (!state.removing?.busy) set({ removing: null });
    },

    /** Removes the lanes' copies on this Mac (the engine refuses one that still works), then the request itself. */
    async confirmRemove() {
      const removing = state.removing;
      const request = removing && state.requests[removing.id];
      if (!removing || !request || removing.busy) return;
      const { running } = removalSummary(request);
      if (coordinatorActive(request)) {
        set({ removing: { ...removing, error: "Stop the coordinator first." } });
        return;
      }
      if (running.length) {
        set({ removing: { ...removing, error: `Stop ${running.join(", ")} first.` } });
        return;
      }
      stopPlanning(request);
      set({ removing: { ...removing, busy: true, error: null } });
      const spent = goals.limited(request.id) ? await keepUsage(request.lanes.map((lane) => lane.threadId)) : {};
      for (const lane of request.lanes) {
        if (!lane.started || !lane.thread || lane.cloud || lane.thread.cloud || !ports.archive) continue;
        try {
          workspaces.wentAway(await ports.archive(lane.threadId));
        } catch (error) {
          const failure = failureOf(error);
          // Not in the engine (already gone, or an engine that never kept it): nothing to delete there.
          if (failure.reason === "threadNotFound" || failure.reason === "protocolMismatch") continue;
          set({ removing: { ...removing, busy: false, error: failure.message } });
          return;
        }
      }
      closeApps(request.id);
      void apps.forget(request.id);
      environment.cancel(request.id);
      const showing = state.view.kind === "thread" && state.view.id === request.id;
      asOne(() => {
        forgetRequests([request], spent);
        set({ removing: null, ...(showing ? { view: { kind: "new" as const } } : {}) });
      });
    },

    /** Continue a lane that stopped mid-turn, with the person's follow-up or, without one, where it stopped. */
    async resume(thread: string, text?: string, from?: Sender): Promise<boolean> {
      if (!ports.resume) return false;
      const words = text?.trim(), owner = owners.get(thread), request = owner && state.requests[owner];
      // A published request's publication as it was, for a turn the engine refused.
      const before = request && delivered(request.publication) && !request.publication!.followUp ? request.publication : undefined;
      let anew = false;
      if (request) {
        if (request.publication?.status === "publishing") return false;
        // As for a message (`steer`): what is being checked, and what Review read, is of the work before this turn.
        if (making(request.finish)) void apps.stop(request.id);
        const lane = request.lanes.find((each) => each.threadId === thread);
        anew = !!request.publication && (!before || (!!lane && takesFollowUp(request, lane, followUpsHere(state.engine))));
      }
      worksOn(thread, from ? undefined : words, undefined, anew);
      if (words) updateThread(thread, (t) => said(t, words, ports.now(), undefined, from));
      const row = words ? state.threads[thread]?.items.at(-1)?.id : undefined;
      if (state.threads[thread]?.task?.status === "failed") updateThread(thread, (t) => ({ ...t, again: true }));
      try {
        await takeUp(thread, words || undefined);
        countAgain(thread);
        return true;
      } catch (error) {
        updateThread(thread, ({ again: _again, ...t }) => refusedTurn(unheard(t, row), error));
        unfollow(owner, before);
        if (owner && !from) void apps.settled(owner);
        return false;
      }
    },

    signedIn(account: AccountSummary) {
      ports.preferences?.setItem("localOnly", "no");
      set({ account, localOnly: false, profile: EMPTY_PROFILE });
      void profile.load();
      startWorkWatch();
      void store.loadTeams();
      void teamPeople.loadInvitations();
      void hosting.refresh();
    },

    useLocally() {
      ports.preferences?.setItem("localOnly", "yes");
      set({ localOnly: true });
    },

    openSetup() {
      set({ setup: true });
    },

    /** Setup is over: with an account, or without one. */
    finishSetup() {
      ports.preferences?.setItem(SETUP_KEY, "done");
      if (!state.account?.signedIn) store.useLocally();
      set({ setup: false, view: { kind: "new" } });
    },

    /** Back to the sign-in screen from local use. */
    showSignIn() {
      ports.preferences?.setItem("localOnly", "no");
      set({ localOnly: false });
    },

    async signOut() {
      moved.clear();
      disposeAllWatches();
      cloudPlanRetries.clear();
      retry = null;
      computers.reset();
      const requests = { ...state.requests };
      const threads = { ...state.threads };
      for (const request of Object.values(requests)) {
        // A team project's local request keeps running here: only cloud requests leave with the account.
        if (!request.cloud) continue;
        delete requests[request.id];
        for (const { threadId } of request.lanes) {
          owners.delete(threadId);
          delete threads[threadId];
        }
      }
      // A connect being watched stops with the account.
      localBots.cancelConnect();
      set({ requests, threads, order: state.order.filter((id) => requests[id]), view: { kind: "new" }, history: EMPTY_HISTORY,
        host: emptyHost, computers: emptyComputers, computerNotes: { ...state.computerNotes, own: null, failure: null }, bots: emptyBots, glance: {}, teamLive: EMPTY_TEAM_LIVE, assigned: [], teamInbox: EMPTY_TEAM_INBOX, follows: EMPTY_FOLLOWS, teamMemory: emptyTeamMemory, teamPages: EMPTY_TEAM_PAGES, shares: EMPTY_SHARES, teamSetup: emptyTeamSetup, cloudEnvironment: emptyCloudEnvironment, routineTriggers: emptyRoutineTriggers, teamPeople: emptyTeamPeople, slack: emptySlack, teamProjects: [], shareRequests: {}, teamError: null, startingCloud: null, banner: null, profile: EMPTY_PROFILE, account: { signedIn: false, userId: null, email: null }, localOnly: false, work: { loading: false, items: [], failure: null, loadedAt: null },
        // The connected accounts belong to the account that signed out.
        localBots: { ...state.localBots, accounts: emptyAccounts } });
      goals.team.account();
      await ports.signOut().catch(() => undefined);
    },

    openWork(item: WorkItem) {
      if (state.assigned.some((note) => note.work === item.id)) void teamLive.seen(item.id);
      const local = state.requests[idOf(item.id)];
      if (local?.localTeam?.status === "shared" && local.localTeam.share === idOf(item.share)) {
        set({ view: { kind: "thread", id: local.id }, banner: null });
        return;
      }
      const request = Object.values(state.requests).find(r => r.cloud?.work === item.id && r.cloud.share === item.share);
      store.show(request ? { kind: "thread", id: request.id } : { kind: "shared", item });
    },

    show(view: View) {
      display(view);
    },

    /** Runs an action as an extra window that shows `view` (windowStore.ts). `landed` hears where the action left that
     *  window's page; the main window's page and its Back and Forward stay as they were. */
    inWindow<T>(view: View, act: () => T, landed: (view: View) => void): T {
      if (inExtra) return act();
      const main = state;
      const own = { ...main, view };
      state = own;
      inExtra = true;
      try {
        return act();
      } finally {
        inExtra = false;
        const after = state;
        state = main;
        if (after !== own) {
          landed(after.view);
          state = { ...after, view: main.view, history: main.history };
          for (const listener of listeners) listener();
        }
      }
    },

    /** The team watch follows this page instead of the main window's; null gives it back. */
    followTeam(view: View | null) {
      if (view === teamPage) return;
      teamPage = view;
      syncTeam();
    },

    /** Back (⌘[): the last place the work area showed that's still here. */
    goBack() {
      const step = stepBack(state.history, state.view, state);
      if (step) display(step.view, step.history);
    },

    /** Forward (⌘]): the place Back left. */
    goForward() {
      const step = stepForward(state.history, state.view, state);
      if (step) display(step.view, step.history);
    },

    canGoBack: () => stepBack(state.history, state.view, state) !== null,
    canGoForward: () => stepForward(state.history, state.view, state) !== null,

    /** Opens or closes a project's folded requests ("n more"); remembered for the session. */
    setMoreOpen(folder: string, open: boolean) {
      if (!!state.moreOpen[folder] !== open) set({ moreOpen: { ...state.moreOpen, [folder]: open } });
    },

    async review(id: string) {
      const request = state.requests[id];
      // An undecided race's Review is Compare: nothing to publish until a lane is picked.
      if (request && raceComparable(request)) return void store.show({ kind: "thread", id, review: true });
      if (!request || (!visiblePublication(request) && !reviewable(request) && !cloudReviewLanes(request).length)) return;
      store.show({ kind: "thread", id, review: true });
      const checked = request.publication ? undefined : checkPublish(id);
      void bases.look(id);
      await checked;
    },

    /** The newest base before Publish: getting it, sending its conflicts to the agent, undoing it. */
    bases,
    tries,
    apps,
    issueReplies,
    linearReplies,

    /** Two agents' changes to the same lines: whose agent settles them, and Undo. */
    laneConflicts,
    /** The pull requests of one change across repositories: Add links. */
    across,
    laneMessages,
    summaries,
    /** One command the lane's agent left running stops; the agent says so itself (`thread.activity`), or the conversation says why not. */
    async stopBackground(thread: string, id: string) {
      try {
        await ports.stopBackground?.(thread, id);
      } catch (error) {
        updateThread(thread, (t) => notice(t, "failed", failureOf(error).message, ports.now()));
      }
    },

    closeReview() {
      if (state.view.kind === "thread") store.show({ kind: "thread", id: state.view.id });
    },

    editPublication(id: string, draft: Partial<Draft>) {
      const publication = state.requests[id]?.publication;
      if (!publication || publication.status === "publishing" || delivered(publication)) return;
      const request = state.requests[id]!;
      const described: Request["described"] = { ...(request.described ?? textOf(publication)), ...draft };
      if (draft.body !== undefined) {
        const { gone, partly } = changedOutcome(request, turnsOf(request), listedFiles(publication));
        if (gone.length || partly.length) described.leftOut = [...gone, ...partly];
        else delete described.leftOut;
      }
      save({ ...request, publication: { ...publication, ...draft }, described });
    },

    checkPublish,

    /** Where the pull request goes: only a branch the preflight offered, before it's published. */
    choosePublishBase(id: string, base: string) {
      const publication = state.requests[id]?.publication;
      if (!publication || publication.status === "publishing" || delivered(publication) || !publication.bases?.includes(base)) return;
      updatePublication(id, { base });
    },

    async recoverPublish(id: string, action: GitHubRecoveryAction) {
      const request = state.requests[id];
      if (request?.publication?.status !== "blocked" || !ports.publishing) return;
      updatePublication(id, { status: "recovering", error: undefined });
      try {
        // Rust checks again before launching Terminal. Setup may already have changed.
        const setup = await ports.publishing.recover(writers(request).map((lane) => lane.threadId), action);
        if (state.requests[id]?.publication?.status === "recovering") {
          updatePublication(id, setup ? preflightAnswer(id, setup) : { status: "blocked" });
        }
      } catch (error) {
        if (state.requests[id]?.publication?.status === "recovering") {
          updatePublication(id, { status: "blocked", error: failureOf(error).message });
        }
      }
    },

    async publish(id: string, round?: { url: string; head: string }) {
      // A pull request that was merged or closed meanwhile takes nothing more: the person reads what goes out instead of it first.
      const { publication: last } = state.requests[id] ?? {};
      if (!round && last?.status === "ready" && last.pullRequest && laneFeature(state.engine, "collab1")) {
        await checkPublish(id);
        if (state.requests[id]?.publication?.replaces) return;
      }
      const request = state.requests[id];
      const publication = request?.publication;
      // Nor while the person's next message is planned: what comes of it belongs to the same work.
      if (!request || !reviewable(request) || beingPlanned(request) || publication?.status !== "ready" || !ports.publishing) return;
      // What the person saw is what goes: not while the copies move to another base, nor half moved or with markers.
      if (bases.changing(id) || laneConflicts.changing(id) || (!delivered(publication) && mergeOpen(publication)) || joinOpen(publication.joins)) return;
      // A follow-up goes only when its round changed something since the pull request's last commit.
      if (delivered(publication) && !followUpReady(publication)) return;
      if (writers(request).some(lane => pendingRevert(state.checkpoints[lane.threadId]))) return;
      const { title, body, draft } = publication;
      // Only a branch from the preflight's own list, and only to an engine that takes one (`publishBaseRefV1`).
      const base = baseToSend(publication.bases, publication.base, publishBaseHere(state.engine));
      if (!title.trim() || Array.from(title).length > 256 || Array.from(body).length > 20_000) return;
      // Nothing more is found out about the work, so nobody is sent to change it meanwhile.
      if (making(request.finish)) void apps.stop(id);
      updatePublication(id, { status: "publishing", error: undefined });
      try {
        const threads = writers(request).map((lane) => lane.threadId);
        // A follow-up's commit says what the round did; the first one's is the description itself.
        const note = delivered(publication) && !publication.truncated && Array.from(roundNote(request, turnsOf(request), (publication.files ?? []).map((file) => file.path))).slice(0, 20_000).join("");
        const text = { title: title.trim(), body, draft, ...(note && { note }) };
        // Without a base the call is the one an older engine always had.
        const { replaced, ...answer } = await (round ? ports.publishing.publish(threads, text, base, round) : base === undefined
          ? ports.publishing.publish(threads, text) : ports.publishing.publish(threads, text, base));
        const made = publishedAs(answer);
        if (replaced && !publication.replaces) set({ banner: `#${replaced.number} was ${replaced.state} in the meantime, so this went out as a new pull request.` });
        updatePublication(id, { ...made, status: "published", at: ports.now(), followUp: undefined, merge: undefined, joins: undefined });
        // Keep it moving reads the pull request again now: its new commit ends the wait for the round.
        if (publication.followUp && made.pullRequest) ships.published(id, made.pullRequest.url, made.pullRequest.head);
        await Promise.all([apps.forget(id), ...request.lanes.map(lane => environment.archive(lane.threadId))]);
      } catch (error) {
        publishError(id, error);
        if (parsePublishHoldup(failureOf(error).reason)) await checkPublish(id);
      }
    },

    /**
     * Merges the pull request's newest base into its lanes' copies (`updateBranchV1`): files with a conflict keep their
     * markers for the agent, and the next Publish commits the merge with two parents. Nothing is pushed here. Throws the
     * engine's own reason; then nothing changed.
     */
    async updateBranch(id: string, base?: string): Promise<BranchUpdate> {
      const request = state.requests[id];
      const publication = request?.publication;
      if (!request || !ports.publishing?.updateBranch || !(publication?.pullRequest || publication?.replaces?.state === "merged") || publication.status === "publishing" ||
          !reviewable(request) || !updatesBranchHere(state.engine)) {
        throw { reason: "updateUnavailable", message: "This branch can’t be updated here now. Wait for its agents to finish, then try again." };
      }
      const answer = branchUpdate(await ports.publishing.updateBranch(writers(request).map((lane) => lane.threadId), base));
      if (!answer) throw { reason: "updateUnavailable", message: "Couldn’t read the engine’s answer. Check the agent’s copy." };
      if (answer.state === "merged") {
        // Ready to publish like any follow-up; its preflight says what the merge adds and which files are left.
        checks.delete(id);
        updatePublication(id, { ...(publication.pullRequest ? { followUp: true as const, status: "published" as const } : {}), error: undefined, reason: undefined, conflicts: undefined,
          files: undefined, truncated: undefined, preflight: undefined, merge: undefined });
        await checkPublish(id);
      }
      return answer;
    },

    /** The request's pull request, or the site's page for opening one from its pushed branch. */
    async openPullRequest(id: string) {
      const { pullRequest, pushed } = state.requests[id]?.publication ?? {};
      try {
        if (pullRequest) await ports.publishing?.open(pullRequest.url);
        else if (pushed) await ports.publishing?.openNew?.(pushed.url);
      } catch (error) {
        set({ banner: failureOf(error).message });
      }
    },

    /** A cloud lane's Publish: one call per press (`watchCloud`'s `publish`); its answer is the lane's new state. */
    async publishCloud(thread: string) {
      return cloudAction(thread, (controller) => controller.publish());
    },

    async withdrawCloudPublish(thread: string) {
      return cloudAction(thread, (controller) => controller.withdraw());
    },

    /** Reads a cloud lane's change for Review: the list's counts first, the diff only when the server has it to show. */
    async loadCloudChange(thread: string) {
      const cloud = state.threads[thread]?.cloud;
      if (!cloud || !ports.sharing) return;
      const { run, work, agent } = cloud;
      const put = (change: CloudChange) => {
        if (state.threads[thread]?.cloud?.run === run) set({ cloudChanges: { ...state.cloudChanges, [thread]: { run, change } } });
      };
      put({ kind: "loading" });
      try {
        const listed = listedChange(await ports.sharing("agentChangeList", { work }), cloud);
        put(listed.read ? readChange(await ports.sharing("agentChangeRead", { work, ...(agent ? { agent } : {}) }), cloud) : listed.change);
      } catch {
        put({ kind: "failed" });
      }
    },

    /**
     * After a cloud Publish the server opens the pull request from the pushed branch. Looks for it a few times, then
     * stops; Check again looks once more. Nothing here opens anything.
     */
    async followPullRequest(thread: string, tries = 6) {
      const cloud = state.threads[thread]?.cloud;
      if (!cloud || cloud.pullRequest || !ports.sharing || state.cloudDeliveries[thread] === "checking") return;
      const mark = (word: "checking" | "pending" | "failed" | "stack") => set({ cloudDeliveries: { ...state.cloudDeliveries, [thread]: word } });
      mark("checking");
      const wait = (ms: number) => new Promise<void>((resolve) => (ports.watchTimers?.schedule ?? setTimeout)(resolve, ms));
      for (let attempt = 0; attempt < tries; attempt++) {
        let found: ReturnType<typeof deliveredPullRequest> = "pending";
        try {
          found = deliveredPullRequest(await ports.sharing("reviewRead", { work: cloud.work }));
        } catch {
          // Asked again below; the last answer decides what Review says.
        }
        if (typeof found === "object") {
          updateThread(thread, (t) => t.cloud ? { ...t, cloud: { ...t.cloud, pullRequest: found } } : t);
          const { [thread]: _done, ...rest } = state.cloudDeliveries;
          set({ cloudDeliveries: rest });
          return;
        }
        if (found === "failed") return mark(found);
        if (attempt === tries - 1) {
          // The agents' changes may be a stack, which has no one pull request to wait for.
          const agent = state.requests[owners.get(thread) ?? ""]?.lanes.find((lane) => lane.threadId === thread)?.cloud?.agentId;
          const offer = agent ? await ports.sharing("cloudFollowUpRead", followUpAsk(cloud.work, agent)).then(followUpOffer).catch(() => null) : null;
          return mark(offer?.problem === "stack" ? "stack" : "pending");
        }
        await wait(5_000);
      }
    },

    async openCloudPullRequest(thread: string) {
      const url = state.threads[thread]?.cloud?.pullRequest?.url;
      if (!url || !isPullRequestLink(url)) return;
      try {
        await ports.publishing?.open(url);
      } catch (error) {
        set({ banner: failureOf(error).message });
      }
    },

    /** Opens the request on vixentio.ai (Rust builds the address from the id). */
    async openOnWeb(work: string) {
      try {
        await ports.web?.openWork(work);
      } catch (error) {
        set({ banner: failureOf(error).message });
      }
    },

    async requestFileDiff(id: string, path: string) {
      const request = state.requests[id];
      if (!request?.publication?.files?.some((file) => file.path === path) || !ports.publishing)
        throw new Error("This file isn’t in the request.");
      return ports.publishing.fileDiff(writers(request).map((lane) => lane.threadId), path);
    },

    /** A long lane's next page of earlier items, read back from disk when the person scrolls up to them. */
    async loadEarlier(id: string) {
      const before = state.threads[id]?.earlier;
      if (!ports.laneHistory || !before || state.earlier[id] === "loading") return;
      set({ earlier: { ...state.earlier, [id]: "loading" } });
      let read = false;
      try {
        const page = parseEarlier(await ports.laneHistory(id, before));
        if (page) {
          updateThread(id, (thread) => withEarlier(thread, page.items, page.from));
          read = true;
        }
      } catch {
        // Said on the row, with Try again.
      }
      const { [id]: _done, ...others } = state.earlier;
      set({ earlier: read ? others : { ...others, [id]: "failed" } });
    },

    /** Restart engine: asks first while agents work on this computer (they'd stop), else restarts at once. */
    askRestartEngine() {
      if (state.restartingEngine) return;
      if (attentionOf(state).localAgents > 0) set({ restartingEngine: { busy: false, error: null } });
      else void store.restartEngine();
    },

    cancelRestartEngine() {
      if (!state.restartingEngine?.busy) set({ restartingEngine: null });
    },

    async restartEngine() {
      if (!ports.restartEngine) return;
      const asked = state.restartingEngine;
      if (asked?.busy) return;
      // Busy from the first press, asked or not: a second press while Rust restarts it does nothing.
      set({ restartingEngine: asked ? { busy: true, error: null } : { busy: true, error: null, quiet: true } });
      try {
        await ports.restartEngine();
        set({ restartingEngine: null });
      } catch (error) {
        const message = failureOf(error).message;
        if (asked) set({ restartingEngine: { busy: false, error: message } });
        else set({ restartingEngine: null, banner: message });
      }
    },

    engineStatus(engine: EngineStatus) {
      engineEvents += 1;
      const back = engine.state === "ready" && state.engine.state !== "ready";
      // The engine went away under the window: its agents stopped with it, so no lane may read as still working.
      if ((engine.state === "restarting" || engine.state === "stopped") && state.engine.state !== engine.state) {
        for (const id of Object.keys(state.threads)) updateThread(id, stoppedWithEngine);
        for (const request of Object.values(state.requests)) {
          const lanes = request.lanes.map(holdIfStopped), held = lanes.some((lane, index) => lane !== request.lanes[index]) ? { ...request, lanes } : request;
          // Nobody is at what a review found any more.
          const next = settling(held) ? atRest(held, ports.now()) : held;
          if (next !== request) save(next);
        }
        laneControls.engineStopped();
        replies.clear();
        aiReviews.engineStopped();
        walkthroughs.engineStopped();
        acrossPlans.engineStopped();
        // A coordinator doesn't outlive its engine; its lanes come back like any other.
        for (const request of Object.values(state.requests)) {
          if (coordinatorActive(request)) save({ ...request, coordinator: stoppedByRestart(request.coordinator!, ports.now()) });
        }
      }
      const bots = engine.features?.bots === "available" && state.engine.features?.bots !== "available";
      set({ engine });
      if (back || bots) void localBots.load();
      if (back) void tries.load();
      // The engine came back (it restarted while the app ran): its lanes are reconciled with the window's.
      if (back && restored) void store.restore();
      if (engine.state === "restarting" || engine.state === "stopped") {
        environment.reset();
        apps.rest();
      }
      void hosting.refresh();
    },

    /** Starts a request with no project: the scratch project, made the first time, picked in New request. */
    async pickScratch() {
      if (!ports.scratchProject) return;
      try {
        const project = await ports.scratchProject();
        listed(project);
        store.pickProject(project.id);
      } catch (error) {
        set({ banner: failureOf(error).message });
      }
    },

    /** "Share this request with the team" for a matched project, remembered per project and account. */
    setShareRequests(project: string, enabled: boolean) {
      if (!state.account?.signedIn || !matchedTeam(project, state.teamProjects)) return;
      set({ shareRequests: { ...state.shareRequests, [project]: enabled } });
      try {
        ports.preferences?.setItem(preference(project), enabled ? "yes" : "no");
      } catch {
        set({ banner: "This sharing choice will last only for this session." });
      }
    },

    /** Remove Project: its confirmation first (removeProject.ts: what has to stop and what stays). `forever`: Permanently
     *  Remove Project Data, for one that was removed before too. */
    askRemoveProject(id: string, forever = false) {
      const known = forever ? ports.eraseProject && [...state.projects, ...state.removedProjects] : ports.removeProject && state.projects;
      if (known && known.some((project) => project.id === id)) set({ removingProject: { id, busy: false, error: null, ...(forever && { forever }) } });
    },

    cancelRemoveProject() {
      if (!state.removingProject?.busy) set({ removingProject: null });
    },

    /** Takes the folder out of Vix Code: it leaves the list, and all that's kept for it stays until it's added again. With
     *  `forever` that is deleted, here and in the core. Never the folder. Refused while something of it works, read again
     *  here. True once it's done. */
    async confirmRemoveProject(): Promise<boolean> {
      const removing = state.removingProject;
      if (!removing || removing.busy) return false;
      const { id, forever } = removing, take = forever ? ports.eraseProject : ports.removeProject;
      if (!take) return false;
      const name = [...state.projects, ...state.removedProjects].find((project) => project.id === id)?.name ?? "The project";
      const [first] = toStopFirst(id, state, forever);
      if (first) {
        set({ removingProject: { ...removing, error: first } });
        return false;
      }
      set({ removingProject: { ...removing, busy: true, error: null } });
      let problem: string | null = null;
      try {
        await take(id);
      } catch (error) {
        problem = failureOf(error).message;
      }
      // The core can have taken it out and failed at something of it after that (a server that wouldn't stop): its list
      // says which, and what's kept here for it goes either way.
      const projects = await ports.listProjects().catch(() => problem ? state.projects : state.projects.filter((project) => project.id !== id));
      if (projects.some((project) => project.id === id)) {
        set({ removingProject: { ...removing, busy: false, error: problem ?? `${name} couldn’t be removed. Try again.` } });
        return false;
      }
      // Data that couldn't all be deleted: it's out and kept with the removed ones, where it can be tried again.
      const stuck = !!forever && problem !== null;
      // What began while the core took it out: from here on nobody would see it.
      const began = ofProject(Object.values(state.requests), id).filter(stillWorks);
      for (const request of began) {
        if (coordinatorActive(request)) void ports.coordinator?.stop(request.coordinator!.id, "stop").catch(() => undefined);
        if (request.phase === "planning") store.cancelRequest(request.id);
        for (const { threadId, thread } of agentsAtWork(request)) {
          if (thread?.creating) void ports.workspaces?.cancelStart(threadId).catch(() => undefined);
          void ports.stop(threadId).catch(() => undefined);
        }
      }
      asOne(() => {
        const left = state.projects.find((project) => project.id === id);
        set({ projects, removingProject: stuck ? { ...removing, busy: false, error: problem } : null, banner: null,
          removedProjects: [...state.removedProjects.filter((project) => project.id !== id || stuck), ...(left && (!forever || stuck) ? [left] : [])] });
        putAside(id);
        if (forever && !stuck) forgetProjectData(id);
        const said = [problem ? `${name} was removed, but something of it may still run: ${problem}` : `${name} was removed.`, ...(began.length ? [stoppedWords(began)] : [])];
        if ((problem && !stuck) || began.length) set({ banner: said.join(" ") });
      });
      // It isn't shown in its group while it's out.
      void store.loadRunWithoutAsking();
      void store.loadProjectGroups();
      void store.loadRemovedProjects();
      // A bot never keeps reading a folder the person took out of Vix Code. One that's busy is waited for on its own.
      void localBots.forgetProject(id, !!forever && !stuck);
      return !stuck;
    },

    async loadRemovedProjects() {
      if (!ports.removedProjects) return;
      try {
        set({ removedProjects: await ports.removedProjects() });
      } catch {
        // The list as it was last read.
      }
    },

    async loadProjectGroups() {
      if (!ports.projectGroups) return;
      try {
        set({ projectGroups: await ports.projectGroups.list() });
      } catch {
        // Without an answer the projects stand on their own, as before groups.
      }
    },

    /** Changes the groups through Rust and shows what it kept; a refusal says why in the banner and changes nothing.
     *  True when Rust took the change. */
    async editProjectGroups(edit: (groups: NonNullable<Ports["projectGroups"]>) => Promise<ProjectGroup[]>): Promise<boolean> {
      if (!ports.projectGroups) return false;
      try {
        set({ projectGroups: await edit(ports.projectGroups), banner: null });
        return true;
      } catch (error) {
        set({ banner: failureOf(error).message });
        return false;
      }
    },
    createProjectGroup(name: string, projects: string[]) { return store.editProjectGroups((groups) => groups.create(name, projects)); },
    renameProjectGroup(id: string, name: string) { return store.editProjectGroups((groups) => groups.rename(id, name)); },
    /** Into a group, or (null) out of every group. */
    moveProjectToGroup(project: string, group: string | null) { return store.editProjectGroups((groups) => groups.move(project, group)); },
    /** Takes the group away; its projects stay. */
    ungroupProjects(id: string) { return store.editProjectGroups((groups) => groups.ungroup(id)); },

    /** The team projects and the invitations again, at most once a minute: the person may have joined a team on the web.
     *  A read that fails keeps what is known, and one that says the same changes nothing. */
    async refreshTeams() {
      if (ports.now() - teamsAt >= TEAMS_FRESH) await Promise.all([store.loadTeams(true), teamPeople.loadInvitations()]);
    },

    /** The team project's code for this computer: New project's Clone with its repository picked. Else why not, in words. */
    async cloneTeamProject(link: TeamProject): Promise<string | null> {
      let repository: string | null = null;
      try {
        repository = await ports.teamFolders?.repository(link.share, link.project) ?? null;
      } catch (error) {
        // Without GitHub's CLI, or signed out of it, the sheet says so and has the way to set it up.
        if (!["ghUnavailable", "ghSignedOut"].includes(failureOf(error).reason)) return failureOf(error).message;
        newProject.open({ way: "clone", then: () => {} });
        return null;
      }
      if (!repository) return `Your GitHub account can’t see its repository. Ask the owner of ${link.teamTitle} to add you to it on GitHub, then try again.`;
      newProject.open({ way: "clone", then: () => {} });
      newProject.edit({ source: repository, picked: repository });
      return null;
    },

    /** The team's owner: the project's repository is this folder's now. Asked natively first. */
    async teamProjectMoved(link: TeamProject, folder: string): Promise<string | null> {
      try {
        await ports.teamFolders?.moved(link.share, link.project, folder);
        await store.loadTeams();
        // The server can accept the repository and still keep the address a computer gave the project first.
        const still = state.teamProjects.some((each) => each.share === link.share && each.project === link.project && each.moved);
        return still ? "The team still has the old address. Remove the project from the team on vixentio.ai and add it again." : null;
      } catch (error) {
        const { reason, message } = failureOf(error);
        return reason === "declined" ? null : message;
      }
    },

    async loadTeams(quiet = false) {
      const { account } = state;
      if (!account?.signedIn || !ports.sharing) return;
      teamsAt = ports.now();
      try {
        const links = teamProjects(await ports.sharing("teamProjects", {}));
        if (state.account !== account) return;
        if (quiet && !state.teamError && JSON.stringify(links) === JSON.stringify(state.teamProjects)) return;
        const shareRequests = { ...state.shareRequests };
        for (const { id } of state.projects) {
          if (!matchedTeam(id, links) || id in shareRequests) continue;
          try {
            shareRequests[id] = ports.preferences?.getItem(preference(id)) !== "no";
          } catch {
            shareRequests[id] = false;
          }
        }
        set({ teamProjects: links, shareRequests, teamError: null });
        void bots.load();
        void teamMemory.probe(links);
        void teamPages.probe(links);
        void shares.load();
      } catch (error) {
        if (state.account === account && !quiet) set({ teamProjects: [], teamError: cloudWords(error) });
      }
    },

    /** The person writes in this request's message box, or has sent or cleared it. Another request's pane says nothing. */
    typing(work: string, on: boolean, lane?: string | null) { if (state.team?.work === work) team?.typing(on, lane); },
    presence(event: PresenceEvent) {
      team?.event(event);
      // A run's live hint reaches the lane that watches that run (its seq decides whether it reads now).
      const hint = event.run && runHintOf(event.run);
      if (!hint) return;
      for (const [thread, controller] of watches) {
        if (state.threads[thread]?.cloud?.run === hint.run) controller.hint(hint.seq, hint.state);
      }
    },
    /** The person opened a request they were assigned: its "assigned to you" notifications are read. */
    seenAssigned(work: string) { return teamLive.seen(work); },
    /** A `team-live` event from Rust (teamLiveStore.ts). */
    teamLiveEvent(event: unknown) {
      teamLive.event(event);
      // A notification can be a handover or a held message: read them again too.
      if ((event as { kind?: unknown } | null)?.kind === "notification") void teamInbox.refresh();
    },
    /** A team request's messages from agents and its runs' inbound policy, while a page shows them (teamReviewWatch.ts). */
    watchAgentChat(work: string, update: (state: AgentChatState) => void) {
      return ports.sharing ? watchAgentChat(work, ports.sharing, update, ports.watchTimers) : null;
    },
    /** Where a run on this computer stands for the team's reviewers, while its Review shows it. */
    watchChangeShare(input: { work: string; share: string; project: string }, update: (state: ChangeShareState) => void) {
      const { sharing, teamChanges } = ports;
      return sharing && teamChanges ? watchChangeShare(input, sharing, teamChanges.share, update, ports.watchTimers) : null;
    },
    /** A team request's changes as its reviewers read them, and one with its diffs (model/teamReview.ts). */
    teamChanges: {
      list: (work: string) => ports.sharing ? listSharedChanges(work, ports.sharing) : Promise.resolve(null),
      read: (work: string, change: { agent: string | null; run: string }) =>
        ports.sharing ? readSharedChange(work, change, ports.sharing) : Promise.resolve<CloudChange>({ kind: "failed" }),
    },
    /** Whom a cloud run's Publish waits for, while its Review shows it. */
    watchReviewWait(work: string, update: (wait: ReviewWait | null) => void) {
      return ports.sharing ? watchReviewWait(work, ports.sharing, update, ports.watchTimers) : null;
    },
    /** The team's review of a request's result made here, which Publish waits for (localReviewWatch.ts). Null when no rule
     *  can cover it: not a team's, several writers, or an engine that doesn't ask. */
    watchLocalReview(request: string, update: (state: LocalReviewState) => void) {
      const { publishing } = ports;
      const lanes = state.requests[request]?.localTeam ? writers(state.requests[request]!) : [];
      const thread = lanes.length === 1 ? lanes[0]!.threadId : null;
      if (!thread || !publishing?.review || !publishing.shareReview || !publishing.withoutReview || !reviewsHere(state.engine)) return null;
      const { review, shareReview, withoutReview } = publishing;
      return watchLocalReview({
        read: () => review(thread), share: () => shareReview(thread),
        async waive({ run, version, change }) {
          if (!run || !change) return;
          await withoutReview(thread, { run, version, change });
          await store.publish(request);
        },
      }, update, ports.watchTimers);
    },
    /** A review needs a picture of the result: asks its agent for one, and shows the lane. */
    async askForPicture(request: string) {
      const lane = state.requests[request] && writers(state.requests[request]!)[0];
      if (!lane) return;
      store.closeReview();
      await store.steer(lane.threadId, ASK_FOR_PICTURE, undefined, "app");
    },
    /** Agents' messages held for this person and their handovers (teamInboxStore.ts). */
    teamInbox: {
      refresh: () => teamInbox.refresh(),
      decide: (message: string, deliver: boolean) => teamInbox.decide(message, deliver),
      answer: (handover: string, accept: boolean) => teamInbox.answer(handover, accept),
      cancel: (handover: string) => teamInbox.cancel(handover),
    },
    /** Follow, mute or neither, for a team request (followStore.ts). */
    follows: {
      look: (work: string) => follows.look(work),
      set: (work: string, level: FollowLevel) => follows.set(work, level),
    },
    /** Gives the open team request's next step or outcome to `person` (null: nobody). */
    assign(role: AssignRole, person: string | null) {
      const view = state.view;
      return team?.assign(role, person, (row) => {
        const [updated] = workItems({ work: [row] });
        if (!updated) return;
        set({
          work: { ...state.work, items: state.work.items.map((item) => item.id === updated.id ? updated : item) },
          ...(view.kind === "shared" && state.view === view && view.item.id === updated.id ? { view: { ...view, item: updated } } : {}),
        });
        void workWatch?.refresh();
      });
    },
    outputTab(tab: "diff" | "terminal") { output = tab; syncTeam(); },
    answerOffer(id: string, revision: number, accept: boolean) { return team?.answer(id, revision, accept); },
    offerDriver(user: string) { return team?.offer(user); },
    /** Hands the open team request's next step to `user`, in one line; it shows in their Needs you and in this person's. */
    async handOver(user: string, words: string) {
      const sent = await team?.handOver(user, words);
      if (sent) void teamInbox.refresh();
      return !!sent;
    },
    askMove(run: string) { return team?.askMove(run); },
    answerTeamQuestion(question: string, answer: CloudAnswer) { return team?.answerQuestion(question, answer); },
    /** Guidance on a team request's page; its pictures (images only, up to four) upload first. */
    suggest(body: string, attachments?: Attachment[]) {
      const work = target?.work;
      if (attachments?.length) {
        const refused = pictureRefusal(attachments);
        if (refused || !work || !ports.pictures) return Promise.resolve(false);
        return team?.propose(body, picturesFor(work, attachments));
      }
      return team?.propose(body);
    },
    /** Notes to the team on the open request (model/teamNotes.ts). No agent reads them; `add` answers why one can't go. */
    teamNotes: {
      add: (body: string) => team ? team.notes.add(body) : "Notes aren’t on for this team right now. Nothing was sent.",
      retry: (id: string) => team?.notes.retry(id),
      discard: (id: string) => team?.notes.discard(id),
      remove: (id: string) => team?.notes.remove(id),
    },
    decideShared(id: string, accept: boolean, revision: number) { return team?.decide(id, accept, revision); },

    dispose() {
      listeners.delete(syncTeam);
      listeners.delete(moving.sync);
      moving.dispose();
      listeners.delete(hostGuidance.sync);
      hostGuidance.dispose();
      laneControls.dispose();
      ships.dispose();
      team?.dispose();
      listeners.delete(teamLive.sync);
      teamLive.dispose();
      listeners.delete(computers.sync);
      computers.dispose();
      disposeAllWatches();
    },

    async cloudAccess(link: TeamProject): Promise<CloudAccess> {
      const matched = state.teamProjects.find((p) => p.share === link.share && p.project === link.project);
      if (!state.account?.signedIn || !ports.sharing || !matched) {
        return { blocked: "Choose a team project.", models: [], region: "iad1", modelAccess: "credits", defaultModel: null };
      }
      return readAccess(ports.sharing, matched).catch((error) => ({
        blocked: cloudWords(error), models: [], region: "iad1", modelAccess: "credits", defaultModel: null,
      }));
    },

    async startCloud(link: TeamProject, text: string, options: CloudOptions, goal?: GoalStart): Promise<string | null> {
      const { account, view } = state;
      if (state.startingCloud) return "Wait for the current start to finish.";
      const problem = optionProblem(options);
      if (problem) return problem;
      if (!account?.signedIn || !ports.sharing) return "Sign in to use Cloud.";
      const call = ports.sharing;
      const instruction = text.trim();
      const plan = options.plan || asksForPlan(instruction);
      const starting = { request: null };
      set({ startingCloud: starting });
      try {
        const access = await store.cloudAccess(link);
        if (access.blocked || !sameAccount(account)) return access.blocked;
        // A timeout can mean the server committed the write. Repeat both operations with their original ids.
        if (
          !retry ||
          retry.link.share !== link.share ||
          retry.link.project !== link.project ||
          retry.instruction !== instruction ||
          retry.plan !== plan
        ) {
          retry = { link, instruction, plan, work: ports.newID(), create: ports.newID(), start: ports.newID(), saved: false };
        }
        const attempt = retry;
        const { work } = attempt;
        if (!attempt.saved) {
          await createWork(call, link, work, attempt.create, instruction, plan);
          if (!sameAccount(account)) return null;
          attempt.saved = true;
          goals.started(goal, teamRequest(work, link.share, instruction));
          void store.loadWork();
        }
        const run = await startRun(call, work, attempt.start, { ...options, plan });
        if (!sameAccount(account)) return null;
        const base = newRequest(work, link.project, link.name, instruction, ports.now());
        if (plan) {
          const runId = typeof run.id === "string" ? run.id.toLowerCase() : null;
          const planningRequest: Request = {
            ...base,
            phase: "planning",
            cloud: { share: link.share, teamTitle: link.teamTitle, plan: true, work, planningRun: runId },
          };
          retry = null;
          save(planningRequest);
          set({ order: [work, ...state.order], view: state.view === view ? { kind: "thread", id: work } : state.view });
          planningWatches.get(work)?.dispose();
          const controller = watchCloudPlanning({
            call,
            work,
            now: ports.now,
            onUpdate: ({ planning }) => {
              const current = state.requests[work];
              if (!current || current.phase !== "planning" || !planning) return;
              const phase = cloudPlanningPhase(planning);
              if (phase.kind === "proposed" && planning.proposal) {
                save(withPlanProposal(current, planning.proposal, null, ports.now()));
                planningWatches.delete(work);
              } else if (phase.kind === "ended") {
                save(withPlanError(current, { reason: "planning_ended", message: phase.words }, ports.now()));
                planningWatches.delete(work);
              }
            },
            ...ports.watchTimers,
          });
          planningWatches.set(work, controller);
          return null;
        }
        const lanes = lanesFromPlan({ status: "one_agent", readOnly: false, title: "", summary: "" }, instruction, [work]);
        const cloud = { share: link.share, teamTitle: link.teamTitle, plan: false, work };
        const request = startLane({ ...base, phase: "active", lanes, cloud }, "main", ports.now());
        const thread = cloudThread(request.lanes[0]!.thread!, run);
        retry = null;
        save(updateLaneThread(request, thread));
        set({ order: [work, ...state.order], view: state.view === view ? { kind: "thread", id: work } : state.view });
        watch(work, call);
        return null;
      } catch (error) {
        const message = (retry?.saved ? "Team request saved. " : "") + cloudWords(error);
        if (sameAccount(account) && state.view !== view) set({ banner: message });
        return message;
      } finally {
        if (state.startingCloud === starting) set({ startingCloud: null });
      }
    },

    async approveCloudPlan(
      id: string,
      link: TeamProject,
      options: {
        agents?: Readonly<Record<string, PlanAgentCloudSettings>>;
        defaultCap?: string;
        defaultModel?: string;
      } = {},
    ): Promise<{ error: string | null; reason: string | null }> {
      const { account } = state;
      const initial = state.requests[id];
      if (!initial || initial.phase !== "awaitingApproval" || initial.proposal?.status !== "planned") {
        return { error: "This request does not have a plan to approve.", reason: "invalid_agent" };
      }
      if (state.startingCloud) return { error: "Wait for the current start to finish.", reason: "busy" };
      if (!account?.signedIn || !ports.sharing) return { error: "Sign in to use Cloud.", reason: "sessionEnded" };
      const call = ports.sharing;
      const proposal = initial.proposal;
      const agentSettings = options.agents ?? {};
      const defaultCap = options.defaultCap ?? "";
      const defaultModel = options.defaultModel ?? "";

      const recordError = (reason: string, message: string) => {
        const current = state.requests[id];
        if (sameAccount(account) && current && current.phase === "awaitingApproval") {
          save({ ...current, cloudApprovalError: { reason, message }, updatedAt: ports.now() });
        }
        return { error: message, reason };
      };

      save({ ...initial, cloudApprovalError: null });
      const starting = { request: id };
      set({ startingCloud: starting });
      try {
        const access = await store.cloudAccess(link);
        if (!sameAccount(account)) return { error: null, reason: null };
        if (access.blocked) return recordError("cloud_not_enabled", access.blocked);

        const capBounds = {
          minVix: Math.ceil((access.minCapMilli ?? CAP_RANGE.min * 1000) / 1000),
          maxVix: Math.floor((access.maxCapMilli ?? CAP_RANGE.max * 1000) / 1000),
        };
        const defaultProblem = optionProblem(
          { cap: access.modelAccess === "credits" ? defaultCap : "", model: defaultModel },
          capBounds,
        );
        if (defaultProblem) return recordError("invalid_cloud", defaultProblem);

        if (access.modelAccess === "credits") {
          const capCheck = planCapSummary(proposal.agents, agentSettings, access);
          if (capCheck.problem) return recordError("invalid_cloud", capCheck.problem);
        } else {
          for (const agent of proposal.agents) {
            const problem = optionProblem({ cap: "", model: agentSettings[agent.slug]?.model ?? "" }, capBounds);
            if (problem) return recordError("invalid_cloud", problem);
          }
        }

        const draftAgents: PlanDraftAgentInput[] = proposal.agents.map((agent) => ({
          name: agent.name,
          responsibility: agent.responsibility,
          brief: agent.brief,
          dependsOn: [...agent.dependsOn],
          ...(agentSettings[agent.slug]?.backend ? { backend: agentSettings[agent.slug]!.backend } : {}),
        }));
        const agentsSignature = JSON.stringify(draftAgents);

        let attempt = cloudPlanRetries.get(id);
        const existingWork = initial.cloud?.work ?? null;
        if (!attempt || attempt.link.share !== link.share || attempt.link.project !== link.project) {
          leaveCloudStart(id);
          attempt = {
            link,
            work: existingWork ?? ports.newID(),
            createOp: ports.newID(),
            planOp: ports.newID(),
            workSaved: Boolean(existingWork),
            added: null,
            agentsSignature,
          };
          cloudPlanRetries.set(id, attempt);
        } else if (attempt.agentsSignature !== agentsSignature && !attempt.added) {
          attempt.planOp = ports.newID();
          attempt.agentsSignature = agentsSignature;
        }

        if (!attempt.workSaved) {
          await createWork(call, link, attempt.work, attempt.createOp, initial.instruction, false, proposal.title || undefined);
          if (!sameAccount(account)) return { error: null, reason: null };
          attempt.workSaved = true;
          void store.loadWork();
        }

        if (!attempt.added) {
          attempt.added = await addPlanAgents(call, attempt.work, attempt.planOp, draftAgents);
          if (!sameAccount(account)) return { error: null, reason: null };
        }

        const added = attempt.added;
        const proposedByName = new Map(proposal.agents.map((a) => [a.name.toLowerCase(), a]));
        const queueEntries: (string | QueuedAgentInput)[] = [];
        const laneSettings: Record<string, { backend?: string; capMilli?: number | null; model?: string | null }> = {};
        const fallbackCapMilli = access.modelAccess === "credits"
          ? (defaultCap.trim() ? Number(defaultCap.trim()) * 1000 : (access.defaultCapMilli ?? CAP_RANGE.default * 1000))
          : null;
        const fallbackModel = defaultModel.trim() && defaultModel.trim() !== "auto" ? defaultModel.trim() : null;

        for (const planned of added.agents) {
          const proposed = proposedByName.get(planned.name.toLowerCase());
          const own = proposed ? agentSettings[proposed.slug] : undefined;
          const ownCapText = access.modelAccess === "credits" ? (own?.cap?.trim() ?? "") : "";
          const ownCapMilli = ownCapText ? Number(ownCapText) * 1000 : undefined;
          const ownModelText = own?.model?.trim() ?? "";
          const ownModel = ownModelText && ownModelText !== "auto" ? ownModelText : undefined;
          const slugKey = proposed?.slug ?? planned.id;
          laneSettings[slugKey] = {
            backend: own?.backend ?? "claude-code",
            capMilli: ownCapMilli ?? fallbackCapMilli,
            model: ownModel ?? fallbackModel,
          };
          if (ownCapMilli !== undefined || ownModel !== undefined) {
            queueEntries.push({
              agent: planned.id,
              ...(ownCapMilli !== undefined ? { capMilli: ownCapMilli } : {}),
              ...(ownModel !== undefined ? { model: ownModel } : {}),
            });
          } else {
            queueEntries.push(planned.id);
          }
        }

        // From here on its agents may run there, whatever comes back.
        attempt.asked = true;
        const queued = await queuePlanAgents(
          call,
          attempt.work,
          queueEntries,
          { cap: access.modelAccess === "credits" ? defaultCap : "", model: defaultModel },
          added.revision,
        );
        if (!sameAccount(account)) return { error: null, reason: null };

        const current = state.requests[id];
        if (!current) return { error: null, reason: null };
        const lanes = lanesFromCloudPlan(added.agents, proposal, laneSettings, {
          capMilli: queued.capMilli ?? fallbackCapMilli,
          model: fallbackModel,
        });
        const firstFollowed = queued.started[0] ?? lanes[0]?.threadId ?? null;
        const activeRequest: Request = {
          ...current,
          projectId: link.project,
          projectName: link.name,
          phase: "active",
          updatedAt: ports.now(),
          cloudApprovalError: null,
          cloud: {
            share: link.share,
            teamTitle: link.teamTitle,
            plan: true,
            work: attempt.work,
            planCapMilli: queued.planCapMilli,
            planRevision: queued.planRevision ?? added.revision,
            planningRun: current.cloud?.planningRun ?? null,
          },
          lanes,
          followed: firstFollowed,
        };
        cloudPlanRetries.delete(id);
        save(activeRequest);

        try {
          const snapshot = await call("runSnapshot", { work: attempt.work }) as { runs?: unknown[] } | null;
          if (snapshot && Array.isArray(snapshot.runs)) {
            foldPlanRuns(id, snapshot.runs, call);
          }
        } catch {
          // The plan watcher retries runSnapshot shortly.
        }
        ensurePlanWatch(id, attempt.work, call);
        return { error: null, reason: null };
      } catch (error) {
        const reason = error && typeof error === "object" && "reason" in error && typeof error.reason === "string"
          ? error.reason
          : "unknown";
        const message = cloudWords(error);
        return recordError(reason, message);
      } finally {
        if (state.startingCloud === starting) set({ startingCloud: null });
      }
    },

    /** Asks the engine which agents this computer has; at most once every 30 seconds unless forced. */
    async refreshAgents(force = false) {
      if (!ports.listAgents || agentsAsking) return;
      if (!force && agentsAskedAt !== null && ports.now() - agentsAskedAt < 30_000) return;
      agentsAsking = true;
      agentsAskedAt = ports.now();
      try {
        const agents = parseAgents(await ports.listAgents());
        if (agents.length) rememberAgents(agents);
        set({ agents: agents.length ? agents : state.agents });
      } catch {
        // An older engine or one that isn't ready: the picker keeps saying it's checking, and Claude Code stays the choice.
      } finally {
        agentsAsking = false;
      }
    },

    /** Its command line was updated: the engine is asked for its version, and for every model list the menus had of it. */
    async agentUpdated(agent: string) {
      await store.refreshAgents(true);
      const lanes = Object.keys(state.agentModels).filter((key) => key.startsWith(`${agent} `)).map((key) => key.slice(agent.length + 1));
      // One still being asked may be the old version's answer.
      for (const thread of [undefined, ...lanes]) modelsAsking.delete(modelsKey(agent, thread));
      await Promise.all([store.askModels(agent), ...lanes.map((thread) => store.askModels(agent, thread))]);
    },

    /** Asks which models an agent's CLI offers (a new lane's sign-in, or `thread`'s own). The last list stays until the
     *  answer, and when the CLI couldn't be asked this time; an older engine is never asked. */
    async askModels(agent: string, thread?: string) {
      const key = modelsKey(agent, thread);
      if (!ports.listModels || state.engine.features?.agentModels !== "available" || modelsAsking.has(key)) return;
      const asked = {};
      modelsAsking.set(key, asked);
      let answer: OfferedModels | null = null;
      try {
        answer = parseOffered(await ports.listModels(agent, thread ?? null));
      } catch {
        // The menu keeps what it has.
      }
      // Its sign-ins changed meanwhile: this answer may be another account's, and the menu has asked again.
      if (modelsAsking.get(key) !== asked) return;
      modelsAsking.delete(key);
      answer ??= { state: "unavailable", models: [] };
      if (answer.state !== "unavailable" || !state.agentModels[key]) keepModels({ ...state.agentModels, [key]: answer });
    },

    /** A lane's model and options, from its next turn (the engine checks them against the lane's agent). The lane shows
     *  the new choice at once and goes back to the old one when the engine refuses it. */
    async configureLane(thread: string, choice: LaneChoice): Promise<boolean> {
      if (!ports.configure) return false;
      const before = state.threads[thread]?.choice ?? DEFAULT_CHOICE;
      updateThread(thread, (t) => ({ ...t, choice }));
      try {
        const answer = await ports.configure(thread, choice.model, optionsParam(choice));
        const raw = (answer ?? {}) as Record<string, unknown>;
        updateThread(thread, (t) => ({ ...t, choice: parseChoice(raw.model, raw) }));
        return true;
      } catch (error) {
        updateThread(thread, (t) => notice({ ...t, choice: before }, "failed", failureOf(error).message, ports.now()));
        return false;
      }
    },

    /** Reads the person's sign-ins per agent. */
    async refreshProfiles() {
      if (!ports.profiles) return;
      try {
        set({ profiles: parseProfiles(await ports.profiles.list()) });
      } catch (error) {
        set({ profiles: null, profileProblem: failureOf(error).message });
      }
    },

    /** Checks whether `gh` is installed and signed in (zero tokens; used by Getting started). */
    async refreshGitHubReady() {
      if (!ports.github || state.engine.features?.publish === "platform") return;
      try {
        await ports.github.ready();
        set({ githubReady: "ready" });
      } catch (error) {
        const reason = failureOf(error).reason;
        set({ githubReady: reason === "ghSignedOut" ? "signedOut" : "missing" });
      }
    },

    /** Opens Terminal with the fixed `gh` install or sign-in command and updates readiness. */
    async recoverGitHub(action: "installCli" | "signIn") {
      if (!ports.diagnostics) return;
      try {
        const status = await ports.diagnostics.githubRecover(action);
        if (status === "ready" || status === "signedOut" || status === "missing") set({ githubReady: status });
      } catch (error) {
        set({ banner: failureOf(error).message });
      }
    },

    /** Opens a new GitHub issue on Vixentio/vix-code with app, engine and macOS versions filled in. */
    async openFeedback(): Promise<string | null> {
      if (!ports.diagnostics) return "Send feedback isn’t available in this build.";
      try {
        await ports.diagnostics.openFeedback();
        return null;
      } catch (error) {
        const message = failureOf(error).message;
        set({ banner: message });
        return message;
      }
    },

    /** Reads the content-free diagnostics text so the person can inspect it before saving. */
    async previewDiagnostics(): Promise<{ ok: true; text: string } | { ok: false; message: string }> {
      if (!ports.diagnostics) return { ok: false, message: "Diagnostics aren’t available in this build." };
      try {
        return { ok: true, text: await ports.diagnostics.preview() };
      } catch (error) {
        return { ok: false, message: failureOf(error).message };
      }
    },

    /** Saves the content-free diagnostics report through the native Save dialog. */
    async exportDiagnostics(): Promise<{ ok: true; saved: boolean } | { ok: false; message: string }> {
      if (!ports.diagnostics) return { ok: false, message: "Diagnostics aren’t available in this build." };
      try {
        const saved = await ports.diagnostics.exportFile();
        return { ok: true, saved };
      } catch (error) {
        const message = failureOf(error).message;
        set({ banner: message });
        return { ok: false, message };
      }
    },

    /** Export your data: every request with its whole conversation, goals, bots and saved commands, in a new folder where
     *  the person says. The folder's name, null when they cancelled; `unread`: lanes whose older messages couldn't be read. */
    async exportEverything(kept: { commands: readonly SavedCommand[]; presets: readonly AgentPreset[] }, progress: (done: number, total: number) => void):
      Promise<{ ok: true; folder: string | null; unread: number } | { ok: false; message: string }> {
      if (!ports.diagnostics) return { ok: false, message: "Export isn’t available in this build." };
      try {
        const at = ports.now();
        const local = new Date(at);
        const day = [local.getFullYear(), local.getMonth() + 1, local.getDate()].map((part) => String(part).padStart(2, "0")).join("-");
        const folder = await ports.diagnostics.exportBegin(day);
        if (!folder) return { ok: true, folder: null, unread: 0 };
        if (state.localBots.loadedAt === null) await localBots.load();
        const { requests, goals, localBots: bots } = state;
        const list = Object.values(requests).sort((a, b) => a.createdAt - b.createdAt);
        let unread = 0;
        for (const [index, request] of list.entries()) {
          progress(index, list.length);
          const items: Record<string, Awaited<ReturnType<typeof wholeHistory>> | null> = {};
          for (const { thread, threadId } of request.lanes) {
            if (!thread?.earlier) continue;
            items[threadId] = await wholeHistory(ports, thread, 5_000).catch(() => null);
            if (!items[threadId]) unread += 1;
          }
          await ports.diagnostics.exportWrite(requestFile(request, index), requestText(request, items));
        }
        for (const file of exportIndex({ at, requests: list, goals: forFile(goals.list, store.goals.team.kept, goals.team.reads), bots: bots.loadedAt === null ? null : bots.list, lessons: state.lessons.kept, ...kept })) {
          await ports.diagnostics.exportWrite(file.name, file.text);
        }
        return { ok: true, folder, unread };
      } catch (error) {
        return { ok: false, message: failureOf(error).message };
      }
    },

    /** Adds an agent of the person's own, or removes one, and asks the engine for its list again. null when it's done, else
     *  the engine's sentence. */
    async changeOwnAgents(change: { name: string; argv: string[] } | { remove: string }): Promise<string | null> {
      if (!ports.ownAgents) return "Update the engine to add an agent of your own.";
      try {
        await ("remove" in change ? ports.ownAgents.remove(change.remove) : ports.ownAgents.add(change.name, change.argv));
      } catch (error) {
        return failureOf(error).message;
      }
      await Promise.all([store.refreshAgents(true), store.refreshProfiles()]);
      return null;
    },

    /** Adds, removes or reorders an agent's sign-ins; the engine answers that agent's list. */
    async changeProfiles(agent: string, change: { add: string; provider?: CloudNames } | { add: string; gateway: GatewayNames; token: string } | { renew: string; token: string } | { remove: string } | { order: string[] } | { check: string }): Promise<boolean> {
      if (!ports.profiles) return false;
      try {
        const answer = "gateway" in change ? await ports.profiles.addGateway?.(change.add, change.gateway, change.token)
          : "renew" in change ? await ports.profiles.gatewayToken?.(change.renew, change.token)
          : "add" in change ? await ports.profiles.add(agent, change.add, change.provider)
          : "check" in change ? await ports.profiles.check?.(change.check)
          : "remove" in change ? await ports.profiles.remove(agent, change.remove)
            : await ports.profiles.order(agent, change.order);
        const updated = parseAgentProfiles(answer);
        if (updated) {
          // Another sign-in's list isn't this one's.
          const others = (key: string) => key.split(" ")[0] !== agent;
          for (const key of [...modelsAsking.keys()]) if (!others(key)) modelsAsking.delete(key);
          keepModels(Object.fromEntries(Object.entries(state.agentModels).filter(([key]) => others(key))));
        }
        if (updated) set({ profiles: [...(state.profiles ?? []).filter((item) => item.agent !== agent), updated], profileProblem: null });
        return true;
      } catch (error) {
        set({ profileProblem: failureOf(error).message });
        return false;
      }
    },

    /** Resume a lane stopped on its agent's usage limit at the time the agent said it resets (a minute after), while
     *  Vix Code is open; null cancels. The engine starts again from the first signed-in profile. */
    resumeAtReset(thread: string, at: number | null) {
      const timer = resumeTimers.get(thread);
      if (timer) clearTimeout(timer);
      resumeTimers.delete(thread);
      const { [thread]: _old, ...rest } = state.resumeAt;
      if (at === null) {
        set({ resumeAt: rest });
        return;
      }
      set({ resumeAt: { ...rest, [thread]: at } });
      resumeTimers.set(thread, setTimeout(() => {
        resumeTimers.delete(thread);
        const { [thread]: _done, ...left } = state.resumeAt;
        set({ resumeAt: left });
        if (usageLimitReset(state.threads[thread]?.task) !== undefined) void store.resume(thread);
      }, resumeDelay(at, ports.now())));
    },

    /** A planned row's agent, before Approve. */
    chooseLaneAgent(id: string, slug: string, choice: LaneAgentChoice) {
      const request = state.requests[id];
      if (!request) return;
      const next = chooseLaneAgent(request, slug, choice, ports.now());
      if (next !== request) save(next);
    },

    clearCloudApprovalError(id: string) {
      const request = state.requests[id];
      if (request?.cloudApprovalError) save({ ...request, cloudApprovalError: null });
    },

    async queueCloudPlan(
      work: string,
      agents: readonly (string | QueuedAgentInput)[],
      options: Pick<CloudOptions, "cap" | "model">,
      planRevision?: number | null,
    ): Promise<{ queue: CloudPlanQueue | null; error: string | null }> {
      if (!state.account?.signedIn || !ports.sharing) return { queue: null, error: "Sign in to use Cloud." };
      const problem = optionProblem(options);
      if (problem) return { queue: null, error: problem };
      try {
        const queue = await queuePlanAgents(ports.sharing, work, agents, options, planRevision);
        const request = state.requests[work.toLowerCase()];
        if (request) {
          for (const lane of request.lanes) {
            if (lane.thread?.cloud) void watches.get(lane.threadId)?.refresh();
          }
        }
        return { queue, error: null };
      } catch (error) {
        return { queue: null, error: cloudWords(error) };
      }
    },

    answerCloud(thread: string, question: string, answer: CloudAnswer, note?: string) {
      return cloudAction(thread, (controller) => controller.answer(question, answer, note));
    },

    decide(thread: string, instruction: string, accept: boolean, revision?: number) {
      return cloudAction(thread, (controller) => controller.decide(instruction, accept, revision));
    },

    async loadWork() {
      await workWatch?.refresh();
    },

    /** Asks the core before a request in Never ask is sent; false when the person declined. */
    confirmMode(project: Project, mode: ModeID, agent?: string | null, team = false) {
      return modeAllowed(project.id, mode, agent, team);
    },

    /** Reads the Never ask default from Rust; a core without it leaves it off. */
    async loadRunWithoutAsking() {
      if (!ports.runWithoutAsking) return;
      try {
        set({ runWithoutAsking: parseRunWithoutAsking(await ports.runWithoutAsking.state()) });
      } catch {
        set({ runWithoutAsking: RUN_WITHOUT_ASKING_OFF });
      }
    },

    /** Turns the Never ask default on (Rust asks natively first) or off. A declined dialog changes nothing and says nothing;
     *  any other failure is the answer. */
    async setRunWithoutAsking(on: boolean): Promise<string | null> {
      if (!ports.runWithoutAsking) return null;
      try {
        set({ runWithoutAsking: parseRunWithoutAsking(await ports.runWithoutAsking.set(on)) });
        return null;
      } catch (error) {
        const failure = failureOf(error);
        return failure.reason === "declined" ? null : failure.message;
      }
    },

    /** A project's or an agent's own default for new requests ("follow": the switch). */
    async setRunOverride(target: { project: string } | { agent: string }, value: OverrideChoice): Promise<string | null> {
      if (!ports.runWithoutAsking) return null;
      try {
        set({ runWithoutAsking: parseRunWithoutAsking(await ports.runWithoutAsking.override(target, value)) });
        return null;
      } catch (error) {
        const failure = failureOf(error);
        return failure.reason === "declined" ? null : failure.message;
      }
    },

    async openCopy(thread: string, target: import("./ipc.ts").CopyTarget) {
      if (!ports.openCopy) return;
      try {
        const message = await ports.openCopy(thread, target);
        if (message) set({ banner: message });
      } catch (error) {
        set({ banner: failureOf(error).message });
      }
    },

    /** Direct local execution (also used by the single-thread preview). */
    async startThread(project: Project, instruction: string, mode: ModeID, choice?: LaneAgentChoice, attachments?: Attachment[]): Promise<string> {
      const request = create(project, instruction, mode, true, choice, attachments);
      await runSingle(request);
      return request.id;
    },

    async startRequest(project: Project, instruction: string, mode: ModeID, share = true, choice?: LaneAgentChoice, attachments?: Attachment[], startPoint?: StartPoint,
      from?: StartFrom, name?: string): Promise<string> {
      // A cloud result's change is in one copy, for one agent of the person's own: no planner, no team.
      const change = startPoint?.kind === "change";
      const request = begin(project, instruction, mode, share && !change, choice, attachments, startPoint, from, name);
      if (change) await runSingle(request);
      else await askPlanner(request);
      return request.id;
    },

    /** One agent whose copy starts with the person's changes to these files. It stays theirs: no team, and no planner. */
    async startWithChanges(project: Project, instruction: string, mode: ModeID, changes: readonly string[], choice?: LaneAgentChoice, name?: string): Promise<string> {
      const request = create(project, instruction, mode, false, choice, undefined, undefined, undefined, undefined, name);
      set({ requestPrefill: null });
      await runSingle({ ...request, changes: [...changes] });
      return request.id;
    },

    /** One change across repositories (model/across.ts): the project New request is in and up to three more, each a
     *  request of its own, started with that project's own mode, team and rules. Null, and nothing starts, unless each
     *  project is one the person chose here. The issue, the goal and the start point are the first project's. */
    async startAcross(project: Project, instruction: string, mode: ModeID, also: { project: Project; asked: string; mode: ModeID }[], choice?: LaneAgentChoice,
      attachments?: Attachment[], startPoint?: StartPoint, from?: StartFrom, name?: string): Promise<string | null> {
      if (!canCross([project.id, ...also.map((each) => each.project.id)], state.projects)) return null;
      const first = begin(project, instruction, mode, true, choice, attachments, startPoint, from, name);
      const rest = also.map((each) => create(each.project, partWords(instruction, each.project.name, each.asked), each.mode, true, choice, attachments,
        undefined, undefined, undefined, name, true));
      const parts = [first, ...rest].map((request, index) => {
        const asked = index ? also[index - 1]!.asked.trim().slice(0, ASKED_LIMIT) : "";
        return { request: request.id, projectId: request.projectId, projectName: request.projectName, ...(asked ? { asked } : {}) };
      });
      const started = [first, ...rest].map((request) => ({ ...request, across: { parts } }));
      for (const request of started) save(request);
      await Promise.all(started.map(askPlanner));
      return first.id;
    },

    /** One plan across repositories (model/acrossPlan.ts): the project New request is in and up to three more, read by one
     *  planner on this computer. Nothing starts until the person approves its parts. */
    async startAcrossPlan(project: Project, instruction: string, mode: ModeID, also: { project: Project; asked: string; mode: ModeID }[], choice?: LaneAgentChoice,
      from?: StartFrom, name?: string): Promise<string | null> {
      if (!ports.acrossPlan || !planAcrossHere(state) || !instruction.trim() || !canCross([project.id, ...also.map((each) => each.project.id)], state.projects)) return null;
      const words = also.reduce((all, each) => partWords(all, each.project.name, each.asked), instruction);
      const request = begin(project, words, mode, false, choice, undefined, undefined, from, name);
      await acrossPlans.start(request, [{ project, mode }, ...also].map((each) => ({ id: each.project.id, name: each.project.name, mode: each.mode })));
      return request.id;
    },

    /** The person's changes to a plan across repositories, and trying one again. */
    acrossPlans: { edit: acrossPlans.edit, drop: acrossPlans.drop, retry: acrossPlans.retry },

    /** Race (gap 4.7): the same words on 2 to 4 lanes at once, each in its own copy, without the planner. Races stay on
     *  this computer (never shared with a team), so nothing waits on a server before they start. */
    async startRace(project: Project, instruction: string, mode: ModeID, choices: LaneAgentChoice[], attachments?: Attachment[], startPoint?: StartPoint,
      from?: StartFrom, name?: string): Promise<string | null> {
      const count = raceCount(choices.length);
      // New request asked for Never ask’s native yes for each agent before this (as it does before startRequest).
      if (count === null || !instruction.trim()) return null;
      const request = create(project, instruction, mode, false, undefined, attachments, startPoint, from?.issue, from?.goal, name);
      if (from?.assign && from.issue?.source === "github" && ports.issues) {
        const number = from.issue.number;
        void ports.issues.assign(project.id, number).catch(() => set({ banner: `Couldn’t assign you to #${number}. The race started anyway.` }));
      }
      const lanes = raceLanes(request.instruction, choices, () => ports.newID());
      await launch({ ...request, phase: "active", race: { lanes: count }, lanes, followed: lanes[0]!.threadId });
      return request.id;
    },

    /** Coordinate (gap 4.2, 4.3): a Claude Code run that starts, follows and steers lanes of this request. No planner
     *  is asked. In a matched team project it's the team's request like any other, once the engine takes a team for one
     *  (`teamContextV1`); else it stays on this computer. New request asked for Never ask’s native yes before this; Rust asks again if it wasn't remembered. */
    async startCoordinator(project: Project, instruction: string, mode: ModeID, choice: CoordinatorChoice,
      from?: StartFrom, name?: string): Promise<string | null> {
      const port = ports.coordinator;
      if (!port || !instruction.trim() || state.engine.features?.coordinate !== "available") return null;
      const request = create(project, instruction, mode, state.engine.features?.teamContext === "available", undefined, undefined, undefined, from?.issue, from?.goal, name);
      if (from?.assign && from.issue?.source === "github" && ports.issues) {
        const number = from.issue.number;
        void ports.issues.assign(project.id, number).catch(() => set({ banner: `Couldn’t assign you to #${number}. The coordinator started anyway.` }));
      }
      const coordinator = newCoordinator(ports.newID(), choice, ports.now());
      save({ ...request, phase: "active", coordinator });
      // The project file as it is now: its lanes start with it when the person trusted it (Rust checks the digest
      // against its own approval), and their environments are configured from it. Never a prompt here: an untrusted
      // file's dev server asks for trust when the person starts it.
      let inspection: Inspection | undefined;
      if (ports.environments) {
        try { inspection = await ports.environments.inspect(project.id); } catch { inspection = undefined; }
      }
      if (inspection) coordinatorInspections.set(coordinator.id, inspection);
      const digest = inspection?.trusted ? inspection.file?.sha256 : undefined;
      // Its lanes all run here; what the person wrote about their computers is context, and changes nothing it may do.
      // A team reads what its lanes were asked, so a request it sees never carries those private notes.
      const team = coordinatorTeam(request, coordinator.limits.lanes);
      const words = withContext(request.instruction, contextOf(request));
      const told = team ? words : withContext(words, coordinatorNotes(state.computerNotes.notes, state.computerNotes.own));
      try {
        const answer = await port.start(coordinator.id, project.id, told.length <= COORDINATOR_WORDS ? told : words, mode, coordinator.model, coordinator.agents, coordinator.limits, digest,
          team);
        updateCoordinator(request.id, (current) => coordinatorStarted(current, answer, ports.now()));
      } catch (error) {
        coordinatorInspections.delete(coordinator.id);
        updateCoordinator(request.id, (current) => coordinatorRefused(current, failureOf(error), ports.now()));
      }
      return request.id;
    },

    /** Stop: the coordinator ends; with `lanes: "stop"` its running lanes stop too (their copies and changes stay). */
    async stopCoordinator(id: string, lanes: "keep" | "stop") {
      const coordinator = state.requests[id]?.coordinator;
      if (!coordinator || coordinator.state === "ended" || coordinator.stopping || !ports.coordinator) return;
      updateCoordinator(id, (current) => stopping(current, lanes));
      const all = state.requests[id]!.lanes;
      const working = lanes === "stop" ? all.filter((lane) => !lane.cloud && ["running", "needs-you"].includes(laneStage(lane, all))) : [];
      try {
        await ports.coordinator.stop(coordinator.id, lanes);
        // The engine ended them; each one's Stop also ends the dev server its agent started. Not one at work again: the
        // person has gone on with it meanwhile.
        const after = state.requests[id]?.lanes ?? [];
        for (const { threadId } of working) {
          const lane = after.find((each) => each.threadId === threadId);
          if (lane && laneStage(lane, after) !== "running") void ports.stop(threadId).catch(() => undefined);
        }
        updateCoordinator(id, (current) => stopAnswered(current, lanes, ports.now()));
      } catch (error) {
        const failure = failureOf(error);
        // The engine doesn't have it any more: it isn't running.
        if (failure.reason === "coordinatorNotFound") updateCoordinator(id, (current) => stopAnswered(current, lanes, ports.now()));
        else {
          updateCoordinator(id, stopFailed);
          set({ banner: failure.message });
        }
      }
    },

    /** Compare's pick: the winner goes on alone; each other lane is freed through the archive path, its changes saved as
     *  a patch. Answers what went wrong, or null; a lane that couldn't be freed keeps its copy and is still left out. */
    async pickRaceWinner(id: string, laneId: string): Promise<string | null> {
      const request = state.requests[id];
      const winner = request?.lanes.find((lane) => lane.id === laneId);
      if (!request || !racing(request) || !winner || !canWin(winner)) return "Choose an agent that finished with changes.";
      const others = request.lanes.filter((lane) => lane.id !== laneId && lane.started && lane.thread && !lane.gone && !lane.cloud);
      const working = others.filter((lane) => lane.thread && (isRunning(lane.thread) || lane.thread.creating)).map((lane) => lane.name);
      if (working.length) return `Stop ${working.join(", ")} first: an agent is still working.`;
      browsers.closeApps(others.map((lane) => lane.threadId));
      const archived: Record<string, ArchivedLane> = {};
      let problem: string | null = null;
      const kept = await keepUsage(others.map((lane) => lane.threadId));
      for (const lane of others) {
        if (state.environments.lanes[lane.threadId]?.state === "running") await environment.stop(lane.threadId);
        try {
          const answer = await ports.workspaces?.free(lane.threadId);
          archived[lane.threadId] = answer ? (answer.patch ? "patch" : "clean") : "kept";
          workspaces.wentAway(answer);
        } catch (error) {
          const failure = failureOf(error);
          if (failure.reason === "threadNotFound") archived[lane.threadId] = "none";
          else { archived[lane.threadId] = "kept"; problem ??= failure.message; }
        }
      }
      const current = state.requests[id];
      if (!current) return problem;
      const freed = (thread: string) => archived[thread] === "patch" || archived[thread] === "clean" || archived[thread] === "none";
      save({
        ...current,
        race: { ...(current.race ?? { lanes: current.lanes.length }), winner: laneId, decidedAt: ports.now(), archived },
        followed: winner.threadId,
        lanes: current.lanes.map((lane) => freed(lane.threadId)
          ? { ...lane, gone: "copy" as const, ...(kept[lane.threadId] ? { usage: kept[lane.threadId] } : {}) } : lane),
        updatedAt: ports.now(),
      });
      await store.review(id);
      return problem ? `${problem} Its copy is kept; it isn’t part of the pull request.` : null;
    },

    async retryPlan(id: string) {
      const request = state.requests[id];
      if ((request?.phase !== "failed" && request?.phase !== "cancelled") || request.cloud || request.acrossPlan) return;
      const next = { ...request, phase: "planning" as const, proposal: null, planError: null, herePlan: undefined, updatedAt: ports.now() };
      save(next);
      await askPlanner(next);
    },

    async clarify(id: string, answer: string, attachments?: Attachment[]) {
      const request = state.requests[id];
      if (request?.phase !== "unclear" || request.proposal?.status !== "unclear" || !answer.trim()) return;
      const files = [...(request.attachments ?? []), ...(attachments ?? [])];
      const next = { ...saidMore(request, answer.trim(), ports.now(), request.proposal.question), ...(files.length ? { attachments: files } : {}), phase: "planning" as const, proposal: null, herePlan: undefined, updatedAt: ports.now() };
      save(next);
      await askPlanner(next);
    },

    /** The person asks for a change to a plan of several agents that waits here: a new plan, which waits as well. */
    async revisePlan(id: string, words: string) {
      const request = state.requests[id];
      // A plan on its way to the cloud is approved: what starts there is that plan, not the next one.
      if (!request || state.startingCloud?.request === id || !canRevisePlan(request) || request.proposal?.status !== "planned" || !words.trim()) return;
      leaveCloudStart(id);
      const next = { ...saidMore(request, words.trim(), ports.now()), planBefore: planSoFar(request.proposal.agents),
        phase: "planning" as const, proposal: null, herePlan: undefined, cloudApprovalError: null, updatedAt: ports.now() };
      save(next);
      await askPlanner(next);
    },

    async approveRequest(id: string, localProject?: Project) {
      const request = state.requests[id];
      // One plan starts once: here, or in the cloud.
      if (request?.phase !== "awaitingApproval" || state.startingCloud?.request === id) return;
      if (request.acrossPlan) return acrossPlans.approve(id);
      if (request.mode === "bypassPermissions" && !(await bypassConfirmed(request, localProject))) return;
      planningWatches.get(id)?.dispose();
      planningWatches.delete(id);
      leaveCloudStart(id);
      const localBase: Request = {
        ...request,
        ...(localProject ? { projectId: localProject.id, projectName: localProject.name } : {}),
        cloud: undefined,
        cloudApprovalError: null,
      };
      // Agents can have joined since it was planned.
      if (tooMany(localBase)) return save(withPlanError(request, { reason: "local", message: FULL }, ports.now()));
      await launch(approvePlan(localBase, () => ports.newID(), ports.now()));
    },

    cancelRequest(id: string) {
      const request = state.requests[id];
      // On its way to the cloud it is approved: Stop all ends it once it's there.
      if (state.startingCloud?.request === id) return;
      if (request?.phase === "awaitingApproval" || request?.phase === "unclear" || request?.phase === "planning") {
        planningWatches.get(id)?.dispose();
        planningWatches.delete(id);
        leaveCloudStart(id);
        stopPlanning(request);
        save({ ...request, phase: "cancelled", cloudApprovalError: null, updatedAt: ports.now() });
        if (exchangeNow(request)) void apps.settled(id);
      }
    },

    /** One agent with the request as written: after planning failed, or without waiting for the plan. */
    async startOne(id: string, localProject?: Project) {
      const request = state.requests[id];
      // A plan across projects has no words for one agent in one of them.
      if (!request || request.acrossPlan || (request.phase !== "failed" && (request.phase !== "planning" || request.cloud))) return;
      if (request.mode === "bypassPermissions" && !(await bypassConfirmed(request, localProject))) return;
      stopPlanning(request);
      if (exchangeNow(request)) return oneGoesOn(request);
      await runSingle({ ...request, ...(localProject ? { projectId: localProject.id, projectName: localProject.name } : {}) });
    },

    /** Keep a lane's unsent composer text; an empty text drops it. */
    editDraft(id: string, thread: string, text: string) {
      const current = state.drafts[id] ?? {};
      if ((current[thread] ?? "") === text) return;
      const lanes = { ...current };
      if (text) lanes[thread] = text;
      else delete lanes[thread];
      set({ drafts: { ...state.drafts, [id]: lanes } });
    },

    follow(id: string, thread: string) {
      const request = state.requests[id];
      if (!request?.lanes.some((lane) => lane.threadId === thread)) return;
      const requests = { ...state.requests, [id]: { ...request, followed: thread } };
      const inReview = state.view.kind === "thread" && state.view.id === id && state.view.review;
      set({ requests, view: inReview ? state.view : { kind: "thread", id }, banner: null });
    },

    /** Search sessions: the window's lanes, what's on disk, and the sessions from outside Vix Code, in one list.
     *  `failed`: the lanes' earlier messages couldn't be read; `outsideFailed`: the outside sessions couldn't. */
    async searchSessions(query: string, filter: SearchFilter): Promise<{ hits: SessionHit[]; truncated: boolean; failed: boolean; outsideFailed: boolean }> {
      const words = searchWords(query);
      if (!words) return { hits: [], truncated: false, failed: false, outsideFailed: false };
      const since = sinceTime(filter.since, ports.now());
      const requests = () => requestsIn(Object.values(state.requests), filter);
      const threads = threadsIn(requests(), filter.agent);
      const everywhere = filter.scope === "all" && filter.agent === "any";
      const [disk, outside] = await Promise.all([
        !ports.searchHistory ? { results: [], truncated: false }
          : ports.searchHistory(words, { ...(everywhere ? {} : { threads: [...threads].slice(0, 5_000) }), ...(since ? { since } : {}) })
            .then((answer) => diskResults(answer, requests()), () => null),
        // A request has no outside sessions of its own.
        !ports.sessions || filter.scope === "request" ? { hits: [], truncated: false }
          : ports.sessions.search(words, { limit: SEARCH_LIMIT, ...(since ? { since } : {}), ...(filter.agent === "any" ? {} : { agent: filter.agent }),
            ...(filter.scope === "project" && filter.project ? { project: filter.project } : {}) }).then(outsideHits, () => null),
      ]);
      // The window's lanes are read last, so an answer that just arrived is in them.
      const now = requests();
      const loaded = searchLoaded(now, state.threads, words, SEARCH_LIMIT, { threads: threadsIn(now, filter.agent), ...(since ? { since } : {}) });
      const lanes = laneHits(mergeResults(loaded, disk?.results ?? [], 2 * SEARCH_LIMIT), now, state.threads, words, filter, since);
      const all = [...lanes, ...(outside?.hits ?? [])];
      return {
        hits: rankHits(all, SEARCH_LIMIT), failed: !disk, outsideFailed: !outside,
        truncated: !!disk?.truncated || !!outside?.truncated || loaded.length >= SEARCH_LIMIT || all.length > SEARCH_LIMIT,
      };
    },

    /** A page of an outside session's messages, from `from` or its last ones. Throws the core's failure. */
    async readSession(agent: AgentKind, session: string, from?: number, limit?: number): Promise<OutsidePage> {
      const page = outsidePage(await ports.sessions?.read(agent, session, from, limit));
      if (!page) throw { reason: "sessionNotFound", message: "That session isn't in the index any more." };
      return page;
    },

    /** New request with a short quote of an outside session: what was asked at its start, and what its agent said last. */
    async requestFromSession(session: OutsideSession): Promise<void> {
      const [start, end] = await Promise.all([store.readSession(session.agent, session.session, 0, 20).catch(() => null),
        store.readSession(session.agent, session.session, undefined, 20).catch(() => null)]);
      const text = requestFromSession(session, agentName(session.agent), start?.items.find((item) => item.you)?.text ?? null,
        end?.items.findLast((item) => !item.you)?.text ?? null);
      const project = state.projects.some((each) => each.id === session.project) ? session.project : null;
      set({ requestPrefill: { text, project, bot: "", suggestion: `session:${session.session}` } });
      display({ kind: "new" });
    },

    /** Opens a search result's lane and, for one still on disk, reads its earlier pages until the item is in
     *  the window (bounded). True when the item is there to be found. */
    async openChatResult(result: ChatResult): Promise<boolean> {
      if (!state.requests[result.requestId]) return false;
      store.openLane(result.requestId, result.threadId);
      const holds = () => state.threads[result.threadId]?.items.some((item) => item.kind + item.id === result.key) ?? false;
      for (let page = 0; page < 100 && !holds(); page += 1) {
        const before = state.threads[result.threadId]?.earlier ?? 0;
        if (!before || result.position === undefined || before <= result.position) break;
        await store.loadEarlier(result.threadId);
        if ((state.threads[result.threadId]?.earlier ?? 0) === before) break;
      }
      return holds();
    },

    /** Shows one of a request's agents, by lane or thread. */
    openLane(id: string, laneOrThreadId: string) {
      const request = state.requests[id];
      if (!request) return;
      const key = idOf(laneOrThreadId);
      const lane = request.lanes.find((candidate) => candidate.id === laneOrThreadId || candidate.threadId === key);
      if (!lane) return;
      const requests = { ...state.requests, [id]: { ...request, followed: lane.threadId } };
      set({ requests, view: { kind: "thread", id }, banner: null });
    },

    async resolveBaseConflict(id: string, threadId: string, action: "committed" | "cancel") {
      const request = state.requests[id];
      const target = request?.lanes.find((lane) => lane.threadId === threadId);
      if (!request || !target?.baseConflict || target.cancelled) return;
      const resolved = { ...target, baseConflict: undefined, cancelled: action === "cancel", committedOnly: action === "committed" };
      const lanes = request.lanes.map((lane) => lane === target ? resolved : lane);
      const next = { ...request, lanes, updatedAt: ports.now() };
      if (action !== "cancel") return launch(next);
      save(next);
      await apps.settled(id);
    },

    async stopAll(id: string) {
      let request = state.requests[id];
      if (!request || request.phase !== "active") return;
      // What the person wrote last isn't passed on any more.
      lookups.get(id)?.stop();
      // A coordinator would start or steer them again: it stops first, with its lanes.
      if (coordinatorActive(request)) {
        await store.stopCoordinator(id, "stop");
        request = state.requests[id];
        if (!request) return;
      }
      planWatches.get(id)?.dispose();
      planWatches.delete(id);
      environment.cancel(id);
      const hadQueuedCloud = Boolean(request.cloud?.work && request.lanes.some((lane) => !lane.started && !lane.cancelled && lane.cloud));
      const lanes = request.lanes.map((lane) => lane.started ? lane : { ...lane, baseConflict: undefined, cancelled: true });
      save({ ...request, lanes, updatedAt: ports.now() });
      const tasks: Promise<unknown>[] = lanes.map((lane) => {
        const stage = laneStage(lane, lanes);
        if ((stage === "running" || stage === "needs-you" || lane.thread?.again) && !lane.thread?.stopping) return store.stop(lane.threadId);
        return Promise.resolve();
      });
      if (hadQueuedCloud && request.cloud?.work && ports.sharing) {
        tasks.push(
          queuePlanAgents(ports.sharing, request.cloud.work, [], { cap: "", model: "" }).catch((error) => {
            set({ banner: cloudWords(error) });
          }),
        );
      }
      await Promise.all(tasks);
      // What waited for an agent that doesn't start any more goes on or says so. Nothing new begins after Stop all.
      void apps.settled(id);
      if (making(state.requests[id]?.finish)) await apps.stop(id);
    },

    notification(method: string, params: Record<string, unknown>) {
      if (method === "host.willSleep") return moving.open();
      if (method === "coordinator.activity") {
        const coordinator = idOf(params.coordinator);
        if (params.kind === "writing") return replies.write(coordinator, agentWords(params.text));
        if (params.kind === "message" || params.kind === "end") replies.end(coordinator);
        return coordinatorActivity(params);
      }
      if (method === "plan.hereActivity") {
        const plan = idOf(params.plan);
        if (params.kind === "writing") return replies.write(plan, agentWords(params.text));
        if (params.kind === "message") {
          replies.end(plan);
          return herePlanSaid(plan, { text: agentWords(params.text) });
        }
        return params.kind === "progress" ? herePlanSaid(plan, { reads: true }) : undefined;
      }
      if (method === "plan.acrossActivity") return acrossPlans.notification(params);
      if (method === "thread.laneMessage") return laneMessages.notification(params);
      if (method.startsWith("host.")) return hosting.notification(method, params);
      if (method.startsWith("bots.")) return localBots.notification(method, params);
      const now = ports.now();
      if (method === "thread.startProgress") {
        // Where a start is (`startProgressV1`): only a lane still being made shows it.
        const id = typeof params.thread === "string" ? params.thread : "";
        const step = startStepOf(params.step);
        if (step && state.threads[id]?.creating) updateThread(id, (t) => t.creating ? { ...t, creating: { ...t.creating, step } } : t);
        return;
      }
      if (method === "thread.questionResolved") {
        for (const id of owners.keys()) if (!state.threads[id]?.cloud) updateThread(id, (thread) => apply(thread, method, params, now));
        return;
      }
      const id = idOf(params.thread);
      if (state.threads[id]?.cloud) return;
      // A teammate's words can put an agent of a removed project to work again (one shared with a team), where nobody here
      // would see it or answer what it asks.
      if ((method === "thread.question" || (method === "thread.task" && !ENDED.has(String(params.status)))) && !owners.has(id) && state.removedRequests.some(({ lanes }) => lanes.some(({ threadId }) => threadId === id))) {
        void ports.stop(id).catch(() => undefined);
        return;
      }
      if (method === "thread.team") {
        const owner = owners.get(id);
        const request = owner ? state.requests[owner] : undefined;
        const team = request?.localTeam;
        if (!request || !team || team.status === "refused") return;
        const { kind, text } = params;
        if (kind === "shared" || kind === "refused") {
          if (team.status !== "pending") return;
          save({ ...request, localTeam: kind === "refused" ? { ...team, status: kind, reason: teamRefusal(params.reason) } : { ...team, status: kind } });
          if (kind === "shared") void store.loadWork();
        } else if ((kind === "answer" || kind === "steer") && typeof text === "string" && text.trim()) {
          const label = kind === "answer" ? "Team answer" : "Team guidance";
          updateThread(id, thread => notice(thread, "info", `${label} · ${text.slice(0, 4000)}`, now, params.at));
        } else if (kind === "context") {
          const line = contextLine(params);
          if (line) updateThread(id, (thread) => notice(thread, "info", line, now, params.at));
        } else if (kind === "memoryPass") {
          updateThread(id, ({ memoryPass: _, ...thread }) => params.state === "started" ? { ...thread, memoryPass: true }
            : notice(thread, "info", passLine(params), now, params.at));
        }
        return;
      }
      if (method === "request.checks") return apps.checks(params);
      if (method === "environment.state") {
        if (apps.owns(id)) {
          environment.notification(id, params);
          void apps.moved(id);
        } else if (owners.has(id)) {
          environment.notification(id, params);
          const ran = params.state === "running" && state.requests[owners.get(id)!];
          if (ran && !ran.app) save({ ...ran, app: true });
        }
        return;
      }
      if (method === "thread.summary") {
        if (owners.has(id)) summaries.notification(id, params);
        return;
      }
      if (method === "thread.sideActivity") {
        if (!owners.has(id)) return;
        const side = idOf(params.side);
        if (params.kind === "writing") return replies.write(side, agentWords(params.text));
        replies.end(side);
        laneControls.notification(params);
        return;
      }
      if (method === "thread.reviewActivity") {
        if (!owners.has(id)) return;
        const before = state.aiReviews[id];
        aiReviews.notification(params);
        // A review or walkthrough that just ended with a reported cost: kept with the lane, for Usage and the status
        // bar's Used.
        const after = state.aiReviews[id];
        const explained = walkthroughs.notification(params);
        const costUSD = after !== before && reviewInFlight(before) && after && !reviewInFlight(after) ? after.usage?.costUSD : explained;
        if (costUSD != null) {
          const request = state.requests[owners.get(id)!];
          if (request) {
            save({ ...request, lanes: request.lanes.map((lane) => lane.threadId !== id ? lane
              : { ...lane, reviewCosts: [...(lane.reviewCosts ?? []), { at: now, costUSD, ...(explained != null ? { what: "walkthrough" as const } : {}) }].slice(-REVIEW_COSTS_KEPT) }) });
          }
        }
        return;
      }
      if (method === "thread.checkpoints" && owners.has(id)) {
        checkpointing.notification(id, params);
        void tries.settled(owners.get(id)!);
      }
      if (method === "thread.writing") {
        // Words that come after its turn ended belong to nothing that is still being written.
        if (state.threads[id] && !ENDED.has(String(state.threads[id].task?.status))) replies.write(id, agentWords(params.text));
        return;
      }
      if (method === "thread.task" && owners.has(id)) laneControls.taskChanged(id);
      // A turn that ended in the middle of a message keeps what was already read of it.
      if (method === "thread.failed" || (method === "thread.task" && ENDED.has(String(params.status)))) {
        const left = replies.end(id);
        if (left) {
          updateThread(id, (thread) => apply(thread, "thread.activity", { kind: "narration", text: left, at: params.at }, now));
          const kept = state.threads[id]?.items.at(-1);
          if (kept?.kind === "agent") replies.read(kept.id, id);
        }
      }
      const previousStatus = state.threads[id]?.task?.status;
      const before = state.threads[id];
      const owner = owners.get(id);
      let sent: boolean | undefined;
      asOne(() => {
        updateThread(id, (thread) => apply(thread, method, params, now));
        // The failure it is being taken up from, told once more: not yet the new run's.
        if (before?.again && resuming.get(id) === "wanted" && method === "thread.task" && params.status === "failed") updateThread(id, (thread) => ({ ...thread, again: true }));
        const broke = method === "thread.task" && previousStatus !== "failed" && !before?.stopping && owner && ports.resume && laneFeature(state.engine, "retryFailed") && state.requests[owner]!.lanes.find((lane) => lane.threadId === id);
        if (broke && !broke.leftOut && !state.requests[owner]!.archived && !coordinatorActive(state.requests[owner]!) && triesAgain(broke)) {
          updateThread(id, (thread) => ({ ...notice(thread, "info", (thread.task!.failure!.code === "maxTurns" ? "It wasn’t done when its turns ran out, so it goes on from there once more." : `The agent broke off, so Vix Code is trying it once more. ${thread.task!.failure!.message}`.trim()), now), again: true }));
          save({ ...state.requests[owner]!, lanes: state.requests[owner]!.lanes.map((lane) => (lane.threadId === id ? { ...lane, retried: true } : lane)) });
          void tryOnceMore(id);
        }
        if (method === "thread.task") planLeft(id);
        if (method === "thread.activity" && params.kind === "narration" && replies.end(id)) {
          const whole = state.threads[id]?.items.at(-1);
          if (whole?.kind === "agent") replies.read(whole.id, id);
        }
        sent = queueing.turn(id, before);
        if (method === "thread.task" && changeDiffers(before?.task, state.threads[id]?.task)) changeMoved(id);
        if (owner && !sent) void bases.settled(owner);
        if (owner && method === "thread.task") void tries.settled(owner);
        // An agent's turn began or ended. Its numbers alone change when the person takes something back: nothing runs for that.
        // One that was just sent the person's next message isn't done: nothing is made of its work, and nobody starts on it.
        if (owner && !sent && (method === "thread.failed" || (method === "thread.task" && previousStatus !== params.status))) void apps.settled(owner);
        // What a turn changed is counted after it ended (model/exchange.ts `changedFor`).
        if (owner && method === "thread.checkpoints" && (state.requests[owner]!.exchanges || settling(state.requests[owner]!))) void apps.settled(owner);
      });
      const request = owner && state.requests[owner];
      if (request && request.localTeam?.status === "shared" && (method === "thread.failed" ||
        (method === "thread.task" && previousStatus !== params.status &&
          ["needsReview", "complete", "failed", "stopped"].includes(String(params.status))))) {
        void store.loadWork();
      }
      if (request && !sent && method === "thread.task" && (params.status === "needsReview" || params.status === "complete") &&
        params.state !== "interrupted" && params.state !== "cancelled") {
        void launch(request);
      }
    },

    async answer(question: string, answer: "allowOnce" | "alwaysAllow" | "deny") {
      try {
        await ports.answer(question, answer);
      } catch (error) {
        set({ banner: failureOf(error).message });
      }
    },

    /** Approves the plan the person read, with their answers to its questions; one that changed meanwhile isn't. */
    async approvePlan(thread: string, answers: { question: string; answer: string }[] = []) {
      if (approving.has(thread)) return;
      approving.add(thread);
      const plan = state.threads[thread]?.task?.plan?.id;
      const given = answers.map(({ question, answer }) => ({ question, answer: answer.trim() })).filter(({ answer }) => answer);
      // The engine answers only at the task's next stop, long after the agent went on.
      approved.add(thread);
      try {
        await ports.approvePlan(thread, { ...(plan ? { plan } : {}), ...(given.length ? { answers: given } : {}) });
        planLeft(thread);
      } catch (error) {
        approved.delete(thread);
        updateThread(thread, (t) => failureOf(error).reason === "planChanged"
          ? notice(t, "info", "The plan changed before you approved it, so nothing started. This is the new one.", ports.now()) : refusedTurn(t, error));
      } finally {
        approving.delete(thread);
      }
    },

    queue: queueing,

    /** Comments on diff lines went to their lane's agent, or into its queue: they stay on their lines (model/diffNotes.ts). */
    commented(thread: string, drafts: readonly DraftComment[]) {
      const project = state.threads[thread]?.projectId || null;
      setDiffNotes(addNotes(state.diffComments, thread, drafts.map((draft) => noteOf(draft, ports.newID(), project, ports.now()))));
    },
    resolveDiffComment: (thread: string, id: string, resolved: boolean) => setDiffNotes(resolveNote(state.diffComments, thread, id, resolved)),

    /** `e` on Needs you: this item leaves the list for the session. */
    markDone(id: string) {
      if (!state.inboxDone.includes(id)) set({ inboxDone: [...state.inboxDone, id] });
    },

    /** Fork from here (a turn's menu) or Continue with another agent (the lane's menu, from where the lane is). */
    openFork(request: string, thread: string, turn: number | null, reassign = false) {
      const source = state.requests[request];
      const lane = source?.lanes.find((item) => item.threadId === thread);
      if (!source || !lane?.thread || source.cloud || lane.cloud || lane.thread.cloud) return;
      const agent = laneAgent(lane);
      set({ forking: {
        request, source: thread, turn, reassign, agent, model: lane.thread.task?.model ?? lane.model ?? "", mode: source.mode,
        message: reassign ? CONTINUE_MESSAGE : "", busy: false, error: null,
      } });
    },

    editFork(change: Partial<Pick<ForkSheet, "agent" | "model" | "mode" | "message">>) {
      if (state.forking && !state.forking.busy) set({ forking: { ...state.forking, ...change, error: null } });
    },

    cancelFork() {
      if (!state.forking?.busy) set({ forking: null });
    },

    /**
     * The fork, then its first message (a fork starts with it), then the new request on screen with where it came
     * from. A first message that doesn't go leaves the request waiting, with the message back in its composer.
     */
    async confirmFork(): Promise<string | null> {
      const sheet = state.forking;
      const message = sheet?.message.trim() ?? "";
      if (!sheet || sheet.busy || !message || !ports.lanes) return null;
      const source = state.requests[sheet.request];
      const lane = source?.lanes.find((item) => item.threadId === sheet.source);
      if (!source || !lane?.thread) return null;
      const sourceAgent = laneAgent(lane);
      const sourceModel = lane.thread.task?.model ?? lane.model ?? null;
      set({ forking: { ...sheet, busy: true, error: null } });
      let result: ReturnType<typeof parseForkResult>;
      try {
        result = parseForkResult(await ports.lanes.fork(
          sheet.source, sheet.turn, sheet.agent !== sourceAgent ? sheet.agent : null,
          forkModel({ agent: sourceAgent, model: sourceModel }, sheet.agent, sheet.model), sheet.mode !== source.mode ? sheet.mode : null,
        ));
        if (!result) throw { reason: "engineError", message: "The engine’s answer about the new agent couldn’t be read." } satisfies Failure;
      } catch (error) {
        const failure = failureOf(error);
        if (state.forking) set({ forking: { ...state.forking, busy: false, error: forkRefusalWords(failure, sheet.agent) } });
        return null;
      }
      const now = ports.now();
      const agent = result.agent ?? sheet.agent;
      const model = startModel(agent, sheet.model);
      // The source's own words for the line back; the new request is named by its first message, unless that is only
      // the default "Continue from here." (then it's the source's title and the agent that took it over).
      const sourceTitle = (source.title || source.instruction).split(/\r?\n/u).find((line) => line.trim())?.trim().slice(0, 400) ?? "";
      const title = message === CONTINUE_MESSAGE ? `${requestTitle(source)} · ${agentName(agent, state.agents)}` : "";
      const forkedFrom: ForkedFrom = { thread: sheet.source, turn: result.forkedFrom.turn, title: sourceTitle };
      const request: Request = {
        ...newRequest(result.thread, source.projectId, source.projectName, message, now, sheet.mode),
        title, phase: "active", followed: result.thread, forkedFrom,
        ...(agent !== DEFAULT_AGENT ? { agent } : {}), ...(model ? { model } : {}),
      };
      const thread: Thread = { ...newThread(result.thread, source.projectId, source.projectName, message, now, agent), forkWaiting: true,
        ...copyBranch(result.branch) };
      request.lanes = [{
        id: "main", threadId: result.thread, name: agentVoice(agent, state.agents), responsibility: "implement", writes: true, brief: message,
        dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, ...(agent !== DEFAULT_AGENT ? { agent } : {}),
        ...(model ? { model } : {}), thread,
      }];
      save(request);
      set({ order: [request.id, ...state.order.filter((id) => id !== request.id)], view: { kind: "thread", id: request.id }, forking: null });
      try {
        await ports.steer(result.thread, message);
      } catch (error) {
        updateThread(result.thread, (t) => notice(t, "failed", `${failureOf(error).message} Your first message is in the composer to send again.`, ports.now()));
        store.editDraft(request.id, result.thread, message);
      }
      return request.id;
    },

    /** The person writes more, whoever it is for: a question that is still looked up goes on first. */
    async writesMore(id: string): Promise<void> {
      if (lookups.has(id)) await lookedUp(id);
    },
    /** The person's own words to one agent. */
    async say(thread: string, text: string, attachments?: Attachment[]): Promise<boolean> {
      const owner = owners.get(thread);
      if (owner) await store.writesMore(owner);
      return store.steer(thread, text, attachments);
    },

    /** `from`: a coordinator's queued words, sent by the lane's queue (model/coordinator.ts), shown as from it. `queued`: it
     *  waited for the agent's turn to end, so it belongs to what the agent was at. */
    async steer(thread: string, text: string, attachments?: Attachment[], from?: Sender, queued = false): Promise<boolean> {
      const attached = attachments?.length ? attachments : undefined;
      const cloud = state.threads[thread]?.cloud;
      if (cloud) {
        // A cloud lane's guidance takes pictures only, up to four: they upload first, then go with the words.
        if (attached) {
          const refused = pictureRefusal(attached) ?? (ports.pictures ? null : PICTURE_WORDS.unreadable);
          if (refused) {
            updateThread(thread, (t) => ({ ...t, cloudError: refused }));
            return false;
          }
          return cloudAction(thread, async (controller) => {
            const sent = await controller.propose(text.trim(), await picturesFor(cloud.work, attached)());
            if (sent.firstOnly) updateThread(thread, (t) => notice(t, "info", PICTURE_WORDS.firstOnly, ports.now()));
          });
        }
        return cloudAction(thread, async (controller) => { await controller.propose(text.trim()); });
      }
      const owner = owners.get(thread);
      // What is being checked is of the work before this message (finishedAppStore.ts › goOn).
      if (owner && making(state.requests[owner]?.finish) && !state.threads[thread]?.summarising) void apps.stop(owner);
      const request = owner && state.requests[owner];
      const lane = request ? request.lanes.find((item) => item.threadId === thread) : undefined;
      if (state.threads[thread]?.summarising) {
        // Words wait in the queue; a message with files, or one of Vix Code's own, is sent again by whoever sent it.
        const refused = attached || (from && (typeof from !== "object" || !("routed" in from))) ? WAITS_FOR_SUMMARY : queueing.add(thread, text, from);
        if (refused) updateThread(thread, (t) => notice(t, "info", refused === WAITS_FOR_SUMMARY ? refused : QUEUE_REFUSAL_WORDS[refused as QueueRefusal], ports.now()));
        return !refused;
      }
      // One that failed goes on with the person's words; Vix Code's own don't start it again.
      if (lane && (resumable(lane, laneFeature(state.engine, "plans2")) || (from !== "app" && takesWordsAgain(lane, laneFeature(state.engine, "collab1"))))) {
        if (attached) {
          updateThread(thread, (t) => notice(t, "info", ATTACHMENT_WORDS.resume, ports.now()));
          return false;
        }
        return store.resume(thread, text, from);
      }
      // A published request's publication as it was, for a follow-up the engine refused.
      const published = request ? request.publication : undefined;
      const before = delivered(published) && !published!.followUp ? published : undefined;
      if (request && request.publication) {
        if (request.publication.status === "publishing") return false;
        if (delivered(request.publication)) {
          // A published lane takes a follow-up only from an engine that adds it to the same pull request.
          if (!lane || !takesFollowUp(request, lane, followUpsHere(state.engine))) return false;
        }
      }
      worksOn(thread, from || queued ? undefined : text, attached, !!published);
      updateThread(thread, (t) => said(t, agentText(text.trim(), from), ports.now(), attached, from));
      const row = state.threads[thread]?.items.at(-1)?.id, at = ports.now();
      try {
        await deliver(thread, text, attached && refsOf(attached));
        countAgain(thread);
        return true;
      } catch (error) {
        // It takes no words until its turn ends: they wait for that, where the person sees them and can take them back.
        if (failureOf(error).reason === "tooLate" && !attached && (from === "app" || !queueing.add(thread, text, from, from ? undefined : lookups.get(owner ?? "")?.at))) {
          updateThread(thread, (t) => ({ ...t, items: t.items.filter(({ id }) => id !== row) }));
          // Whoever sent one of Vix Code's own sends it again.
          if (from === "app") return false;
          // The turn ended while the engine said so: nothing else would send them now.
          if ((state.threads[thread]?.turnEndedAt ?? 0) >= at) queueing.settled(thread);
          return true;
        }
        updateThread(thread, (t) => refusedTurn(unheard(t, row), error));
        unfollow(owner, before);
        // What waited behind the person's words (a finding for this agent) goes on without them.
        if (owner && !from) void apps.settled(owner);
        return false;
      }
    },

    async stop(thread: string) {
      if (state.threads[thread]?.cloud) {
        if (state.threads[thread].stopping || state.threads[thread].cloud.ended) return;
        updateThread(thread, (t) => ({ ...t, stopping: true }));
        if (!await cloudAction(thread, (controller) => controller.stop()))
          updateThread(thread, (t) => ({ ...t, stopping: false }));
        return;
      }
      const request = Object.values(state.requests).find((each) => each.lanes.some((lane) => lane.threadId === thread));
      const lane = request?.lanes.find((each) => each.threadId === thread);
      if (request && lane && !lane.started && !lane.cloud) {
        // The engine has no such agent yet: it doesn't start, and the project file's question goes when it was only for it.
        const lanes = request.lanes.map((each) => (each === lane ? { ...each, baseConflict: undefined, cancelled: true } : each));
        save({ ...request, lanes, updatedAt: ports.now() });
        if (!orderLanes(lanes).readyToStart.length) environment.cancel(request.id, true);
        return apps.settled(request.id);
      }
      // One a coordinator is starting is the engine's own.
      const { creating } = state.threads[thread] ?? {};
      if (creating && !creating.coordinated && await store.cancelCreation(thread)) return;
      if (state.threads[thread]?.stopping) return;
      if (resuming.has(thread)) resuming.set(thread, "stopped");
      await endRun(thread);
    },
  };
  return store;
}

export type Store = ReturnType<typeof createStore>;
