// A teammate's request, opened from Team work, as a page: only what the app already reads about it (the work list's row,
// and the team watch's reads in team.ts: handoff, members, guidance, and for the open page its runs, its question and its
// pull request). Nothing here asks the server anything.
import { agentName } from "./agents.ts";
import { FILES_HELD } from "./cloudFiles.ts";
import { formatVix } from "./cloud.ts";
import type { CloudPullRequest } from "./cloudReview.ts";
import type { HostedRun } from "./host.ts";
import type { TeamQuestion, TeamRun, TeamState } from "./team.ts";
import type { WorkItem } from "./work.ts";
import { workStateWord, type StateWord } from "./words.ts";

/** One run of the request as a plan row. */
export interface TeamRequestRun {
  id: string;
  /** The registry's agent id for its mark ("" draws the neutral mark). */
  agent: string;
  name: string;
  model: string;
  host: TeamRun["host"];
  status: StateWord;
  /** A running clock (no end) while it works, how long it took once it ended; null when neither is known. */
  clock: { started: number; ended: number | null } | null;
  /** What it cost, in Vix, only when its row says. */
  cost: string | null;
  /** The request's own run (the handoff's): the one its driver drives. */
  primary: boolean;
}

/** Something on the page that waits on a person, drawn as a quiet card. */
/** What the page needs of a run this Mac hosts for the request. */
export type HostedHere = Pick<HostedRun, "id" | "agentId" | "work" | "status" | "unavailable">;

export type TeamRequestNeed =
  | { kind: "offer"; id: string; revision: number; from: string }
  /** This Mac hosts the request's run: its result, questions and guidance are decided on its run page here. */
  | { kind: "hosted"; task: string; tone: StateWord["tone"]; word: string; title: string; detail: string }
  | { kind: "state"; tone: StateWord["tone"]; word: string; title: string; detail: string; question?: TeamQuestion;
      /** The person just answered here: nothing to do, on the web or anywhere. */ answered?: boolean }
  | { kind: "next"; text: string; owner: string };

export interface TeamRequestPage {
  state: StateWord;
  /** The state as a chip beside who asked, only when no card already says it. */
  chip: StateWord | null;
  asker: { name: string; you: boolean } | null;
  /** The request's own words (Markdown), or its title when it has none. */
  words: string;
  /** Its runs, newest first (the last good read when a read fails). */
  runs: TeamRequestRun[];
  /** Who drives its own run, said under that row. */
  driver: string;
  /** The first read of its runs is out. */
  reading: boolean;
  /** No run, or its runs can't be read: one sentence, and whether the web is where the next step is. */
  idle: { sentence: string; web: boolean } | null;
  /** The pull request it was published as, when the server has one. */
  pullRequest: CloudPullRequest | null;
  needs: TeamRequestNeed[];
  guidance: {
    mode: "loading" | "unavailable" | "compose" | "read";
    placeholder: string;
    /** Who decides guidance: "Ada Park drives", "You drive", "No driver"; empty until the server said. */
    driver: string;
    /** Why this person can't guide it, when they can't. */
    line: string | null;
  };
}

/** What a request's state asks of someone, and where they do it (Vix Code can't answer, review or restart it). */
const STATE_NEEDS: Record<string, { title: string; detail: string }> = {
  needs_input: { title: "The agent asked a question.", detail: "Answer it on the web, or on the computer it runs on." },
  needs_review: { title: "The result is ready for review.", detail: "This Mac doesn’t have this run. It’s reviewed where it ran: on the web for a cloud run, or on the computer that ran it." },
  changes_requested: { title: "A reviewer asked for changes.", detail: "Read the review on the web." },
  failed: { title: "The last run failed.", detail: "See what happened and start it again on the web." },
};

/** The run this Mac hosts for a request: its own run (no agent) first, else an agent's. */
export function hostedHere<T extends Pick<HostedRun, "work" | "agentId">>(tasks: readonly T[], work: string): T | null {
  const mine = tasks.filter((task) => task.work === work);
  return mine.find((task) => !task.agentId) ?? mine[0] ?? null;
}

/** States whose next step is on the run page when this Mac hosts the run (a failed one still starts again on the web). */
const HOSTED_NEEDS: Record<string, { title: string; detail: string }> = {
  needs_review: { title: "The result is on this Mac.", detail: "Accept it, ask for changes or discard it on its run page." },
  needs_input: { title: "The agent asked a question.", detail: "Answer it on its run page on this Mac." },
};

export function teamRequestPage(item: WorkItem, team: TeamState | null | undefined, hosted: HostedHere | null = null): TeamRequestPage {
  const control = team?.handoffs ?? null;
  const steering = team?.steering ?? null;
  const user = team?.user ?? null;
  const driverID = control ? control.driver : steering?.driver ?? null;
  const driverName = (control?.driver === driverID && control?.name) || (steering?.driver === driverID && steering?.driverName) ||
    team?.members.find((member) => member.user === driverID)?.name || "";
  const offer = control?.offer ?? null;
  const driver = !control && !steering ? ""
    : offer?.waitingForHost && offer.recipient === user ? "Waiting for the host to hand over"
    : !driverID ? "No driver" : driverID === user ? "You drive" : driverName ? `${driverName} drives` : "Someone drives";

  const runs = (team?.runs ?? []).map((run): TeamRequestRun => ({
    id: run.id, agent: run.agent ?? "", name: run.agent ? agentName(run.agent) : "Agent", model: run.model, host: run.host,
    status: run.status,
    clock: run.started === null ? null : run.active ? (run.status.tone === "running" ? { started: run.started, ended: null } : null)
      : run.ended !== null && run.ended >= run.started ? { started: run.started, ended: run.ended } : null,
    cost: run.costMilli === null ? null : formatVix(run.costMilli),
    primary: !!control?.run && control.run === run.id,
  }));

  const needs: TeamRequestNeed[] = [];
  if (offer && offer.recipient === user && !offer.waitingForHost) {
    needs.push({ kind: "offer", id: offer.id, revision: offer.revision, from: driverName || "A teammate" });
  }
  const state = workStateWord(item.state);
  const here = hosted ? HOSTED_NEEDS[item.state] : undefined;
  if (hosted) {
    needs.push({ kind: "hosted", task: hosted.id, tone: hosted.status?.tone ?? state.tone, word: hosted.status?.word ?? state.word,
      title: here?.title ?? "This Mac runs this request.",
      detail: hosted.unavailable ? "This Mac no longer has its working copy. Its run page keeps what happened."
        : here?.detail ?? "Its run page shows the agent’s work and its guidance." });
  }
  const asks = here ? undefined : STATE_NEEDS[item.state];
  // The question's own words, the driven run's first, in place of the card's general sentence.
  const questions = team?.questions ?? [];
  const question = questions.find((q) => q.run === control?.run) ?? questions[0];
  if (asks) {
    needs.push(item.state === "needs_input" && question
      ? { kind: "state", tone: state.tone, word: state.word, title: question.summary, detail: question.reason, question }
      : item.state === "needs_input" && team?.answered
        ? { kind: "state", tone: "running", word: "Answered", title: "Your answer went through.", detail: "The agent carries on from here.", answered: true }
        : { kind: "state", tone: state.tone, word: state.word, ...asks });
  }
  if (team?.filesHeld) needs.push({ kind: "state", tone: "needs-you", word: "Waiting", ...FILES_HELD });
  if (item.nextAction) needs.push({ kind: "next", text: item.nextAction, owner: user && item.nextActionOwnerId === user ? "You" : item.nextActionOwner ?? "" });

  const unavailable = team === undefined || team?.unavailable;
  const failed = unavailable || !!team?.runsFailed;
  const reading = !failed && (!team || !team.runs);
  const idle = failed ? { sentence: team?.problem ? `Can’t read its runs. ${team.problem}` : "Can’t read its runs right now.", web: true }
    : reading || runs.length ? null
    : item.state === "draft" ? { sentence: "Nobody has started this request yet.", web: true }
    : { sentence: "No agent is working on it right now.", web: false };

  const youDrive = !!driverID && driverID === user;
  const guidance: TeamRequestPage["guidance"] = !steering
    ? { mode: unavailable ? "unavailable" : "loading", placeholder: "", driver, line: team?.unavailable ? team.problem ?? null : null }
    : steering.canPropose
      ? { mode: "compose", placeholder: youDrive ? "Guide the agent…" : "Suggest guidance…", driver, line: null }
      : { mode: "read", placeholder: "", driver, line: `Your role in ${item.teamTitle || "this team"} can read this request, not guide it.` };

  return {
    state,
    chip: needs.some((need) => need.kind === "state" || need.kind === "hosted") ? null : state,
    asker: item.createdByName ? { name: item.createdByName, you: !!user && item.createdBy === user } : null,
    words: item.brief || item.title,
    runs,
    driver,
    reading,
    idle,
    pullRequest: team?.pullRequest ?? null,
    needs,
    guidance,
  };
}

/** Whether the page itself already has Open on the web (a state card without answers here, or a sentence whose next
 *  step is there). */
export function opensWebInPage(page: TeamRequestPage): boolean {
  return !!page.idle?.web || page.needs.some((need) => need.kind === "state" && !need.answered && !need.question?.answers.length);
}
