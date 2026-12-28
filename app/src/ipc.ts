// The webview's only way out: Vix Code's own commands in the Rust core (src-tauri/src/commands.rs). No token, no
// network and no path ever lives here; failures arrive as a fixed word and a sentence.

import { frontWindow } from "@vixentio/ui/window";

import type { CloneProgress, CloneSource, Opened } from "./model/newProject.ts";
import type { MailDraft, MailPlace } from "./model/botChat.ts";
import type { PageArea } from "./model/browser.ts";
import { parseOffer, type Offer } from "./model/continueHere.ts";
import type { ChangeCounts, StartPoint } from "./model/startPoint.ts";
import type { LineRun } from "./model/lineAuthors.ts";
import type { BaseNews, BaseSync } from "./model/baseSync.ts";
import type { FolderTry } from "./model/folderTry.ts";
import type { WritableIssue } from "./model/issueReply.ts";
import type { JoinAnswer, LaneConflicts } from "./model/laneConflicts.ts";
import type { TeamStart } from "./model/request.ts";
import { DEFAULT_AGENT, type AgentKind } from "./model/agents.ts";
import type { Snapshot } from "./model/restore.ts";
import type { Goal } from "./model/goals.ts";
import type { Night } from "./model/night.ts";
import type { ScheduledTask } from "./model/scheduled.ts";
import type { GoalTemplate } from "./model/goalTemplates.ts";
import type { Inspection } from "./model/environment.ts";
import type { ProjectGroup } from "./model/projectGroups.ts";
import type { FileSides } from "./model/pictures.ts";
import type { PullStatus } from "./model/pullStatus.ts";
import { mergePlace } from "./model/mergeRequest.ts";
import type { CheckLog, MergeMethod } from "./model/pullPage.ts";
import type { Draft, PullRequest, Replaced } from "./model/publication.ts";
import type { Decision, GitHubRecoveryAction, HostPolicy, TaskAction } from "./model/host.ts";
import type { AttachmentRef, KeptAttachment, SecretFinding } from "./model/attachments.ts";
import type { Machine, MachineAddress } from "./terminal/machines.ts";
import type { RemoteLook, RemotePort } from "./remote/remotes.ts";
import type { CoreTab, Launch } from "./terminal/sessions.ts";
import type { TerminalPage } from "./model/terminalTabs.ts";
import { invoke, type InvokeOptions } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface Failure {
  reason: string;
  files?: string[];
  message: string;
  /** Only `attachmentSecrets`: what the engine's scanner found in attached text files (never what was found). */
  secrets?: SecretFinding[];
  /** Only `setupFailed`: the last lines setup wrote, as the engine redacted them and Rust bounded them. */
  lines?: string[];
}

export function isFailure(value: unknown): value is Failure {
  return !!value && typeof value === "object" && typeof (value as Failure).reason === "string";
}

async function call<T>(command: string, args?: Record<string, unknown> | Uint8Array, options?: InvokeOptions): Promise<T> {
  try {
    return await invoke<T>(command, args, options);
  } catch (error) {
    throw isFailure(error) ? error : ({ reason: "internal", message: "Something went wrong." } satisfies Failure);
  }
}

export interface AccountSummary {
  signedIn: boolean;
  userId: string | null;
  email: string | null;
}

export interface Project {
  id: string;
  name: string;
  root: string;
}

export interface EngineStatus {
  state: "starting" | "ready" | "restarting" | "stopped" | "missing" | string;
  message: string | null;
  /** The engine's child reaper while it's ready: running, unavailable, lost, or none (an engine without one). */
  reaper?: "running" | "unavailable" | "lost" | "none" | string;
  /** While the reaper isn't running: Vix Code restarts the engine when agents finish (waiting), or the person does (needed). */
  restart?: "waiting" | "needed" | string | null;
  /** What this engine can't do, from its hello (src-tauri/src/features.rs); null until the engine first answers. */
  features?: Partial<Record<EngineFeature | LaneFeature, "available" | "platform" | "engine" | string>> | null;
}

/** `publishFollowUp` (`publishFollowUpV1`): a published lane takes a follow-up, and Publish adds it to the same pull
 *  request. `publishBaseRef` (`publishBaseRefV1`): Publish chooses where a request started from another branch or a
 *  pull request goes. `updateBranch` (`updateBranchV1`): the pull request's newest base is merged into its lanes, and
 *  Publish commits that. `syncBase` (`syncBaseV1`): the same before the request is published. `laneConflicts`
 *  (`laneConflictsV1`): two agents' changes to the same lines are settled in one of their copies. `macReview`
 *  (`macReviewV1`): Publish asks the team's review rule first. `gitlabPublish` (`gitlabPublishV1`): Publish on a GitLab
 *  project opens a merge request; Rust refuses it there without. All withheld on Windows with the rest of Publish. */
export type EngineFeature = "hosting" | "publish" | "move" | "publishFollowUp" | "publishBaseRef" | "updateBranch" | "syncBase" | "laneConflicts" | "macReview" | "gitlabPublish" | "pushOnlyPublish";
/** A lane's side chats, fork, pause and usage (engine 1.10): never withheld by platform, so only available or not. */
export type LaneFeature = "sideChat" | "fork" | "pause" | "usage" | "bots" | "connectors" | "attachments" | "attachmentSecrets" | "baseRef"
  /** Run actions in the project file (`projectRunsV1`), start progress and cancel (`startProgressV1`), a freed lane
   *  brought back with its saved changes (`restorePatchV1`). */
  | "projectRuns" | "startProgress" | "restorePatch"
  /** The project file's `teardown` runs in a copy before it's removed (`teardownV1`). */
  | "teardown"
  /** A request's agents may write to each other once the person allows it (`laneMessagesV1`). */
  | "laneMessages"
  /** A lane's agent summarises its conversation when the person asks (`summariseV1`). */
  | "summarise"
  /** One command an agent left running can be stopped while its turn goes on (`backgroundStopV1`). */
  | "backgroundStop"
  /** A copy of a lane's Claude Code conversation opens in Claude Code's own terminal (`ownTerminalV1`). */
  | "ownTerminal"
  /** Each agent's own usage-limit windows (`agentLimitsV1`). */
  | "agentLimits"
  /** The models each agent's own CLI offers (`agentModelsV1`). */
  | "agentModels"
  /** What a lane's agent printed, for the Raw view (`rawOutputV1`). */
  | "rawOutput"
  /** The lane's own agent reviews a change read-only (`aiReviewV1`). */
  | "aiReview"
  /** A coordinator: a Claude Code run that starts, follows and steers lanes (`coordinateV1`). */
  | "coordinate"
  /** A team's request starts with what the team knows, a coordinated one too (`teamContextV1`). */
  | "teamContext"
  /** A lane's Claude Code or Codex agent can use the lane's browser (`laneBrowserV1`). */
  | "browser"
  /** Pictures an agent took of its change, each bound to one version, with that version's checks (`proofV1`). */
  | "proof"
  /** A bot keeps a short memory, and a scheduled run is left out when nothing it reads changed (`botMemoryV1`). */
  | "botMemory"
  /** A bot runs on the agent and model the person chose (`botAgentsV1`). */
  | "botAgents"
  /** A bot answers what the person writes to it, and does its own suggestions (`botChatV1`). */
  | "botChat"
  /** Claude Code on a company's Amazon Bedrock or Google Vertex AI (`claudeProvidersV1`). */
  | "claudeProviders"
  /** Claude Code through a gateway with a token, such as OpenRouter (`claudeGatewaysV1`). */
  | "claudeGateways"
  /** A file or hunk reverted in Review leaves the lane's recorded change too, and can be undone (`revertFileV1`). */
  | "revertFile"
  /** `thread.usage` says how full the agent's session is, while it works too (`contextUsageV1`). */
  | "contextUsage"
  /** A request's changes in the person's own folder, and out again (`folderTryV1`). */
  | "folderTry"
  /** What a request's agents made together, as one running app (`finishedAppV1`). */
  | "finishedApp"
  /** That app's copy is checked too, and says how it goes (`finishedChecksV1`). */
  | "finishedChecks"
  /** An agent starts from what several others made, also where they changed the same lines, and settles it (`settlesV1`). */
  | "settles"
  /** Words to an agent say how they arrived and never twice, one that failed takes them too, a question about the work is
   *  answered from what is known of it, and what comes after a merge gets a pull request of its own. */
  | "collab1"
  /** Who wrote each line of a lane's file (`lineAuthorsV1`). */
  | "lineAuthors"
  /** A lane's copy holds only the project's folders agents get (`laneFoldersV1`). */
  | "laneFolders"
  /** One plan over two to four projects, made by a read-only run on this computer (`planAcrossV1`). */
  | "planAcross"
  /** How one request is split, worked out by a read-only run on this computer (`planHereV1`). */
  | "planHere"
  /** What the person writes while several agents work comes back with who has something to do because of it (`messageRoutesV1`). */
  | "messageRoutes"
  /** That run reads what the conversation's agents made so far, and plans the person's next message from there (`planFollowUpsV1`). */
  | "planFollowUps"
  /** A plan has an id, takes a change and answers, and a start says it was asked for or approved (`plansV2`). */
  | "plans2"
  /** Stop answers with where the lane's task stands (`stopTaskV1`). */
  | "stopTask"
  /** A run that failed is tried again without words (`retryFailedV1`). */
  | "retryFailed"
  /** A lane's agent may look up what earlier sessions of its own project said (`sessionSearchV1`). */
  | "sessionSearch";

/** Create account's answer (auth.rs `AccountCreated`): never a token, and never the email, which the webview has. */
export type AccountCreated = { outcome: "confirmEmail" } | { outcome: "signedIn"; account: AccountSummary };

export const account = {
  state: () => call<AccountSummary>("account_state"),
  signInWithPassword: (email: string, password: string) => call<AccountSummary>("account_sign_in_with_password", { email, password }),
  /** Makes a Vixentio account: Rust posts to Auth's sign-up; the answer is an email to confirm, or the account. */
  create: (email: string, password: string) => call<AccountCreated>("account_create", { email, password }),
  /** Opens the plans page on vixentio.ai; Rust names the page. */
  openPlans: () => call<void>("open_plans"),
  /** Opens the website's sign-in page, where Forgot password? lives. Rust names the page; this gives nothing. */
  openPasswordReset: () => call<void>("account_open_password_reset"),
  /** Which sign-ins this backend offers: Google only when its Auth says Google is on. */
  signInOptions: () => call<{ google: boolean }>("account_sign_in_options"),
  /** Google in the browser; Rust waits for the browser to come back, then answers the summary. */
  signInWithGoogle: () => call<AccountSummary>("account_sign_in_with_google"),
  cancelSignIn: () => call<void>("account_cancel_sign_in"),
  signOut: () => call<void>("account_sign_out"),
};

/** The person's name, picture and password (src-tauri/src/profile.rs). The picture's bytes are what the window drew. */
export const profile = {
  read: () => call<unknown>("account_profile"),
  setName: (name: string) => call<string | null>("account_set_name", { name }),
  setPicture: (type: "image/png" | "image/jpeg", bytes: Uint8Array) => call<unknown>("account_set_picture", bytes, { headers: { "x-vix-type": type } }),
  clearPicture: () => call<unknown>("account_clear_picture"),
  setPassword: (password: string) => call<void>("account_set_password", { password }),
  /** The website's account page; Rust names it. */
  openWeb: () => call<void>("account_open_web"),
};

export interface PlanContext {
  title?: string;
  description?: string;
  text?: string;
  team?: string | null;
}

export interface PlanGatewayResponse {
  interactionId: string;
  model: string | null;
  promptVersion: number | null;
  redactedSecrets: number;
  proposal: unknown;
}

export const backend = {
  call: (fn: "sharing" | "chat" | "slack-app", body: Record<string, unknown>) => call<unknown>("backend_call", { function: fn, body }),
};

export const plan = {
  request: (project: string, instruction: string, context: PlanContext = {}) =>
    call<PlanGatewayResponse>("plan_request", { project, instruction, context }),
};

export const projects = {
  list: () => call<Project[]>("projects_list"),
  /** The project of requests with no project: a repository Vix Code keeps in its own folder. */
  scratch: () => call<Project>("projects_scratch"),
  remove: (id: string) => call<void>("projects_remove", { id }),
  /** Deletes everything Vix Code keeps for it (erase_project.rs); nothing in its folder. */
  erase: (id: string) => call<void>("projects_erase", { id }),
  removed: () => call<Project[]>("projects_removed"),
};

/** New project (new_project.rs): no call names a path. Rust opens the folder dialogs and keeps what was chosen. */
export const newProject = {
  place: async () => (await call<{ folder: string }>("new_project_place")).folder,
  choosePlace: async () => (await call<{ folder: string } | null>("new_project_choose_place"))?.folder ?? null,
  create: (name: string) => call<Project>("new_project_create", { name }),
  open: () => call<Opened | null>("new_project_open"),
  setUp: (id: string) => call<Opened>("new_project_set_up", { id }),
  clone: (id: string, source: CloneSource) => call<Project>("new_project_clone", { id, source }),
  stopClone: (id: string) => call<void>("new_project_clone_stop", { id }),
  onProgress: (handler: (progress: { id: string } & CloneProgress) => void): Promise<UnlistenFn> =>
    listen<{ id: string } & CloneProgress>("new-project://clone", (event) => handler(event.payload)),
  owners: () => call<unknown>("github_owners"),
  repositories: () => call<unknown>("github_repositories"),
  branch: (project: string) => call<string>("project_github_branch", { project }),
  /** Only from the button that shows this name, owner and visibility. */
  putOnGitHub: (project: string, owner: string, name: string, isPrivate: boolean) =>
    call<{ repository: string; branch: string }>("project_put_on_github", { project, owner, name, private: isPrivate }),
};

/** The person's groups of projects (projects.rs): each call answers the groups as Rust keeps them after it. Only how
 *  the folders are arranged; no folder is added or removed. */
export const projectGroups = {
  list: () => call<ProjectGroup[]>("project_groups_list"),
  create: (name: string, projects: string[]) => call<ProjectGroup[]>("project_group_create", { name, projects }),
  rename: (id: string, name: string) => call<ProjectGroup[]>("project_group_rename", { id, name }),
  /** Into a group, or (null) out of every group. */
  move: (project: string, group: string | null) => call<ProjectGroup[]>("project_group_move", { project, group }),
  ungroup: (id: string) => call<ProjectGroup[]>("project_group_ungroup", { id }),
};

export const engine = {
  status: () => call<EngineStatus>("engine_status"),
  /** The person's Restart engine: agents working here stop (the window asked first); a Publish or a move refuses it. */
  restart: () => call<void>("engine_restart"),
  onNotification: (handler: (method: string, params: Record<string, unknown>) => void): Promise<UnlistenFn> =>
    listen<{ method: string; params: Record<string, unknown> }>("engine://notification", (event) => handler(event.payload.method, event.payload.params ?? {})),
  onStatus: (handler: (status: EngineStatus) => void): Promise<UnlistenFn> => listen<EngineStatus>("engine://status", (event) => handler(event.payload)),
};

export const github = {
  ready: () => call<void>("github_ready"),
  read: (url: string) => call<PullStatus>("pull_request_status", { url }),
  /** A project's open pull requests, at most once a minute (project_pulls.rs); model/projectPulls.ts checks the answer. */
  projectPulls: (project: string) => call<unknown>("project_pulls", { project }),
  /** The pull request's page (src-tauri/src/pull_request.rs); model/pullPage.ts checks the answer. */
  page: (url: string) => call<unknown>("pull_request_page", { url }),
  /** What it builds on and what builds on it (pull_stack.rs); model/pullStack.ts checks the answer. */
  stack: (url: string, from: number | null) => call<unknown>("pull_request_stack", { url, from }),
  /** What was deployed from its newest commit (pull_deployments.rs), and opening one of those by its number: in the lane's
   *  browser, or in a window of its own without one. model/deployments.ts checks the answer. */
  deployments: (url: string) => call<unknown>("pull_request_deployments", { url }),
  openDeployment: (url: string, deployment: number, thread: string | null) => call<void>("pull_request_open_deployment", { url, deployment, thread }),
  /** Moves its base off a lower one's branch; Rust reads everything again and takes only the branch that one went into. */
  retarget: (url: string, head: string, from: string, to: string) => call<void>("pull_request_retarget", { url, head, from, to }),
  /** Names the other pull requests of one change in this one's description (pull_links.rs); nothing already there is written. */
  link: (url: string, others: string[]) => call<void>("pull_request_link", { url, others }),
  change: (url: string, head: string, action: "update" | "ready" | "draft") => call<void>("pull_request_change", { url, head, action }),
  comment: (url: string, body: string) => call<void>("pull_request_comment", { url, body }),
  reply: (url: string, comment: number, body: string) => call<void>("pull_request_reply", { url, comment, body }),
  requestReviewers: (url: string, reviewers: string[]) => call<void>("pull_request_request_reviewers", { url, reviewers }),
  /** Rust reads the pull request again and refuses unless it may merge; `head` is the commit the person saw. */
  merge: (url: string, method: MergeMethod, head: string, auto = false) =>
    call<{ base: string; auto: boolean }>("pull_request_merge", { url, method, head, auto }),
  /** A base that merges through a queue (merge_queue.rs); model/mergeQueue.ts checks the answer. */
  queue: (url: string) => call<unknown>("pull_request_queue", { url }),
  queueAdd: (url: string, head: string) => call<unknown>("pull_request_queue_add", { url, head }),
  queueRemove: (url: string) => call<void>("pull_request_queue_remove", { url }),
  disableAutoMerge: (url: string) => call<void>("pull_request_disable_auto_merge", { url }),
  /** Which of these people can push to the repository; a read that fails is a failure, never "nobody". */
  writers: (url: string, logins: string[]) => call<string[]>("pull_request_writers", { url, logins }),
  checkLog: (url: string, job: number) => call<CheckLog>("pull_request_check_log", { url, job }),
  /** Someone's picture on a page that was read (avatars.rs), as a small PNG's `data:` address; null when there is none. */
  picture: (url: string, login: string) => call<unknown>("pull_request_picture", { url, login }),
};

/** Merge requests, through the person's glab (merge_request.rs); model/mergeRequest.ts checks the page. */
export const gitlab = {
  page: (url: string) => call<unknown>("merge_request_page", { url }),
  comment: (url: string, body: string) => call<void>("merge_request_comment", { url, body }),
  reply: (url: string, discussion: string, body: string) => call<void>("merge_request_reply", { url, discussion, body }),
  requestReviewers: (url: string, reviewers: string[]) => call<void>("merge_request_request_reviewers", { url, reviewers }),
  /** Rust reads it again and refuses unless GitLab says it may merge; `head` is the commit the person saw. */
  merge: (url: string, head: string) => call<void>("merge_request_merge", { url, head }),
  open: (url: string) => call<void>("merge_request_open", { url }),
};

export const publishing = {
  preflight: (threads: string[]) => call<unknown>("thread_publish_preflight", { threads }),
  /** `base`: one of the preflight's `pullRequestBases` (`publishBaseRefV1`); left out, the engine uses its first. */
  publish: (threads: string[], { title, body, draft, note }: Draft & { note?: string }, base?: string, round?: { url: string; head: string }) =>
    call<PullRequest & { replaced?: Replaced }>("thread_publish", { threads, title, body, draft, ...(note && { note }), ...(round && { round }), ...(base === undefined ? {} : { base }) }),
  /** Merges `base` into the request's lanes' copies (`updateBranchV1`); left out, the pull request's own. Nothing is
   *  pushed until Publish. */
  updateBranch: (threads: string[], base?: string) => call<unknown>("thread_merge_base", { threads, ...(base === undefined ? {} : { base }) }),
  /** `syncBaseV1`, for a request that isn't published yet (sync_base.rs): what its base has that it hasn't, bringing
   *  that into the lanes' copies (or finishing it), and taking it out again. Nothing is committed or pushed. */
  baseNews: (threads: string[]) => call<BaseNews>("thread_base_news", { threads }),
  syncBase: (threads: string[]) => call<BaseSync>("thread_sync_base", { threads }),
  undoSync: (threads: string[]) => call<BaseSync>("thread_undo_sync", { threads }),
  /** `laneConflictsV1` (lane_conflicts.rs): the agents whose changes can't be put together, bringing `from`'s change into
   *  `into`'s copy (or finishing it), and taking it out again. Nothing is committed or pushed. */
  laneConflicts: (threads: string[]) => call<LaneConflicts>("thread_lane_conflicts", { threads }),
  joinLanes: (threads: string[], into: string, from: string) => call<JoinAnswer>("thread_join_lanes", { threads, into, from }),
  undoJoin: (threads: string[], into: string) => call<JoinAnswer>("thread_undo_join", { threads, into }),
  /** What the team's server says about publishing this lane's result now, and sharing it for review (local_review.rs). */
  review: (thread: string) => call<unknown>("thread_publish_review", { thread }),
  shareReview: (thread: string) => call<unknown>("thread_share_review", { thread }),
  /** The team's owner skips the review of the result they saw: the core asks natively first (a no fails with `declined`). */
  withoutReview: (thread: string, seen: { run: string; version: string | null; change: string }) =>
    call<void>("thread_publish_without_review", { thread, ...seen }),
  recover: (threads: string[], action: GitHubRecoveryAction) => call<unknown>("thread_github_recovery", { threads, action }),
  /** The site's page for a new pull request from a pushed branch (model/pushOnly.ts). */
  openNew: (url: string) => call<void>("open_new_pull_request", { url }),
  open: (url: string) => (mergePlace(url) ? gitlab.open(url) : call<void>("open_pull_request", { url })),
  fileDiff: (threads: string[], path: string) =>
    call<{ path: string; diff?: string; reason?: string; added: number; removed: number }>("thread_request_diff", { threads, path }),
};

export const web = {
  /** Opens the request on vixentio.ai: Rust builds the address from the work's id alone (publish.rs). */
  openWork: (work: string) => call<void>("open_work_on_web", { work }),
};

/** The Slack app (slack.rs): a team's state and a result's message and sends, narrowed; and two openers whose addresses
 *  Rust builds from an id. */
export const slack = {
  state: (share: string) => backend.call("slack-app", { action: "state", share }),
  resultRead: (work: string) => backend.call("slack-app", { action: "resultRead", work }),
  resultPreview: (work: string) => backend.call("slack-app", { action: "resultPreview", work }),
  resultSend: (preview: string) => backend.call("slack-app", { action: "resultSend", preview }),
  openConnections: (team: string | null) => call<void>("slack_open_connections", { team }),
  openThread: (work: string) => call<void>("slack_open_thread", { work }),
};

export const environments = {
  inspect: (projectId: string) => call<Inspection>("environment_inspect", { projectId }),
  /** The project file's digest, its run actions' digest, or both in one native dialog (workspaces.rs). */
  trust: (projectId: string, sha256?: string | null, runsSha256?: string | null) =>
    call<void>("environment_trust", { projectId, sha256: sha256 ?? null, runsSha256: runsSha256 ?? null }),
  start: (thread: string) => call<void>("environment_start", { thread }),
  stop: (thread: string) => call<void>("environment_stop", { thread }),
  archive: (thread: string) => call<void>("environment_archive", { thread }),
  open: (thread: string) => call<void>("environment_open", { thread }),
};

/** What runs in the lanes' copies (src-tauri/src/running.rs). A tab, or a lane and a port, never a process or an address. */
export const running = {
  list: () => call<unknown>("running_list"),
  stop: (tab: string) => call<void>("running_stop", { tab }),
  open: (lane: string, port: number) => call<void>("running_open", { lane, port }),
};

/**
 * A lane's copy as a place to work (src-tauri/src/workspaces.rs): run actions and setup again as terminal tabs, a start
 * cancelled while its copy is made, shared dependencies, and archived lanes freed with their changes saved as a patch.
 * Each names only a lane or a project: the commands, folders and patch files are Rust's.
 */
export const workspaces = {
  run: (thread: string, name: string, cols: number, rows: number) => call<{ id: string; title: string }>("environment_run", { thread, name, cols, rows }),
  setup: (thread: string, cols: number, rows: number) => call<{ id: string; title: string }>("environment_setup", { thread, cols, rows }),
  /** `stopping`: the engine stops the copy or setup now (`startProgressV1`) rather than once the copy is made. */
  cancelStart: (thread: string) => call<{ cancelled: boolean; stopping?: boolean }>("thread_cancel_start", { thread }),
  dependencies: (thread: string) => call<unknown>("workspace_dependencies", { thread }),
  settings: () => call<unknown>("workspace_settings"),
  setSettings: (archiveDays: number, archiveOnMerge: boolean) => call<void>("workspace_settings_set", { archiveDays, archiveOnMerge }),
  setDependencies: (project: string, on: boolean) => call<void>("project_dependencies_set", { project, on }),
  free: (thread: string) => call<{ patch: boolean; bytes: number; teardown?: unknown }>("workspace_free", { thread }),
  patch: (thread: string) => call<{ patch: boolean; bytes?: number }>("workspace_patch", { thread }),
  reveal: (thread: string) => call<void>("workspace_patch_reveal", { thread }),
  /** The last teardowns' logs, newest first: the copies they ran in are gone. */
  teardowns: () => call<unknown>("workspace_teardowns"),
  /** What a lane's copy takes and whether it holds changes that are nowhere else (src-tauri/src/disk.rs); `published`:
   *  the commit its request's pull request is at. */
  disk: (thread: string, published: string | null) => call<unknown>("workspace_disk", { thread, published }),
  /** Removes a copy that holds nothing of its own (read again by the core; anything else is refused and kept). */
  clean: (thread: string, published: string | null) => call<unknown>("workspace_clean", { thread, published }),
};

/** An HTML file of a lane's change as a page, in a window of its own with no network (src-tauri/src/file_preview.rs). */
export const filePreview = {
  open: (thread: string, path: string, scripts: boolean) => call<void>("file_preview_open", { thread, path, scripts }),
};

/** An HTML file of a lane's copy, read to be shared with the team, and a shared page in the same locked window, from its
 *  text alone and never with scripts (src-tauri/src/team_page.rs). */
export const teamPage = {
  file: (thread: string, path: string) => call<string>("team_page_file", { thread, path }),
  open: (title: string, html: string) => call<void>("team_page_open", { title, html }),
};

/** Settings › Projects › Folders agents get (src-tauri/src/lane_folders.rs): each project's, and one's set (none: every folder). */
export const projectFolders = {
  all: () => call<unknown>("project_folders"),
  set: (project: string, folders: string[]) => call<string[]>("project_folders_set", { project, folders }),
};

/**
 * A lane's preview in its own window (macOS; src-tauri/src/preview_window.rs). Each takes only the lane's id (and the
 * window's title words): the address is Rust's. The page in that window can call nothing; these are the main window's.
 */
export const previewWindows = {
  support: () => call<{ window?: unknown; pick?: unknown } | null>("preview_support"),
  open: (thread: string, name: string) => call<void>("preview_open_window", { thread, name }),
  reload: (thread: string) => call<void>("preview_reload", { thread }),
  close: (thread: string) => call<void>("preview_close", { thread }),
  /** Waits until the person clicks an element in that window, presses Esc, or 60 s pass. */
  pick: (thread: string) => call<unknown>("preview_pick", { thread }),
  /** A picked element's picture that won't go with a message: its draft copy goes (attachments.rs). */
  discard: (draft: string, id: string) => call<void>("attachment_remove", { draft, id }),
  onClosed: (handler: (thread: string) => void): Promise<UnlistenFn> =>
    listen<{ thread?: unknown }>("preview://closed", (event) => {
      if (typeof event.payload?.thread === "string") handler(event.payload.thread);
    }),
};

/** The extra windows (macOS; src-tauri/src/extra_windows.rs). The page opens each itself (windowPage.tsx); the core makes room
 *  for it, shows it, and says when the person closed it. */
export const extraWindows = {
  support: () => call<unknown>("window_support").then((answer) => answer === true),
  prepare: () => call<void>("window_prepare"),
  show: (id: string) => call<void>("window_show", { id }),
  close: (id: string) => call<void>("window_close", { id }),
  focus: (id: string) => call<void>("window_focus", { id }),
  focusMain: () => call<void>("window_focus", { id: null }),
  /** Its top row was pressed. */
  drag: (id: string, zoom: boolean) => call<void>("window_drag", { id, zoom }),
  onClosed: (handler: (id: string) => void): Promise<UnlistenFn> =>
    listen<{ id?: unknown }>("windows://closed", (event) => {
      if (typeof event.payload?.id === "string") handler(event.payload.id);
    }),
};

/**
 * A lane's browser (macOS; src-tauri/src/browser.rs): its tabs are native web views of their own, which can call nothing;
 * these are the main window's controls. Each takes the lane's id and a tab number; an address is what the person typed
 * (Rust checks it). Answers are Rust's view of the lane's browser (model/browser.ts reads them).
 */
export const browser = {
  support: () => call<unknown>("browser_support"),
  /** The web servers running on this computer (src-tauri/src/local_servers.rs). */
  servers: () => call<unknown>("local_servers"),
  state: (thread: string) => call<unknown>("browser_state", { thread }),
  /** `address` null: the lane's dev server. */
  open: (thread: string, address: string | null) => call<unknown>("browser_open", { thread, address }),
  navigate: (thread: string, tab: number, address: string) => call<unknown>("browser_navigate", { thread, tab, address }),
  back: (thread: string, tab: number) => call<unknown>("browser_back", { thread, tab }),
  forward: (thread: string, tab: number) => call<unknown>("browser_forward", { thread, tab }),
  reload: (thread: string, tab: number) => call<unknown>("browser_reload", { thread, tab }),
  show: (thread: string, tab: number) => call<unknown>("browser_show", { thread, tab }),
  /** The page's width in points, 360 to 2560 (model/browser.ts › PAGE_WIDTHS). */
  width: (thread: string, tab: number, width: number) => call<unknown>("browser_width", { thread, tab, width }),
  close: (thread: string, tab: number) => call<unknown>("browser_close", { thread, tab }),
  /** Waits until the person clicks an element in that tab, presses Esc, or 60 s pass (as `preview_pick`). */
  pick: (thread: string, tab: number) => call<unknown>("browser_pick", { thread, tab }),
  console: (thread: string, tab: number, after: number) => call<unknown>("browser_console", { thread, tab, after }),
  /** Opens a finished app's page where nobody sees it, for at most 40 s, and says what came of it (`parsePage`): whether it opened,
   *  shows nothing, its first errors (at most 5, 300 characters each), and how its pages fit a phone. `app`: its id, `port`: its server's. */
  checkPage: (app: string, port: number) => call<unknown>("browser_check_page", { thread: app, port }),
  setProfile: (thread: string, keep: boolean) => call<unknown>("browser_set_profile", { thread, keep }),
  forgetProfile: (thread: string) => call<unknown>("browser_forget_profile", { thread }),
  stopAgent: (thread: string) => call<unknown>("browser_stop_agent", { thread }),
  allowAgent: (thread: string) => call<unknown>("browser_allow_agent", { thread }),
  onState: (handler: (lane: unknown) => void): Promise<UnlistenFn> =>
    listen<{ lane?: unknown }>("browser://state", (event) => handler(event.payload?.lane)),
  // A browser tab of the strip (src-tauri/src/browser_tabs.rs): its page is a lane's of its own, with the tab's id, drawn
  // by the system over the tab's area. `area`: where that is, in shares of the window's page; null puts the page aside.
  // `tab`: a tab of the lane's own browser instead, one without a window, drawn over the lane's Browser view.
  pageOpen: (thread: string, address: string) => call<unknown>("browser_page_open", { thread, address }),
  pagePlace: (thread: string, area: PageArea | null, tab?: number) => call<void>("browser_page_place", { thread, area, tab }),
  /** What the page shows now, as a data: address, for the window to draw while something of its own is over the area. */
  pagePicture: (thread: string, tab?: number) => call<string | null>("browser_page_picture", { thread, tab }),
  pagePopOut: (thread: string, tab?: number) => call<void>("browser_page_pop_out", { thread, tab }),
  pageClose: (thread: string) => call<void>("browser_page_close", { thread }),
  /** A page's own link opened another tab: `thread`, after `from`. */
  onTab: (handler: (tab: unknown) => void): Promise<UnlistenFn> => listen<unknown>("browser://tab", (event) => handler(event.payload)),
};

/** A finished cloud result's kept change, taken to this computer by Rust (src-tauri/src/cloud_change.rs) and kept there for
 *  New request: numbers and an id come back, never a file. `offer`: whether the server has one for this person. */
export const cloudChange = {
  offer: async (work: string) => parseOffer(await backend.call("sharing", { action: "changeTakeState", work })),
  /** `held`: some of its files look secret; nothing is taken until the person agreed. */
  take: (project: string, work: string, offer: Offer, agreed: boolean) =>
    call<{ held: ChangeCounts } | ({ change: string; held?: undefined } & ChangeCounts)>("cloud_change_take", { project, work, run: offer.run, kept: offer.kept, agreed }),
  discard: (change: string) => call<void>("cloud_change_discard", { change }),
};

/** A cloud run's live preview, opened in the built-in browser by Rust (src-tauri/src/cloud_preview.rs). Answers a state word
 *  and the lane to show or close it by; its address and ticket stay in Rust. */
export const cloudPreview = { open: (run: string) => call<unknown>("cloud_preview_open", { run }) };

/** A person's terminal on a cloud run (src-tauri/src/cloud_terminal.rs): state words, names and output; its address and
 *  tickets stay in Rust. */
export const cloudTerminal = {
  read: (run: string) => call<unknown>("cloud_terminal_read", { run }),
  open: (run: string, cols: number, rows: number) => call<unknown>("cloud_terminal_open", { run, cols, rows }),
  write: (id: string, data: string) => call<void>("cloud_terminal_write", { id, data }),
  resize: (id: string, cols: number, rows: number) => call<void>("cloud_terminal_resize", { id, cols, rows }),
  ack: (id: string, count: number) => call<void>("cloud_terminal_ack", { id, count }),
  take: (id: string) => call<void>("cloud_terminal_take", { id }),
  close: (id: string) => call<void>("cloud_terminal_close", { id }),
  onEvent: (handler: (event: unknown) => void) => listen<unknown>("cloud-terminal://event", (event) => handler(event.payload)),
};

/** Which agents this computer has (engine protocol 1.9): Claude Code, Codex, Gemini CLI. */
export const agents = {
  list: () => call<unknown>("agents_list"),
  /** Each agent's own usage-limit windows, as it reported them (`agentLimitsV1`). */
  limits: () => call<unknown>("agents_limits"),
  /** The models an agent's own CLI offers a new lane's sign-in, or a lane's own (`agentModelsV1`). */
  models: (agent: string, thread: string | null) => call<unknown>("agents_models", { agent, thread }),
  /** The person's sign-ins per agent (`agentProfilesV1`). */
  profiles: () => call<unknown>("agents_profiles"),
  addProfile: (agent: string, name: string, provider?: { kind: string; region: string; name: string }) => call<unknown>("agents_add_profile", { agent, name, provider: provider ?? null }),
  /** A gateway sign-in with its token, which goes to the core's credential store and is never answered. */
  addGateway: (name: string, gateway: { address: string; small: string; middle: string; large: string }, token: string) => call<unknown>("agents_add_gateway", { name, gateway, token }),
  gatewayToken: (id: string, token: string) => call<unknown>("agents_gateway_token", { id, token }),
  /** Asks Claude Code whether a company cloud sign-in works (`claudeProvidersV1`): one message of a few words. A gateway is
   *  asked whether it takes the token; no model runs. */
  checkProfile: (id: string) => call<unknown>("agents_check_profile", { id }),
  removeProfile: (agent: string, id: string) => call<unknown>("agents_remove_profile", { agent, id }),
  orderProfiles: (agent: string, order: string[]) => call<unknown>("agents_order_profiles", { agent, order }),
  /** An agent of the person's own (`agentLevelsV1`): its name and the words of its command, never a shell string. */
  add: (name: string, argv: string[]) => call<unknown>("agents_add", { name, argv }),
  remove: (agent: string) => call<unknown>("agents_remove", { agent }),
};

/** Never ask as a default (src-tauri/src/projects.rs, confirm.rs): turning it on asks natively each time; answers Rust's state. */
export const runWithoutAsking = {
  state: () => call<unknown>("run_without_asking_state"),
  set: (on: boolean) => call<unknown>("run_without_asking_set", { on }),
  /** A project's or an agent's own default: "follow", "alwaysAsk" or "auto". Following again while it's on asks. */
  override: (target: { project: string } | { agent: string }, value: string) =>
    call<unknown>("run_without_asking_override", { project: null, agent: null, ...target, value }),
};

export const sources = {
  branches: (project: string) => call<string[]>("project_branches", { project }),
  pull: (project: string, input: string) => call<{ number: number; oid: string; title: string }>("project_pull", { project, input }),
};

const issueAt = ({ source, repo, number }: WritableIssue) => ({ source, repo, number });

/** Start from an issue (gap 1.5): the project's GitHub issues through the person's own gh, or GitLab's through glab (issues.rs), the one write
 *  that assigns them to an issue they chose, and a connected Linear account's issues, read-only (connectors.rs). */
export const issues = {
  github: (project: string) => call<unknown>("project_issues", { project }),
  assign: (project: string, number: number) => call<void>("project_issue_assign", { project, number }),
  linear: (account: string) => call<unknown>("connectors_linear_issues", { account }),
  /** The issue a request came from (issue_reply.rs): how it is now, and whether `text` is already there from the person.
   *  Posting and closing run on the person's press alone. */
  now: (project: string, issue: WritableIssue, text: string | null) => call<unknown>("issue_now", { project, issue: issueAt(issue), text }),
  comment: (project: string, issue: WritableIssue, text: string) => call<unknown>("issue_comment", { project, issue: issueAt(issue), text }),
  close: (project: string, issue: WritableIssue, pull: string) => call<unknown>("issue_close", { project, issue: issueAt(issue), pull }),
};

/** A comment on the Linear issue a request came from (src-tauri/src/linear_reply.rs). The window names the request, never the
 *  issue; `press` is the id one press posts under, at most once. Only the person's press calls `comment`. */
export const linearReply = {
  state: () => call<unknown>("linear_reply_state"),
  connect: () => call<"port_busy" | null | void>("linear_reply_connect"),
  disconnect: () => call<void>("linear_reply_disconnect"),
  issue: (request: string) => call<unknown>("linear_reply_issue", { request }),
  comment: (request: string, press: string, text: string) => call<unknown>("linear_reply_comment", { request, press, text }),
  check: (request: string, press: string, text: string) => call<unknown>("linear_reply_check", { request, press, text }),
  open: (request: string) => call<void>("linear_reply_open", { request }),
};
export const onLinearConnected = (handler: (outcome: unknown) => void) =>
  listen<unknown>("linear-reply://complete", (event) => handler(event.payload));

export type CopyTarget = "editor" | "terminal" | "finder";
export interface PlanRead { plan?: string; answers?: { question: string; answer: string }[] }

export const threads = {
  openCopy: (thread: string, target: CopyTarget) => call<string | null>("open_copy", { thread, target }),
  start: (thread: string, project: string, instruction: string, mode: string, model: string | null = null, after?: string[], agentName?: string, trustedSha256?: string, team?: TeamStart, agent?: AgentKind, attachments?: AttachmentRef[], startPoint?: StartPoint,
    options?: { effort: string | null; thinking: boolean | null; fast: boolean | null } | null, restore?: boolean, changes?: readonly string[], settle?: boolean, planFirst?: boolean, planApproved?: boolean, maxTurns?: number) =>
    call<{ thread: string; task: string; copy: string; branch?: string; agent?: string; waiting?: boolean; conflicts?: string[] }>("thread_start", {
      thread, project, instruction, mode, model, startPoint, after, agentName, trustedSha256, team, agent: agent && agent !== DEFAULT_AGENT ? agent : null,
      attachments: attachments?.length ? attachments : null, options: options ?? null, ...(restore ? { restore: true } : {}), ...(changes ? { changes } : {}), ...(settle ? { settle: true } : {}),
      ...(planFirst ? { planFirst } : {}), ...(planApproved ? { planApproved } : {}), ...(maxTurns ? { maxTurns } : {}),
    }),
  /** A lane's model and options from its next turn (`laneOptionsV1`); the whole set, absent values being the defaults. */
  configure: (thread: string, model: string | null, options: { effort: string | null; thinking: boolean | null; fast: boolean | null } | null) =>
    call<unknown>("thread_configure", { thread, model, options }),
  /** Never ask asks natively once per project (or not at all while the switch covers the project and
   *  agent; never for a team's request); false when the person declined. */
  confirmMode: (project: string, mode: string, agent?: string | null, team?: boolean) =>
    call<boolean>("thread_confirm_mode", { project, mode, agent: agent ?? null, team: team ?? null }),
  answer: (question: string, answer: "allowOnce" | "alwaysAllow" | "deny") => call<unknown>("thread_answer", { question, answer }),
  /** `plan`: the one that was read; `answers`: to its own questions (`plansV2`). */
  approvePlan: (thread: string, read: PlanRead = {}) => call<unknown>("thread_approve_plan", { thread, ...read }),
  /** `message`: this message's own id, so it never arrives twice however often it is sent (`collab1`). */
  steer: (thread: string, text: string, attachments?: AttachmentRef[], message?: string) =>
    call<unknown>("thread_steer", { thread, text, attachments: attachments?.length ? attachments : null, ...(message ? { message } : {}) }),
  stop: (thread: string) => call<unknown>("thread_stop", { thread }),
  revert: (thread: string, edit: { path: string; scope: string; turn?: number; hunk: number | null; diff: string }) =>
    call<number>("thread_revert", { thread, edit }),
  baseBranch: (thread: string) => call<string>("thread_base_branch", { thread }),
  baseDiff: (thread: string) => call<{ base: string; files: unknown[]; truncated: boolean }>("thread_base_diff", { thread }),
  baseFileDiff: (thread: string, path: string) => call<{ path: string; diff?: string; reason?: string }>("thread_base_diff", { thread, path }),
  fileSides: (thread: string, path: string) => call<FileSides>("thread_file_sides", { thread, path }),
  diff: (thread: string) => call<unknown>("thread_diff", { thread }),
  fileDiff: (thread: string, path: string) => call<{ path: string; diff?: string; reason?: string; added: number; removed: number }>("thread_file_diff", { thread, path }),
};

/** A message's attachments (src-tauri/src/attachments.rs). The window hands Rust a pasted or dropped file's bytes, or asks
 *  it to open the file dialog; Rust keeps copies in a draft's folder and answers references, never a path. */
export const attachments = {
  /** A pasted or dropped file's bytes, sent raw; the draft and the person's name for it travel as headers. */
  add: (draft: string, name: string, bytes: Uint8Array) =>
    call<KeptAttachment>("attachment_add", bytes, { headers: { "x-vix-draft": draft, "x-vix-name": encodeURIComponent(name) } }),
  /** The native file dialog; null when the person cancels. */
  pick: (draft: string) =>
    call<{ added: KeptAttachment[]; refused: { name: string; message: string }[] } | null>("attachment_pick", { draft }),
  remove: (draft: string, id: string) => call<void>("attachment_remove", { draft, id }),
  /** An image's bytes for its thumbnail, from the thread it was sent to or the draft it waits in. */
  preview: (owner: string, id: string) => call<ArrayBuffer>("attachment_preview", { owner, id }),
  /** The engine reads a draft's text files for passwords and keys before the message goes; its findings. */
  check: (refs: AttachmentRef[]) => call<SecretFinding[]>("attachment_check", { attachments: refs }),
};

/** A lane's side chats, fork (and reassign), pause and usage (engine protocol 1.10, src-tauri/src/lanes.rs). */
export const lanes = {
  /** A read-only question about the lane's work; the answer streams as `thread.sideActivity`. */
  side: (thread: string, question: string) => call<unknown>("thread_side", { thread, question }),
  sideStop: (thread: string, side: string) => call<unknown>("thread_side_stop", { thread, side }),
  /** A new lane from a turn's checkpoint; absent words are the source's (`model: "auto"` is Auto, not the source's). */
  fork: (thread: string, turn: number | null, agent: AgentKind | null, model: string | null, mode: string | null) =>
    call<unknown>("thread_fork", { thread, turn, agent, model, mode }),
  pause: (thread: string) => call<unknown>("thread_pause", { thread }),
  continue: (thread: string) => call<unknown>("thread_continue", { thread }),
  usage: (thread: string) => call<unknown>("thread_usage", { thread }),
};

/** The lane's own agent reviews a change, read-only (engine `aiReviewV1`, src-tauri/src/lanes.rs); findings follow as
 *  `thread.reviewActivity`. Rust adds a comparison against the base branch itself. */
export const aiReview = {
  review: (thread: string, request: { scope: string; turn: number | null; threads: string[] | null; preferences: string | null }) =>
    call<unknown>("thread_review", { thread, ...request }),
  reviewStop: (thread: string, review: string) => call<unknown>("thread_review_stop", { thread, review }),
};

/** A coordinator (engine `coordinateV1`, src-tauri/src/coordinator.rs): Rust checks every word and takes the project's
 *  root from its own registry; its words and lanes follow as `coordinator.activity`. */
export const coordinator = {
  start: (coordinator: string, project: string, instruction: string, mode: string, model: string | null, agents: readonly string[],
    limits: { lanes: number; messages: number; minutes: number }, trustedSha256?: string, team?: TeamStart) =>
    call<unknown>("coordinator_start", { coordinator, project, instruction, mode, model, agents, limits, trustedSha256: trustedSha256 ?? null, team: team ?? null }),
  /** `lanes: "stop"` stops the lanes it started too (their copies and changes stay). */
  stop: (coordinator: string, lanes: "keep" | "stop") => call<unknown>("coordinator_stop", { coordinator, lanes }),
};

/** One plan across the person's projects (engine `planAcrossV1`, src-tauri/src/across_plan.rs): the window names projects
 *  by id, Rust takes their folders from its registry, and the checked plan follows as `plan.acrossActivity`. */
export const acrossPlan = {
  start: (plan: string, projects: readonly string[], instruction: string, model: string | null) =>
    call<unknown>("across_plan_start", { plan, projects, instruction, model }),
  stop: (plan: string) => call<unknown>("across_plan_stop", { plan }),
  /** Whether each project's folder is still the one that was added; the refusal says which isn't. */
  check: (projects: readonly string[]) => call<void>("across_plan_check", { projects }),
};

/** How one request of one project is split, worked out on this computer (engine `planHereV1`, src-tauri/src/here_plan.rs):
 *  one answer once Claude Code has read the project, its `proposal` still to be checked (model/plan.ts). */
export const herePlan = {
  /** `followUp`: the agents whose work is there already, in the order it's put together, and what was asked and done.
   *  `atWork`: they work on it now, and only a question that this answers is answered. `answered`: its words were the answer.
   *  `agents`: who they are; then `route` says who has something to do because of the message (model/routes.ts), and
   *  `together` that their work is tried as one app in the end. */
  make: (plan: string, project: string, instruction: string, context: string | null, followUp?: { after?: string[]; soFar: string; atWork?: true; agents?: import("./model/routes.ts").AtWork[]; together?: boolean }) =>
    call<{ succeeded: boolean; reason?: string; proposal?: unknown; answered?: boolean; route?: unknown; costUSD?: number }>("here_plan_make",
      { plan, project, instruction, context, after: followUp?.after ?? null, soFar: followUp?.soFar ?? null, ...(followUp?.atWork ? { atWork: true } : {}),
        ...(followUp?.agents ? { agents: followUp.agents, together: !!followUp.together } : {}) }),
  stop: (plan: string) => call<unknown>("here_plan_stop", { plan }),
};

/** What a lane's agent printed after sequence number `after` (`rawOutputV1`, src-tauri/src/lanes.rs), redacted and
 *  bounded by the engine; the Raw view reads it (ui/agentOutputRead.ts). */
export const laneOutput = (thread: string, after: number) => call<unknown>("thread_raw_output", { thread, after });

/** Proof of a lane's change (engine `proofV1`, src-tauri/src/lanes.rs): the engine says which version each picture and
 *  check belongs to; a picture is read by its id, and nothing here leaves this computer. */
export const proof = {
  read: (thread: string) => call<unknown>("thread_proof", { thread }),
  picture: (thread: string, picture: string) => call<unknown>("thread_proof_picture", { thread, picture }),
  /** Whether agents in this project take proof on their own. */
  setAutomatic: (project: string, automatic: boolean) => call<unknown>("project_proof", { project, automatic }),
};

/** The composer's `@`: files of the lane's copy as git lists them (src-tauri/src/lane_files.rs), best match first. */
export const laneFiles = (thread: string, query: string) => call<unknown>("lane_files", { thread, query, limit: 50 });

/** The composer's `/`: project and personal commands and skills for the active agent (src-tauri/src/slash_commands.rs). */
export const slashCommands = {
  list: (target: { kind: "project"; project: string } | { kind: "lane"; thread: string }, agent: string) =>
    call<unknown>("slash_commands_list", { target, agent }),
  read: (id: string) => call<unknown>("slash_command_read", { id }),
};

/** Bots on this computer (engine `botsV1`, src-tauri/src/bots.rs): Rust checks every field before the engine sees it. */
export const bots = {
  list: () => call<unknown>("bots_list"),
  save: (bot: Record<string, unknown>) => call<unknown>("bots_save", { bot }),
  remove: (bot: string) => call<unknown>("bots_remove", { bot }),
  run: (bot: string) => call<unknown>("bots_run", { bot }),
  stop: (bot: string) => call<unknown>("bots_stop", { bot }),
  messages: (bot: string, before?: string) => call<unknown>("bots_messages", { bot, before: before ?? null }),
  note: (bot: string, text: string) => call<unknown>("bots_note", { bot, text }),
  rate: (bot: string, message: string, useful: boolean | null) => call<unknown>("bots_rate", { bot, message, useful }),
  read: (bot: string) => call<unknown>("bots_read", { bot }),
  /** A bot's memory; every one of the four answers the lines that are left. */
  memory: (bot: string) => call<unknown>("bots_memory", { bot }),
  memoryAdd: (bot: string, text: string) => call<unknown>("bots_memory_add", { bot, text }),
  memoryRemove: (bot: string, line: string) => call<unknown>("bots_memory_remove", { bot, line }),
  memoryClear: (bot: string) => call<unknown>("bots_memory_clear", { bot }),
  /** A message the bot answers in the thread, one of its suggestions for it to do, one asked again, and its stop. */
  say: (bot: string, text: string) => call<unknown>("bots_say", { bot, text }),
  act: (bot: string, message: string, suggestion: number) => call<unknown>("bots_do", { bot, message, suggestion }),
  again: (bot: string, message: string) => call<unknown>("bots_again", { bot, message }),
  sayStop: (bot: string, message: string) => call<unknown>("bots_say_stop", { bot, message }),
  /** The person's edits to a draft; and the draft opened in their own mail (Rust builds the link; nothing is sent). */
  draft: (bot: string, message: string, draft: MailDraft) => call<unknown>("bots_draft", { bot, message, draft }),
  openDraft: (draft: MailDraft, place: MailPlace) => call<void>("bots_open_draft", { draft, place }),
  sources: (of: { bot?: string; project?: string }) => call<unknown>("bots_sources", { bot: of.bot ?? null, project: of.project ?? null }),
  /** The agent's connectors by name only (Rust keeps names and fixed words); runs `claude mcp list` in the engine. */
  connectors: (refresh: boolean) => call<unknown>("bots_connectors", { refresh }),
};

/** Requests kept across restarts: Rust's store beside settings.json, reconciled with the engine's lanes (protocol 1.8). */
/**
 * Accounts connected through Vixentio (src-tauri/src/connectors.rs): Vixentio's server makes every Composio call; Vix
 * Code holds no key. The window names only an app's word or an account's id; Rust opens the connect page after its own
 * check of the address, and answers with ids, apps, labels and state words only.
 */
export const connectedAccounts = {
  list: () => call<unknown>("connectors_list"),
  connect: (toolkit: string) => call<"port_busy" | null | void>("connectors_connect", { toolkit }),
  disconnect: (account: string) => call<unknown>("connectors_disconnect", { account }),
};
/** Opens the page where Stripe keeps its API keys; Rust names the page. */
export const openStripeKeys = () => call<void>("connectors_open_stripe_keys");

export const onConnectionCompleted = (handler: (outcome: unknown) => void) =>
  listen<unknown>("connectors://complete", (event) => handler(event.payload));

/** The person's own variables for a project on this computer (src-tauri/src/personal_env.rs). A value goes in and never
 *  comes back: every answer says which names are set. */
export const variables = {
  read: (project: string) => call<unknown>("project_variables", { project }),
  /** `value` null removes it. */
  set: (project: string, name: string, value: string | null) => call<unknown>("project_variable_set", { project, name, value }),
  /** One whose value stays in the person's vault (src-tauri/src/references.rs). */
  refer: (project: string, name: string, reference: string) => call<unknown>("project_variable_reference", { project, name, reference }),
  agents: (project: string, agents: boolean) => call<unknown>("project_variables_agents", { project, agents }),
  /** The native file picker; Rust reads the file and answers its names. Null: cancelled. */
  pick: (project: string) => call<unknown>("project_variables_pick", { project }),
  /** The ticked names from the picked file; none drops what was read. */
  take: (project: string, id: string, names: readonly string[]) => call<unknown>("project_variables_import", { project, id, names }),
};

/** What a project takes from the person's login shell (src-tauri/src/shell_env.rs): names in, names out. */
export const shellVariables = {
  state: (project: string) => call<unknown>("project_shell_variables", { project }),
  /** Runs the login shell once, and direnv when the project's file is allowed, and answers names to choose from. */
  read: (project: string) => call<unknown>("project_shell_read", { project }),
  /** The ticked names from that reading; none drops what was read. */
  take: (project: string, id: string, names: readonly string[]) => call<unknown>("project_shell_take", { project, id, names }),
  off: (project: string) => call<unknown>("project_shell_off", { project }),
};

/** Goals on this computer (src-tauri/src/goals.rs), read and written whole. */
export const goals = {
  load: () => call<unknown>("goals_load"),
  save: (goals: readonly Goal[], templates: readonly GoalTemplate[]) => call<void>("goals_save", { goals, templates }),
};

/** Links that open a place here (src-tauri/src/links.rs): Rust says one came, and the page takes it. */
export const links = {
  take: () => call<unknown>("link_take"),
  copy: (text: string) => frontWindow().navigator.clipboard.writeText(text),
  onOpened: (handler: () => void): Promise<UnlistenFn> => listen("link://opened", () => handler()),
};

/** What git knows about a project's folder, read only (src-tauri/src/worktrees.rs). */
export const folders = {
  worktrees: (project: string) => call<unknown>("project_worktrees", { project }),
  ready: (project: string, reference: string | null) => call<unknown>("project_ready", { project, reference }),
};

/** The night shift's queue on this computer (src-tauri/src/night.rs), read and written whole; while it's on, the
 *  computer stays awake and the window hears the time. */
export const night = {
  load: () => call<unknown>("night_load"),
  save: (night: Night | null) => call<void>("night_save", { night }),
  watch: (on: boolean) => call<void>("night_watch", { on }),
  onTick: (handler: () => void): Promise<UnlistenFn> => listen("night://tick", () => handler()),
};

/** The person's scheduled tasks on this computer (src-tauri/src/scheduled.rs), read and written whole; while one is on,
 *  the core tells the time. */
export const scheduled = {
  load: () => call<unknown>("scheduled_load"),
  save: (tasks: ScheduledTask[]) => call<void>("scheduled_save", { tasks }),
  onTick: (handler: () => void): Promise<UnlistenFn> => listen("scheduled://tick", () => handler()),
};

/** A session shared with the team (src-tauri/src/session_share.rs): Rust keeps the messages' ids and sends the text as it is. */
export const sessionShare = {
  list: () => call<unknown>("session_shares"),
  send: (request: string, share: string, project: string, parts: readonly string[]) => call<unknown>("session_share", { request, share, project, parts }),
  remove: (request: string) => call<void>("session_share_remove", { request }),
  /** The native Save dialog; false when the person cancels. */
  save: (name: string, text: string) => call<boolean>("session_save", { name, text }),
};

export const requests = {
  restore: () => call<unknown>("requests_restore"),
  save: (snapshot: Snapshot) => call<void>("requests_save", { snapshot }),
  /** A page of a lane's earlier items on disk (src-tauri/src/lane_history.rs), ending before position `before`. */
  history: (thread: string, before: number) => call<unknown>("requests_history", { thread, before }),
  /** Lanes' earlier messages on disk that contain the words, bounded (lane_history.rs `search`): every lane's, or only
   *  these lanes', or only what was said since. */
  search: (query: string, scope: { threads?: string[]; since?: number } = {}) =>
    call<unknown>("requests_search", { query, limit: 100, threads: scope.threads ?? null, since: scope.since ?? null }),
  resume: (thread: string, text?: string) => call<unknown>("thread_resume", { thread, text: text ?? null }),
  archive: (thread: string) => call<unknown>("thread_archive", { thread }),
};

/** Whether a request's agents may write to each other (lane_messages.rs); how many messages they get together. */
export const messaging = (lanes: { thread: string; name: string }[], on: boolean) => call<number>("thread_messaging", { lanes, on });

/** A lane's agent summarises its own conversation to make room (summarise.rs); `thread.summary` says how it went. */
export const summarise = (thread: string) => call<void>("thread_summarise", { thread });

/** One command a lane's agent left running stops (background_stop.rs), named by the tool call that started it. */
export const stopBackground = (thread: string, id: string) => call<void>("thread_stop_background", { thread, id });

/** A lane's turns and Rewind to here (engine protocol 1.6). The engine finds the copy; only ids and numbers go there. */
/** `finishedAppV1` (environments.rs, `request_run_app`): stops the servers of `all` the request's agents, puts the work of
 *  `threads` together in a copy, starts its server and, with `check`, the project's checks (`request.checks` says how they
 *  go). `server`: whether there is one to start. `kept`: files where two agents' insertions at one place both stayed. */
export const finishedApp = {
  run: (app: string, projectId: string, threads: string[], all: string[], check: boolean) =>
    call<{ server: boolean; kept: string[] }>("request_run_app", { app, projectId, threads, all, check }),
};

/** `folderTryV1` (folder_try.rs): puts a request's changes into its project's folder or brings them up to date there, takes
 *  them out, and says what is in one now. Never git. */
export const folderTry = {
  put: (threads: string[]) => call<FolderTry>("folder_try", { threads }),
  takeOut: (project: string) => call<FolderTry>("folder_put_back", { project }),
  list: () => call<FolderTry[]>("folder_tries"),
};

export const checkpoints = {
  turns: (thread: string) => call<unknown>("thread_turns", { thread }),
  turnDiff: (thread: string, turn: number) => call<unknown>("thread_turn_diff", { thread, turn }),
  turnFileDiff: (thread: string, turn: number, path: string) =>
    call<{ path: string; diff?: string; reason?: string; added: number; removed: number }>("thread_turn_file_diff", { thread, turn, path }),
  rewind: (thread: string, turn: number, preview: boolean) => call<unknown>("thread_rewind", { thread, turn, preview }),
  /** `revertFileV1`: puts back a file's latest revert; and takes over one made with an engine from before it. */
  undoRevert: (thread: string, path: string) => call<null>("thread_undo_revert", { thread, path }),
  carryRevert: (thread: string, path: string) => call<null>("thread_carry_revert", { thread, path }),
};

/** `lineAuthorsV1`: who wrote the file's lines, as a turn left it, as the recorded change has it, or as it is now. */
export const lineAuthors = (thread: string, path: string, of: { turn?: number; recorded?: boolean }) =>
  call<{ runs: LineRun[] }>("thread_line_authors", { thread, path, turn: of.turn ?? null, recorded: !!of.recorded });

export interface Look {
  user: string;
  lane: string | null;
  tab: "grid" | "thread" | "terminal" | "diff" | null;
  /** They are writing a message to this request. What they write never leaves their box until they send it. */
  typing?: boolean;
}
export type Focus = Look & { share: string; work: string; tab: NonNullable<Look["tab"]> };
export interface PresenceEvent {
  share: string;
  work: string;
  people?: Look[];
  hint?: boolean;
  /** A run of this request changed (`work:` topic, event `run`): its id, state word and revision. */
  run?: { run: string; state: string; seq: number };
}

export const presence = {
  track: (input: Focus | null) => call<void>("work_presence", { input }),
  listen: (handler: (event: PresenceEvent) => void) =>
    listen<PresenceEvent>("work-presence", (event) => handler(event.payload)),
};

/** The person's teams, live (src-tauri/src/team_live.rs): one Realtime connection in Rust, content-free hints out. */
export const teamLive = {
  follow: (input: { user: string; shares: string[] } | null) => call<void>("team_live", { input }),
  listen: (handler: (event: unknown) => void) => listen<unknown>("team-live", (event) => handler(event.payload)),
};

/** Whether team memory is on for the signed-in person (src-tauri/src/rollout.rs, the server's staged rollout). */
export const rollout = {
  memory: () => call<unknown>("memory_feature_read"),
};

/** Unread "assigned to you" notifications (src-tauri/src/assigned.rs), and marking them read. */
export const assigned = {
  read: () => call<unknown>("assigned_read"),
  seen: (ids: string[]) => call<void>("assigned_seen", { ids }),
};

/** Why a team request's queued agents or coordinator wait, in the server's words (src-tauri/src/work_waiting.rs). */
export const workWaiting = (work: string) => call<unknown>("work_waiting", { work });

/** A team project's folder on this computer (src-tauri/src/team_folders.rs). */
export const teamFolders = {
  /** The team project's repository as the person's own GitHub sign-in sees it (`acme/web`), or null. */
  repository: (share: string, project: string) => call<string | null>("team_project_repository", { share, project }),
  /** The team's owner: its repository is the one of this folder now. Asks natively first. */
  moved: (share: string, project: string, folder: string) => call<void>("team_project_moved", { share, project, folder }),
};

/** A team project's "Show agents' changes to reviewers": turning it on asks natively in the core first (a declined dialog
 *  fails with `declined`), and only the team's owner may (`teamOwnerOnly`). `project` is the owner's project id. */
export const teamChanges = {
  share: (share: string, project: string) => call<unknown>("team_changes_share", { share, project }),
};

/** A picture for guidance, already re-encoded here; Rust checks it, strips metadata, hashes and uploads it
 *  (src-tauri/src/guidance_pictures.rs). */
export const guidancePictures = {
  upload: (work: string, attachment: string, type: "image/png" | "image/jpeg", bytes: Uint8Array) =>
    call<{ id: string }>("guidance_picture_upload", bytes, { headers: { "x-vix-work": work, "x-vix-attachment": attachment, "x-vix-type": type } }),
};

export const host = {
  move: (task: string, includeConversation: boolean, capMilli: number, sourceRun: string) =>
    call<{ run: string }>("host_move", { task, includeConversation, capMilli, sourceRun }),
  state: () => call<unknown>("host_state"),
  setSharing: (enabled: boolean) => call<void>("host_set_sharing", { enabled }),
  /** Whether a finished team request may be read once more for the team's memory (`team.configure`, teamContextV1). */
  setMemoryPass: (on: boolean) => call<unknown>("memory_pass_set", { on }),
  setPolicy: (team: string, policy: HostPolicy) => call<void>("host_set_policy", { team, policy }),
  /** Who may ask this computer. Widening it asks natively in the core; a declined dialog fails with `declined`. */
  setAccess: (share: string, limited: boolean, people: string[]) => call<unknown>("host_set_access", { share, limited, people }),
  decide: (request: string, decision: Decision) => call<void>("host_decide_request", { request, decision }),
  task: (task: string, action: TaskAction) => call<void>("host_task_action", { task, ...action }),
  takeover: () => call<void>("host_takeover_bridge"),
  publishPreflight: (task: string) => call<unknown>("host_publish_preflight", { task }),
  /** Shares a hosted result at review with the team (`host.shareReview`); the run must be the one host.state lists. */
  shareReview: (task: string, run: string) => call<{ board: string; version: string }>("host_share_review", { task, run }),
  /** Starts the next turn of a hosted result with its accepted, queued guidance (`host.continueWithGuidance`). */
  continueWithGuidance: (task: string, run: string) => call<{ run: string; attempt: number }>("host_continue_with_guidance", { task, run }),
  /** The agent's final message for a hosted run at review or accepted, kept on this Mac only (`host.finalMessage`):
   *  untrusted text for the safe Markdown component. Fails with `messageUnavailable` when the engine has none. */
  finalMessage: (task: string, run: string) => call<unknown>("host_final_message", { task, run }),
  githubRecovery: (task: string, action: GitHubRecoveryAction) => call<unknown>("host_github_recovery", { task, action }),
};

/** The person's terminals: in a lane's own copy, as tabs, and in a registered project's folder (`pages`, by the project's
 * id). The core picks the folder, what a tab runs (an agent by its id, a command as its words) and what comes back after
 * a quit. */
export const terminals = {
  tabs: (lane: string) => call<CoreTab[]>("terminal_tabs", { lane }),
  open: (lane: string, cols: number, rows: number) => call<{ id: string; title: string }>("terminal_open", { lane, cols, rows }),
  create: (lane: string, cols: number, rows: number, launch: Launch, resume: string | null) =>
    call<{ id: string; title: string }>("terminal_new", { lane, cols, rows, launch, resume }),
  rename: (id: string, title: string) => call<string>("terminal_rename", { id, title }),
  write: (id: string, data: string) => call<void>("terminal_write", { id, data }),
  resize: (id: string, cols: number, rows: number) => call<void>("terminal_resize", { id, cols, rows }),
  ack: (id: string, count: number) => call<void>("terminal_ack", { id, count }),
  close: (id: string) => call<void>("terminal_close", { id }),
  running: (id: string) => call<string | null>("terminal_running", { id }),
  pages: () => call<TerminalPage[]>("terminal_pages"),
  openPage: (project: string, cols: number, rows: number) =>
    call<{ page: string; id: string; title: string }>("terminal_page_open", { project, cols, rows }),
  /** A copy of a session from outside Vix Code goes on in its own agent, in a terminal of its project. */
  continueSession: (agent: string, session: string, cols: number, rows: number) =>
    call<{ page: string; id: string; title: string; project: string }>("session_continue", { agent, session, cols, rows }),
  openMachine: (machine: string, agent: string | null, cols: number, rows: number) =>
    call<{ page: string; id: string; title: string }>("machine_open", { machine, agent, cols, rows }),
  signIn: (agent: string, profile: string, cols: number, rows: number) =>
    call<{ page: string; id: string; title: string }>("terminal_sign_in", { agent, profile, cols, rows }),
  openLink: (id: string, url: string) => call<void>("terminal_open_link", { id, url }),
  onOutput: (handler: (event: { id: string; data: string }) => void) =>
    listen<{ id: string; data: string }>("terminal://output", (event) => handler(event.payload)),
  onExit: (handler: (event: { id: string; code: number | null }) => void) =>
    listen<{ id: string; code: number | null }>("terminal://exit", (event) => handler(event.payload)),
};

/** The person's Claude Code and Codex sessions from outside Vix Code (src-tauri/src/session_search.rs). Nothing is read
 *  until they turn it on, which the core asks for in a dialog of its own. */
export const sessions = {
  state: (refresh = false) => call<unknown>("session_search_state", { refresh }),
  set: (change: { outside?: boolean; agents?: boolean }) =>
    call<unknown>("session_search_set", { outside: change.outside ?? null, agents: change.agents ?? null }),
  search: (query: string, scope: { project?: string; agent?: string; since?: number; limit?: number }) =>
    call<unknown>("session_search", { query, project: scope.project ?? null, agent: scope.agent ?? null, since: scope.since ?? null, limit: scope.limit ?? null }),
  read: (agent: string, session: string, from?: number, limit?: number) =>
    call<unknown>("session_read", { agent, session, from: from ?? null, limit: limit ?? null }),
};

/** The machines the person reaches over SSH, and the ports of theirs open here (src-tauri/src/machine.rs, machine_ports.rs). */
export const machines = {
  list: () => call<Machine[]>("machines_list"),
  add: (address: MachineAddress) => call<Machine[]>("machine_add", { address }),
  edit: (machine: string, address: MachineAddress) => call<Machine[]>("machine_edit", { machine, address }),
  remove: (machine: string) => call<Machine[]>("machine_remove", { machine }),
  ports: (page: string) => call<{ port: number }[]>("machine_ports", { page }),
  openPort: (page: string, port: number) => call<{ port: number }[]>("machine_port_open", { page, port }),
  closePort: (page: string, port: number) => call<{ port: number }[]>("machine_port_close", { page, port }),
};

/** Agents on another Mac over SSH (src-tauri/src/remote.rs). Its own commands and its own event: none is the local engine's. */
export const remotes: Omit<RemotePort, "now" | "newId" | "later"> & { onEvent: (handler: (event: unknown) => void) => Promise<UnlistenFn> } = {
  connected: () => call<string[]>("remote_connected"),
  check: (machine) => call<RemoteLook>("remote_check", { machine }),
  setUp: (machine) => call<RemoteLook>("remote_set_up", { machine }),
  removeEngine: (machine) => call<void>("remote_remove_engine", { machine }),
  connect: (machine) => call<{ agents: unknown; lanes: unknown }>("remote_connect", { machine }),
  disconnect: (machine) => call<void>("remote_disconnect", { machine }),
  start: (machine, thread, start) => call<{ branch?: unknown; copy?: unknown }>("remote_start", { machine, thread, ...start }),
  ask: ({ machine, thread }, ask) => call<unknown>("remote_ask", { machine, thread, ask }),
  known: (machine) => call<unknown>("remote_known", { machine }),
  keep: (machine, known) => call<void>("remote_keep", { machine, known }),
  onEvent: (handler) => listen<unknown>("remote://event", (event) => handler(event.payload)),
};

/** The menu-bar item, the Dock badge and notifications (src-tauri/src/tray.rs, notify.rs): counts, titles, fixed words. */
export const tray = {
  report: (report: import("./attention.ts").TrayReport & { notices: import("./attention.ts").Notice[] }) =>
    call<void>("attention_report", { report }),
  capabilities: () => call<{ tray: boolean; notifications: boolean }>("attention_capabilities"),
  /** An item chosen in the tray or a notification. */
  onOpen: (handler: (kind: string, id: string) => void) =>
    listen<{ kind: string; id: string }>("tray://open", (event) => handler(event.payload.kind, event.payload.id)),
  /** Host the team's work, chosen in the tray: whether it worked, and why not. */
  onHosting: (handler: (result: { ok: boolean; reason?: string }) => void) =>
    listen<{ ok: boolean; reason?: string }>("tray://hosting", (event) => handler(event.payload)),
};

/** Launch at login (src-tauri/src/login_item.rs): the system's login item for Vix Code, read from the system each time. */
export const loginItem = {
  state: () => call<unknown>("login_item_state"),
  set: (on: boolean) => call<unknown>("login_item_set", { on }),
  openSettings: () => call<void>("login_item_open_settings"),
};

/** Keep awake with the lid closed (src-tauri/src/power.rs): one word for what it's doing, a boolean to change it. */
export const power = {
  state: () => call<unknown>("power_state"),
  set: (on: boolean) => call<unknown>("power_set", { on }),
  openLoginItems: () => call<void>("power_open_login_items"),
  /** Each change: the helper engaging or releasing, the power source, approval in System Settings. */
  onState: (handler: (state: unknown) => void) => listen<unknown>("power://state", (event) => handler(event.payload)),
};

/** Updates (src-tauri/src/updater.rs): one read and two asks. The page never names a feed, a version or a file. */
export const updates = {
  status: () => call<unknown>("updater_status"),
  check: () => call<unknown>("updater_check"),
  restart: () => call<unknown>("updater_restart"),
  onStatus: (handler: (status: unknown) => void) => listen<unknown>("updater://status", (event) => handler(event.payload)),
};

/** The coding agents' own updates (src-tauri/src/agent_updates.rs). The page names an agent of the core's table and turns
 *  the switch; it never names a program, a package, a version or an address. */
export const agentUpdates = {
  status: () => call<unknown>("agent_updates_status"),
  check: (pressed: boolean) => call<unknown>("agent_updates_check", { pressed }),
  update: (agent: string) => call<unknown>("agent_updates_update", { agent }),
  set: (automatic: boolean) => call<unknown>("agent_updates_set", { automatic }),
  onStatus: (handler: (status: unknown) => void) => listen<unknown>("agent-updates://status", (event) => handler(event.payload)),
  /** An agent's program on this computer is another one than before, whoever updated it. */
  onChanged: (handler: (agent: string) => void) => listen<string>("agent-updates://changed", (event) => handler(event.payload)),
};

/** Send feedback, content-free diagnostics export, and GitHub CLI recovery (src-tauri/src/diagnostics.rs). */
export const diagnostics = {
  openFeedback: () => call<void>("open_feedback"),
  preview: () => call<string>("diagnostics_preview"),
  exportFile: () => call<boolean>("diagnostics_export"),
  /** A step of finishing a request, for the export: a phase, counts and a port. Never words. */
  finish: (step: import("./model/finish.ts").FinishStep) => call<void>("diagnostics_finish", { step }),
  /** A step of planning a request or of one of its agents, for the log on this computer (src-tauri/src/run_log.rs). */
  note: (note: import("./model/runNotes.ts").RunNote) => call<void>("request_note", { note }),
  /** Export your data (src-tauri/src/export_all.rs): the new folder's name, or null when cancelled; then each file. */
  exportBegin: (day: string) => call<string | null>("export_begin", { day }),
  exportWrite: (name: string, text: string) => call<void>("export_write", { name, text }),
  githubRecover: (action: GitHubRecoveryAction) => call<string>("github_recover", { action }),
};

export const filePanel = <T>(project: string, lane: string | null, action: import("./model/files.ts").FileAction) =>
  call<T>("file_panel", { project, lane, action });
export const gitPanel = <T>(project: string, expected: string | null, action: import("./model/files.ts").GitAction) =>
  call<T>("git_panel", { project, expected, action });

/** Per-computer comfort settings (`comfort.json`) and macOS system alert sounds (src-tauri/src/comfort.rs). */
export const comfort = {
  load: () => call<string | null>("comfort_load"),
  save: (raw: string) => call<void>("comfort_save", { raw }),
  /** The fixed-width fonts on this Mac, by family; none elsewhere. */
  fonts: () => call<string[]>("code_fonts"),
  playSound: (name: import("./model/sounds.ts").SystemSound) => call<void>("comfort_play_sound", { name }),
};

/** Voice input (src-tauri/src/voice.rs): the page gives a language and a recording's number, never a file or an address. */
export const voice = {
  support: () => call<import("./model/voice.ts").VoiceSupport>("voice_support"),
  languages: () => call<import("./model/voice.ts").VoiceLanguage[]>("voice_languages"),
  start: (language: string) => call<number>("voice_start", { language }),
  stop: (session: number, settle: boolean) => call<void>("voice_stop", { session, settle }),
  here: (session: number) => call<boolean>("voice_here", { session }),
  openSettings: (place: import("./model/voice.ts").VoiceSettings) => call<void>("voice_open_settings", { place }),
  onSaid: (handler: (message: unknown) => void) => listen<unknown>("voice://said", (event) => handler(event.payload)),
};
