// Pure parser and validation for host mode (`hostV1`, matching `HostWire.swift`, `HostPolicy.swift`, and
// `src-tauri/src/host.rs`). Every field shown in the UI comes directly from state; unknown or malformed inputs fail closed.
import { agentWords } from "./agentWords.ts";
import { agentKindOf, agentName, DEFAULT_AGENT, type AgentKind } from "./agents.ts";
import type { TeamProject } from "./cloud.ts";
import { notGitHub } from "./codeHost.ts";
import { pushOnlyHost, siteName, type PushOnlyHost } from "./pushOnly.ts";
import { NOT_ON_WINDOWS } from "./engineFeatures.ts";
import { MODES, type ModeID, taskStatusWord, THIS_HOST, type StateWord } from "./words.ts";

type Row = Record<string, unknown>;
const row = (v: unknown): Row => (v && typeof v === "object" && !Array.isArray(v) ? (v as Row) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, 1000) : []);
const text = (v: unknown, limit = 4000) => (typeof v === "string" ? v.trim().slice(0, limit) : "");
const id = (v: unknown) =>
  typeof v === "string" &&
  /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(v) &&
  v !== "00000000-0000-0000-0000-000000000000"
    ? v.toLowerCase()
    : "";
const mode = (v: unknown) => MODES.find((m) => m.id === v);
const flag = (v: unknown) => (typeof v === "boolean" ? v : null);
const nonNegInt = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : 0);
const optionalInt = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : null);
// eslint-disable-next-line no-control-regex
const hasControl = (s: string) => /[\x00-\x1f\x7f]/.test(s);

export type Decision = "accept" | "decline" | "alwaysAllow";
export type GitHubRecoveryAction = "signIn" | "installCli";
export type TaskAction =
  | { action: "stop" | "approvePlan" }
  | { action: "answer"; question: string; answer: "allowOnce" | "deny" };

export interface PolicyPerson {
  id: string;
  name: string;
}

/** Local hours as minutes after midnight (0..1439), matching `HostPolicy.Hours`. */
export interface HostHours {
  start: number;
  end: number;
}

/** Matches `HostPolicy` in `HostPolicy.swift` and `src-tauri/src/host.rs`. */
export interface HostPolicy {
  acceptance: "ask" | "editors" | "people";
  people: PolicyPerson[];
  modes: ModeID[];
  hours: HostHours | null;
  agentLimit: number | null;
  /** What teammates' requests run with here: one of `HOSTED_AGENTS` (null: the teammate picks) and its model ("": the teammate picks). */
  agent: AgentKind | null;
  model: string;
}

/** The agents the server lets a team's request run with (`HOSTED_AGENTS` in src-tauri/src/host.rs). */
export const HOSTED_AGENTS: readonly AgentKind[] = ["claudeCode", "codex", "gemini"];

export const DEFAULT_HOST_POLICY: HostPolicy = {
  acceptance: "ask",
  people: [],
  modes: ["alwaysAsk", "auto"],
  hours: null,
  agentLimit: null,
  agent: null,
  model: "",
};

export function policyProblem(policy: HostPolicy): string | null {
  if (!["ask", "editors", "people"].includes(policy.acceptance)) return "Choose an acceptance rule.";
  if (
    !Array.isArray(policy.people) ||
    policy.people.length > 1000 ||
    policy.people.some((p) => !id(p?.id) || typeof p?.name !== "string" || p.name.trim().length > 200 || hasControl(p.name)) ||
    (policy.acceptance === "people" && !policy.people.length)
  ) {
    return "Choose who can run requests automatically.";
  }
  if (!Array.isArray(policy.modes) || !policy.modes.length || policy.modes.some((m) => !mode(m))) {
    return "Allow at least one known mode.";
  }
  const { hours, agentLimit } = policy;
  if (
    hours !== null &&
    (!Number.isInteger(hours.start) ||
      hours.start < 0 ||
      hours.start >= 1440 ||
      !Number.isInteger(hours.end) ||
      hours.end < 0 ||
      hours.end >= 1440 ||
      hours.start === hours.end)
  ) {
    return "Choose different start and end hours.";
  }
  if (agentLimit !== null && (!Number.isInteger(agentLimit) || agentLimit < 1 || agentLimit > 1000)) {
    return "Enter a whole number from 1 to 1,000 or leave the limit blank.";
  }
  return null;
}

export const PUBLISH_HOLDUPS = [
  "signed_out",
  "github_cli_missing",
  "no_remote",
  "no_commits",
  "not_a_repository",
  "unpushed_commits",
  "review",
  "failed",
] as const;

export type PublishHoldup = (typeof PUBLISH_HOLDUPS)[number];

export function parsePublishHoldup(value: unknown): PublishHoldup | null {
  return typeof value === "string" && (PUBLISH_HOLDUPS as readonly string[]).includes(value)
    ? (value as PublishHoldup)
    : null;
}

export type CodeHost = "gitlab" | PushOnlyHost;

export interface PublishPreflight {
  remoteHost: string | null;
  gitHubStatus: "ready" | "notInstalled" | "notSignedIn" | "unavailable" | null;
  usesSSH: boolean | null;
  blocker: PublishHoldup | null;
  /** The project is on GitLab: `gitHubStatus` and the blocker are glab's, and Publish opens a merge request. On Bitbucket
   *  or Azure DevOps they're git's own, and Publish pushes the branch (model/pushOnly.ts). */
  codeHost?: CodeHost;
}

export function parsePublishPreflight(value: unknown): PublishPreflight {
  const data = row(value);
  const status = text(data.gitHubStatus, 40);
  const gitHubStatus =
    status === "ready" || status === "notInstalled" || status === "notSignedIn" || status === "unavailable"
      ? status
      : null;
  const host = text(data.remoteHost, 253);
  const codeHost = data.codeHost === "gitlab" ? "gitlab" : pushOnlyHost(data.codeHost);
  return {
    remoteHost: host || null,
    gitHubStatus,
    usesSSH: flag(data.usesSSH),
    blocker: parsePublishHoldup(data.blocker),
    ...(codeHost && { codeHost }),
  };
}

export interface PublishHoldupInfo {
  title: string;
  detail: string;
  recovery: GitHubRecoveryAction | null;
  recoveryLabel: string | null;
  canRecheck: boolean;
}

/** `host`: the remote's, named when it isn't github.com. On GitLab the person sets glab up in Terminal themselves. */
export function publishHoldupInfo(holdup: PublishHoldup, host: string | null = null, codeHost?: CodeHost): PublishHoldupInfo {
  const site = pushOnlyHost(codeHost);
  if (site && holdup === "signed_out") {
    return {
      title: `Sign git in to ${siteName(site)} to finish publishing`,
      detail: "Git couldn’t sign in, or that sign-in can’t push there. In Terminal, run git push --dry-run origin HEAD in the project’s folder: it signs in and pushes nothing. Once it works, check again.",
      recovery: null, recoveryLabel: null, canRecheck: true,
    };
  }
  if (codeHost === "gitlab" && (holdup === "signed_out" || holdup === "github_cli_missing")) {
    const on = host ?? "gitlab.com";
    return {
      title: holdup === "signed_out" ? `Sign in to ${on} to finish publishing` : "Install glab to finish publishing",
      detail: holdup === "signed_out" ? `Run glab auth login --hostname ${on} in Terminal, then check again.`
        : "Install glab, GitLab’s own command line tool, and sign in with it, then check again.",
      recovery: null, recoveryLabel: null, canRecheck: true,
    };
  }
  const where = !host || host === "github.com" ? "GitHub" : host;
  const other = notGitHub(host);
  if (other && holdup === "signed_out") {
    return {
      title: `Publish doesn’t work with ${other}`,
      detail: "Vix Code publishes to GitHub. You can push these changes from this Mac yourself.",
      recovery: null, recoveryLabel: null, canRecheck: true,
    };
  }
  switch (holdup) {
    case "signed_out":
      return {
        title: `Sign in to ${where} to finish publishing`,
        detail: "Sign in with the GitHub CLI on this Mac, then check again.",
        recovery: "signIn",
        recoveryLabel: `Sign in to ${where}`,
        canRecheck: true,
      };
    case "github_cli_missing":
      return {
        title: "Install the GitHub CLI to finish publishing",
        detail: "Install the GitHub CLI on this Mac, then check again.",
        recovery: "installCli",
        recoveryLabel: "Install GitHub CLI",
        canRecheck: true,
      };
    case "no_remote":
      return {
        title: "Add a git remote to publish",
        detail: "This project folder has no remote repository. Add one on this Mac, then check again.",
        recovery: null,
        recoveryLabel: null,
        canRecheck: true,
      };
    case "no_commits":
      return {
        title: "Create an initial commit to publish",
        detail: "This repository has no commits yet. Make a commit on this Mac, then check again.",
        recovery: null,
        recoveryLabel: null,
        canRecheck: true,
      };
    case "not_a_repository":
      return {
        title: "Project folder is not a git repository",
        detail: "Check the project folder on this Mac, then check again.",
        recovery: null,
        recoveryLabel: null,
        canRecheck: true,
      };
    case "unpushed_commits":
      return {
        title: "Push local commits before publishing",
        detail: "This repository has local commits that are not on the remote. Push them from this Mac, then check again.",
        recovery: null,
        recoveryLabel: null,
        canRecheck: true,
      };
    case "review":
      return {
        title: "Waiting for team review",
        detail: "The team’s review has not verified this version yet. Press Publish again on the web once it is approved.",
        recovery: null,
        recoveryLabel: null,
        canRecheck: false,
      };
    case "failed":
      return {
        title: "Publishing did not finish",
        detail: "Check the repository on this Mac, then press Publish again on the web.",
        recovery: null,
        recoveryLabel: null,
        canRecheck: true,
      };
  }
}

export interface HostTeamState {
  id: string;
  name: string;
  live: boolean;
  accepts: boolean;
  acceptsOwn: boolean;
  runningAgents: number;
  maxAgents: number | null;
  planAgents: boolean;
  awakeWithLidClosed: boolean;
  asleep: boolean;
  projects: string[];
  problem: string | null;
  problemMessage: string | null;
}

/**
 * Why hosting that is switched on reports no team, in plain words, or null when there's nothing to explain. Rust offers
 * the engine a team only through its linked projects that have a registered folder here (matched by repository, as
 * `localProjectIds` is) and only where the person is an owner or editor (`build_places` in host.rs). With none, the
 * engine opens no presence and the server never hears from this computer, so the status would say "offline" and
 * nothing else.
 */
export function hostingIdleReason(input: {
  enabled: boolean;
  live: { online: boolean | null; teams: readonly unknown[] };
  teamProjects: readonly TeamProject[];
  teamError: string | null;
}): string | null {
  const { enabled, live, teamProjects, teamError } = input;
  if (!enabled || live.online || live.teams.length > 0) return null;
  if (teamError) return `Hosting couldn’t load your teams. ${teamError}`;
  if (!teamProjects.length) return "None of your teams has a project yet. One you join shows here.";
  const hostable = teamProjects.filter((link) => link.role === "owner" || link.role === "editor");
  if (!hostable.length) return "You can host only for teams where you’re an editor or owner.";
  if (hostable.some((link) => link.localProjectIds?.length)) return null;
  const names = [...new Set(hostable.map((link) => link.name))];
  const shown = names.slice(0, 3);
  const choices = names.length > 3
    ? `${shown.join(", ")} or another team project`
    : shown.length > 1 ? `${shown.slice(0, -1).join(", ")} or ${shown.at(-1)}` : shown[0];
  return `Hosting waits for a team project’s folder. Add a clone of ${choices} in Projects.`;
}

/** "a", "a or b", "a, b or c", "a, b, c or another …": a short list of names in a sentence. */
function nameList(names: readonly string[], joiner: "or" | "and", more: string): string {
  const unique = [...new Set(names.filter(Boolean))];
  const shown = unique.slice(0, 3);
  if (unique.length > 3) return `${shown.join(", ")} ${joiner} ${more}`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} ${joiner} ${shown.at(-1)}` : shown[0] ?? "";
}

export interface TeammateReach {
  /** Whether a teammate can choose this computer for this team's requests now (the server's own test). */
  ready: boolean;
  text: string;
}

/**
 * Whether this team's editors can send requests to this computer now, and if not, why, in plain words. It follows the
 * server's own test for listing a computer as available (`private.chat_host_available`, "mac"): a live lease for the
 * team, an offer that accepts requests now, and the project among the ones offered. Who may ask (`hostSharingRead`)
 * narrows only when it lists people: without a saved choice, every editor may ask (`private.host_asker_allowed`).
 */
export function teammateReach(input: {
  enabled: boolean;
  takeover: boolean;
  team: HostTeamState | undefined;
  /** This team's projects the person can see (`teamProjects` for this share). */
  projects: readonly TeamProject[];
  access: { limited: boolean; people: readonly string[] } | null;
}): TeammateReach {
  const { enabled, takeover, team, projects, access } = input;
  const here = THIS_HOST.inSentence;
  if (!enabled) return { ready: false, text: `Teammates can’t ask ${here} while hosting is off.` };
  if (takeover) return { ready: false, text: "Teammates can’t ask while Vixentio Bridge is hosting." };
  if (access?.limited && !access.people.length) {
    return { ready: false, text: `Teammates can’t ask: no one is chosen. Only your own requests reach ${here}.` };
  }
  const hostable = projects.filter((link) => link.role === "owner" || link.role === "editor");
  const clone = (links: readonly TeamProject[]) => `Add a clone of ${nameList(links.map((l) => l.name), "or", "another project")} in Projects`;
  if (projects.length && !hostable.length) {
    return { ready: false, text: "Teammates can’t ask: you can host only for teams where you’re an editor or owner." };
  }
  if (!team) {
    return hostable.length && !hostable.some((link) => link.localProjectIds?.length)
      ? { ready: false, text: `Teammates can’t ask yet. ${clone(hostable)}.` }
      : { ready: false, text: `Teammates can’t ask yet: ${here} isn’t connected to this team.` };
  }
  if (!team.live) {
    return { ready: false, text: team.problemMessage ?? `Teammates see ${here} as offline.` };
  }
  if (team.asleep) return { ready: false, text: `Teammates see ${here} as asleep.` };
  if (!team.accepts) return { ready: false, text: "Teammates can’t ask right now: it’s outside the hours you allow." };
  const offered = hostable.filter((link) => team.projects.includes(link.project));
  const missing = hostable.filter((link) => !team.projects.includes(link.project));
  if (hostable.length && !offered.length) return { ready: false, text: `Teammates can’t ask yet. ${clone(missing)}.` };
  const who = access?.limited ? "The people you chose" : "Every editor";
  if (missing.length) {
    return {
      ready: true,
      text: `${who} can ask for ${nameList(offered.map((l) => l.name), "and", "more")}. ${clone(missing)} to take its requests too.`,
    };
  }
  return { ready: true, text: `${who} can ask ${here} now.` };
}

export interface HostRequest {
  id: string;
  share: string;
  work: string;
  title: string;
  projectId: string;
  project: string;
  askerId: string;
  asker: string;
  team: string;
  mode: string | undefined;
  modeId: ModeID | null;
  note: string;
  isOwn: boolean;
  agentId: string;
  agent: string;
  /** The coding agent and model it runs with here, when its asker picked them. */
  backend: AgentKind | null;
  model: string;
  reviewers: boolean | null;
  expiresAt: string;
}

export function hostedAgentName(run: HostedRun): string {
  return run.backend ? agentName(run.backend) : "Agent";
}

export interface HostedRun {
  /** The product running this task. agent and agentId identify a plan slot instead. */
  backend: AgentKind | null;
  run: string;
  teamProject: string;
  id: string;
  request: string;
  share: string;
  work: string;
  projectId: string;
  project: string;
  title: string;
  asker: string;
  team: string;
  mode: string | undefined;
  modeId: ModeID | null;
  agentId: string;
  agent: string;
  state: string;
  status: StateWord | null;
  attention: string | null;
  isDraft: boolean;
  files: number;
  added: number;
  removed: number;
  model: string;
  failureCode: string | null;
  publishHoldup: PublishHoldup | null;
  pullRequestUrl: string | null;
  pullRequestNumber: number | null;
  /** Restored after a restart without its working copy: readable, but this Mac can't act on it. */
  unavailable: boolean;
  /** A decision reached this Mac and couldn't be applied; the engine applies it again when it starts. */
  answerFailed: boolean;
}

const HOSTED_ENDED = new Set(["readyForReview", "accepted", "undone", "interrupted", "cancelled", "stoppedByGuard", "undoConflict", "needsReview", "complete", "failed", "stopped"]);

/** Whether a hosted run's agent has finished its turn (ready for review, done, failed or stopped). */
export function hostedFinished(run: Pick<HostedRun, "state" | "status">): boolean {
  return HOSTED_ENDED.has(run.state) || run.status?.tone === "review" || run.status?.tone === "done" || run.status?.tone === "failed";
}

/** Teammates' runs on this computer: working now, and finished with a change to review on the team's request. */
export function hostedCounts(runs: readonly HostedRun[]): { working: number; review: number } {
  let working = 0;
  let review = 0;
  for (const run of runs) {
    if (run.status?.tone === "review" || run.state === "needsReview") review++;
    else if (!hostedFinished(run)) working++;
  }
  return { working, review };
}

/** The hosting status's lines: "1 teammate run working", "2 teammate runs to review". Nothing for none. */
export function hostedCountWords(counts: { working: number; review: number }): string[] {
  const runs = (n: number) => `${n} teammate ${n === 1 ? "run" : "runs"}`;
  return [
    ...(counts.working ? [`${runs(counts.working)} working`] : []),
    ...(counts.review ? [`${runs(counts.review)} to review`] : []),
  ];
}

export interface HostedQuestion {
  id: string;
  task: string;
  work: string;
  agent: string;
  summary: string;
  reason: string;
}

function parseIncomingItem(entry: unknown): HostRequest | null {
  const outer = row(entry);
  const inner = row(outer.request);
  const data = Object.keys(inner).length ? { ...outer, ...inner } : outer;
  const key = id(inner.id ?? outer.request ?? outer.id ?? entry);
  if (!key) return null;
  const matchedMode = mode(data.mode);
  const projectId = id(data.project);
  return {
    id: key,
    share: id(data.share),
    work: id(data.work),
    title: text(data.workTitle ?? data.title ?? row(data.work).title, 300),
    projectId,
    project: text(data.projectName ?? row(data.project).name, 200) || (!projectId ? text(data.project, 200) : ""),
    askerId: id(data.askerId ?? row(data.asker).id),
    asker: text(data.askerName ?? row(data.asker).name, 200) || (!id(data.asker) ? text(data.asker, 200) : ""),
    team: text(data.teamTitle ?? row(data.team).title, 200),
    mode: matchedMode?.word,
    modeId: matchedMode?.id ?? null,
    note: text(data.note, 400),
    isOwn: data.isOwn === true,
    agentId: id(data.agent),
    agent: text(data.agentName ?? row(data.agent).name, 200),
    backend: agentKindOf(data.backend),
    model: text(data.model, 100),
    reviewers: flag(data.changesVisible ?? data.changesVisibleToReviewers),
    expiresAt: text(data.expiresAt, 64),
  };
}

export function parseAsk(value: unknown): HostRequest | null {
  return parseIncomingItem(value);
}

function runStatus(status: string, attention: string): StateWord | null {
  if (attention === "permission" || attention === "planApproval") return taskStatusWord(status, attention);
  switch (status) {
    case "draft":
    case "readyToApply":
    case "applying":
    case "validating":
    case "needsReview":
    case "complete":
    case "failed":
    case "stopped":
    case "running":
      return taskStatusWord(status);
    case "preparing":
      return { word: "Preparing", tone: "waiting" };
    default:
      return null;
  }
}

export function parseHostState(value: unknown) {
  const data = row(value);

  const teamMap = new Map<string, HostTeamState>();
  for (const entry of list(data.teams)) {
    const t = row(entry);
    const shareId = id(t.share ?? t.team ?? t.id);
    if (!shareId || teamMap.has(shareId)) continue;
    teamMap.set(shareId, {
      id: shareId,
      name: text(t.title ?? t.name ?? t.teamTitle, 200),
      live: t.live === true,
      accepts: t.accepts === true,
      acceptsOwn: t.acceptsOwn === true,
      runningAgents: nonNegInt(t.runningAgents),
      maxAgents: optionalInt(t.maxAgents),
      planAgents: t.planAgents === true,
      awakeWithLidClosed: t.awakeWithLidClosed === true,
      asleep: t.asleep === true,
      projects: list(t.projects).map(id).filter(Boolean),
      problem: text(t.problem, 64) || null,
      problemMessage: text(t.problemMessage, 400) || null,
    });
  }
  const teams = [...teamMap.values()];

  const incomingMap = new Map<string, HostRequest>();
  for (const entry of list(data.incoming)) {
    const parsed = parseIncomingItem(entry);
    if (parsed && !incomingMap.has(parsed.id)) incomingMap.set(parsed.id, parsed);
  }

  const publishHoldups: Record<string, PublishHoldup> = {};
  for (const [taskKey, rawHoldup] of Object.entries(row(data.publishHoldups))) {
    const taskId = id(taskKey);
    const holdup = parsePublishHoldup(rawHoldup);
    if (taskId && holdup) publishHoldups[taskId] = holdup;
  }

  const taskMap = new Map<string, HostedRun>();
  for (const entry of list(data.tasks)) {
    const t = row(entry);
    const taskId = id(t.task ?? t.id);
    if (!taskId || taskMap.has(taskId)) continue;
    const matchedMode = mode(t.mode);
    const holdup = parsePublishHoldup(t.publishHoldup) ?? publishHoldups[taskId] ?? null;
    if (holdup && !publishHoldups[taskId]) publishHoldups[taskId] = holdup;
    const attention = text(t.attention, 64) || null;
    const prNumber = optionalInt(t.pullRequestNumber);
    const prUrl = text(t.pullRequestUrl, 500);
    taskMap.set(taskId, {
      id: taskId,
      run: id(t.run),
      teamProject: id(t.teamProject),
      request: id(t.request),
      share: id(t.share),
      work: id(t.work),
      projectId: id(t.project),
      project: text(t.projectName, 200),
      title: text(t.title ?? t.workTitle, 300),
      asker: text(t.askerName, 200),
      team: text(t.teamTitle, 200),
      mode: matchedMode?.word,
      modeId: matchedMode?.id ?? null,
      agentId: id(t.agent),
      agent: text(t.agentName, 200),
      backend: t.backend === undefined ? DEFAULT_AGENT : agentKindOf(t.backend),
      state: text(t.state, 64),
      status: runStatus(text(t.status ?? t.state, 64), attention ?? ""),
      attention,
      isDraft: t.isDraft === true,
      files: nonNegInt(t.files),
      added: nonNegInt(t.added),
      removed: nonNegInt(t.removed),
      model: text(t.model, 100),
      failureCode: text(t.failureCode, 64) || null,
      publishHoldup: holdup,
      pullRequestUrl: prUrl.startsWith("https://") ? prUrl : null,
      pullRequestNumber: prNumber && prNumber > 0 ? prNumber : null,
      unavailable: t.unavailable === true,
      answerFailed: t.answerFailed === true,
    });
  }

  const questionMap = new Map<string, HostedQuestion>();
  for (const entry of list(data.questions)) {
    const q = row(entry);
    const questionId = id(q.question ?? q.id);
    const taskId = id(row(q.task).id ?? q.task);
    const summary = agentWords(q.summary).trim();
    if (!questionId || !taskId || !summary || questionMap.has(questionId)) continue;
    questionMap.set(questionId, {
      id: questionId,
      task: taskId,
      work: id(q.work),
      agent: text(q.agentName, 200),
      summary,
      reason: agentWords(q.reason).trim(),
    });
  }

  const explicitSleeping = flag(data.sleeping);
  return {
    online: flag(data.online),
    sleeping: explicitSleeping ?? (teams.length > 0 ? teams.some((t) => t.asleep) : null),
    holdsWork: flag(data.holdsWork),
    answering: data.isAnswering === true,
    teams,
    incoming: [...incomingMap.values()],
    tasks: [...taskMap.values()],
    questions: [...questionMap.values()],
    publishHoldups,
  };
}

function parsePolicy(raw: unknown): HostPolicy | null {
  const p = row(raw);
  const acceptance = text(p.acceptance, 20);
  if (!["ask", "editors", "people"].includes(acceptance)) return null;
  if (!Array.isArray(p.modes) || !Array.isArray(p.people)) return null;
  const modes = p.modes.map((m) => mode(m)?.id).filter((m): m is ModeID => Boolean(m));
  if (modes.length !== p.modes.length) return null;
  const people: PolicyPerson[] = [];
  for (const entry of p.people.slice(0, 1000)) {
    const person = row(entry);
    const personId = id(person.id);
    const name = text(person.name, 200);
    if (!personId || hasControl(name)) return null;
    people.push({ id: personId, name });
  }
  let agentLimit: number | null = null;
  if ("agentLimit" in p) {
    if (p.agentLimit !== null) {
      const parsed = optionalInt(p.agentLimit);
      if (parsed === null || parsed < 1 || parsed > 1000) return null;
      agentLimit = parsed;
    }
  } else if (typeof p.maxAgents === "number" && p.maxAgents !== 2) {
    const parsed = optionalInt(p.maxAgents);
    if (parsed === null || parsed < 1 || parsed > 1000) return null;
    agentLimit = parsed;
  }
  let hours: HostHours | null = null;
  if (p.hours !== undefined && p.hours !== null) {
    const h = row(p.hours);
    const start = optionalInt(h.start);
    const end = optionalInt(h.end);
    if (start === null || end === null || start < 0 || start >= 1440 || end < 0 || end >= 1440 || start === end) {
      return null;
    }
    hours = { start, end };
  }
  const agent = p.agent === undefined || p.agent === null ? null : agentKindOf(p.agent);
  if (p.agent && (!agent || !HOSTED_AGENTS.includes(agent))) return null;
  return {
    acceptance: acceptance as HostPolicy["acceptance"],
    people,
    modes,
    agentLimit,
    hours,
    agent,
    model: agent ? text(p.model, 200) : "",
  };
}

export function parseHost(value: unknown) {
  const data = row(value);
  const policies: Record<string, HostPolicy> = {};
  for (const [target, raw] of Object.entries(row(data.policies))) {
    const key = id(target);
    if (!key) continue;
    const parsed = parsePolicy(raw);
    if (parsed) policies[key] = parsed;
  }
  return {
    supported: data.supported === true,
    moveSupported: data.moveSupported === true,
    shareReviewSupported: data.shareReviewSupported === true,
    continueWithGuidanceSupported: data.continueWithGuidanceSupported === true,
    device: id(data.device),
    enabled: data.isSharing === true,
    takeover: data.takeover === true,
    // The memory pass after a finished team request: whether this engine has one, and whether the person allows it.
    memoryPassSupported: data.memoryPassSupported === true,
    memoryPass: data.memoryPass !== false,
    policies,
    live: parseHostState(data.state),
  };
}

export function formatMinutes(minutes: number): string {
  const clamped = Math.max(0, Math.min(1439, Math.floor(minutes)));
  const h = Math.floor(clamped / 60);
  const m = clamped % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function hostError(reason: unknown): string {
  switch (reason) {
    case "bridgeRunning":
      return "Bridge is still running. Quit Bridge when its agents finish, then try again.";
    case "hostBusy":
      return "Another app or device with this name is hosting. Stop hosting there first.";
    case "hostUnavailable":
      return "The engine isn’t available for hosting.";
    case "notOnWindows":
      return NOT_ON_WINDOWS.hosting;
    case "signedOut":
    case "sessionEnded":
      return `Sign in again to host on ${THIS_HOST.inSentence}.`;
    case "offline":
      return "Can’t reach your team. Check your connection and try again.";
    case "storage":
      return `Vix Code couldn’t save the hosting settings on ${THIS_HOST.inSentence}.`;
    case "terminalUnavailable":
      return `Vix Code couldn’t open Terminal on ${THIS_HOST.inSentence}.`;
    case "run_request_decided":
      return "Someone already answered this request.";
    case "invalidInput":
      return "The hosting details have changed. Check them and try again.";
    default:
      return "Vix Code couldn’t update hosting. Try again.";
  }
}
