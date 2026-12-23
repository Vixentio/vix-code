// Presence is a short-lived list of locations. Only sharing's reads establish names, roles and control.
import type { Focus, Look, PresenceEvent } from "../ipc.ts";
import type { Sharing } from "./cloud.ts";
import { agentKindOf } from "./agentRegistry.ts";
import { guidance, openQuestions, runStateWord, steering, type CloudAnswer, type CloudQuestion, type CloudSteering, type WatchTimers } from "./cloudWatch.ts";
import { deliveredPullRequest, type CloudPullRequest } from "./cloudReview.ts";
import { moveText } from "./move.ts";
import { PICTURE_WORDS } from "./guidancePictures.ts";
import { responsibilityBody, responsibilityOf, type AssignRole } from "./assign.ts";
import { heldForFiles } from "./cloudFiles.ts";
import { cloudWords } from "./cloudWords.ts";
import { nextStepBody, openNextStep, type Handover } from "./handovers.ts";
import type { Lane } from "./request.ts";
import { requestNotes, type TeamNotes, type UnsentNote } from "./teamNotes.ts";
import type { StateWord } from "./words.ts";

export interface Member {
  user: string;
  name: string;
  /** May take control of a request (an owner or editor). */
  eligible: boolean;
  /** The team role the server answered (owner, editor, commenter, viewer). */
  role?: string;
}
interface Offer { id: string; recipient: string; name: string; revision: number; waitingForHost: boolean }
interface Handoffs {
  driver: string | null;
  name: string;
  run: string | null;
  previous: string | null;
  canTransfer: boolean;
  offer: Offer | null;
  /** Where the request's run is (its host's kind, whose it is), when it has one. */
  runHost?: { kind: string | null; user: string | null; name: string } | null;
  /** The request's next step, handed to a teammate and waiting for their answer. */
  nextStep?: Handover | null;
}
export interface TeamState {
  work: string;
  user: string;
  people: Look[];
  members: Member[];
  handoffs: Handoffs | null;
  steering: CloudSteering | null;
  moveTargets?: { run: string; agent: string | null; host: string }[];
  busy: boolean;
  error: string | null;
  unavailable: boolean;
  /** A teammate's request opened as a page reads its runs (`runSnapshot`): null until the first answer. */
  runs?: TeamRun[] | null;
  /** The last read of its runs failed; the rows are the last good answer. */
  runsFailed?: boolean;
  /** Why the last read failed, in plain words (`readProblem`); null once a read answers. */
  problem?: string | null;
  /** The open questions of its runs (`runQuestionsRead`), read while it needs input. */
  questions?: TeamQuestion[];
  /** The person answered a question from this page and no other one is open yet. */
  answered?: boolean;
  /** The pull request a published request got (`reviewRead`), read once. */
  pullRequest?: CloudPullRequest | null;
  /** Something the last action did that the person should know, not a failure (one picture went, not several). */
  notice?: string | null;
  /** The server holds its agents or its coordinator because the cloud can't open its files (cloudFiles.ts). */
  filesHeld?: boolean;
  /** People's notes to each other on the request (teamNotes.ts); null while the server doesn't offer them. */
  notes?: TeamNotes | null;
}

/** One run of a request, from `runSnapshot.runs` (`private.work_run_json`): fixed words, ids, times and numbers only. */
export interface TeamRun {
  id: string;
  /** The agent's id in the registry's words (`agentKindOf` of the run's backend); null when the run names none. */
  agent: string | null;
  /** The model, only when the run's row names one. */
  model: string;
  /** Where it runs: `cloud`, `runner` (a cloud run on the team's runners) or `mac` (someone's computer). */
  host: { kind: string | null; user: string | null; name: string };
  status: StateWord;
  /** It hasn't ended: its clock runs. */
  active: boolean;
  started: number | null;
  ended: number | null;
  /** Vix it cost (milli-Vix), only when the row carries it; never worked out from usage. */
  costMilli: number | null;
}

/** A run's open question, with the answers this person may give from this page (none: answer it on the web). */
export interface TeamQuestion extends CloudQuestion { run: string }

type Row = Record<string, unknown>;
const uuid = (value: unknown) => typeof value === "string" && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value) ? value.toLowerCase() : null;
const name = (value: unknown) => typeof value === "string" ? value.trim().slice(0, 100) : "";
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.slice(0, 500).filter(v => v && typeof v === "object") : [];

export function members(answer: unknown): Member[] {
  return rows((answer as Row)?.members).flatMap(m => {
    const user = uuid(m.user);
    const role = typeof m.role === "string" && /^[a-z]{1,16}$/.test(m.role) ? m.role : undefined;
    return user && name(m.name) ? [{ user, name: name(m.name), eligible: m.role === "owner" || m.role === "editor", ...(role ? { role } : {}) }] : [];
  });
}

export function handoffs(answer: unknown, work: string): Handoffs {
  const data = (answer as Row)?.handoffs as Row;
  if (uuid(data?.work) !== work || !Array.isArray(data.handoffs)) throw { reason: "invalid_answer" };
  const driver = uuid(data.driver);
  const last = rows(data.transfers)[0]; // newest first
  const previous = last && uuid(last.to) === driver ? uuid(last.from) : uuid(data.host);
  const open = rows(data.handoffs).find(h => uuid(h.work) === work && h.kind === "driver" &&
    (h.status === "proposed" || h.status === "accepted"));
  const id = uuid(open?.id), recipient = uuid(open?.recipient);
  const offer = open && id && recipient && typeof open.revision === "number" && Number.isSafeInteger(open.revision) && open.revision > 0
    ? { id, recipient, name: name(open.recipientName), revision: open.revision, waitingForHost: open.status === "accepted" } : null;
  const kind = typeof data.hostKind === "string" && /^[a-z_]{1,20}$/.test(data.hostKind) ? data.hostKind : null;
  return { driver, name: name(data.driverName), run: uuid(data.run), previous: previous !== driver ? previous : null,
    canTransfer: data.canTransferDriver === true && !open, offer,
    runHost: kind ? { kind, user: uuid(data.host), name: name(data.hostName) } : null,
    nextStep: openNextStep(answer, work) };
}

const ENDED = new Set(["finished", "failed", "lost", "stopped"]);
const instant = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? Date.parse(value) : null;
const whole = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;

/**
 * A request's runs, newest first as the server lists them. A planning or coordinating run isn't the request's own run
 * (`purpose`), so it isn't listed. The words come from `runStateWord` (the lane's), never a run's summaries.
 */
export function teamRuns(answer: unknown, work: string): TeamRun[] {
  const runs = (answer as Row)?.runs;
  if (!Array.isArray(runs)) throw { reason: "invalid_answer" };
  return rows(runs).flatMap((r): TeamRun[] => {
    const id = uuid(r.id), state = typeof r.state === "string" ? r.state.slice(0, 32) : "";
    if (!id || uuid(r.work) !== work || !state || r.purpose != null) return [];
    const runner = r.hostKind === "cloud" && !!r.runner;
    const kind = runner ? "runner" : r.hostKind === "cloud" || r.hostKind === "mac" ? r.hostKind : null;
    const nested = (r.cloud && typeof r.cloud === "object" ? r.cloud : {}) as Row;
    return [{
      id, agent: agentKindOf(r.backend), model: typeof r.model === "string" ? r.model.trim().slice(0, 80) : "",
      host: { kind, user: uuid(r.host), name: name(r.hostName) },
      status: runStateWord(r), active: !ENDED.has(state), started: instant(r.startedAt), ended: instant(r.endedAt),
      costMilli: whole(r.costMilli) ?? whole(nested.costMilli),
    }];
  });
}

/** What a request's runs used and cost, by run (`workProjectRead`, whose rows carry what `runSnapshot`'s don't). */
export interface RunCost { model: string; costMilli: number | null }
export function runCosts(answer: unknown, work: string): Map<string, RunCost> {
  const runs = (answer as Row)?.runs;
  return new Map(!Array.isArray(runs) ? [] : rows(runs).flatMap((r): [string, RunCost][] => {
    const id = uuid(r.id);
    return id && uuid(r.work) === work ? [[id, { model: typeof r.model === "string" ? r.model.trim().slice(0, 80) : "", costMilli: whole(r.vixMilli) }]] : [];
  }));
}

/**
 * The open questions of a request's runs. From this page a person answers only what a cloud lane answers without more
 * context, and only when the server says they may: a permission or a plan. A result (accept, revert, refine) is a
 * review of a change this page doesn't show, and Publish waits on holds it doesn't read, so those go to the web.
 */
export function teamQuestions(answer: unknown): TeamQuestion[] {
  return openQuestions(((answer as Row)?.questions ?? {}) as Row).map((question) =>
    question.kind === "permission" || question.kind === "plan" ? question : { ...question, answers: [] });
}

/** Never publish an engine thread id. The primary run has no agent, so use its shared work id. */
export function laneID(lane: Lane | undefined): string | null {
  return lane?.cloud?.agentId ?? lane?.thread?.cloud?.agent ?? lane?.thread?.cloud?.work ?? null;
}

export function viewers(team: TeamState, lane?: Lane) {
  const users = new Map<string, Look>();
  for (const look of team.people) {
    if (lane && (!look.lane || look.lane !== laneID(lane))) continue;
    users.set(look.user, look);
  }
  return Array.from(users.values(), look => ({
    ...look, name: team.members.find(m => m.user === look.user)?.name ||
      (look.user === team.user ? "You" : look.user === team.handoffs?.driver && team.handoffs.name || look.user.slice(0, 8)),
  }));
}

/** Who else is writing now, or null. In a lane: whoever writes to that lane, or to the request as a whole. */
export function typingLine(team: TeamState, lane?: Lane): string | null {
  const typing = new Set(team.people.flatMap((look) =>
    look.typing && look.user !== team.user && (!lane || !look.lane || look.lane === laneID(lane)) ? [look.user] : []));
  const names = viewers(team).flatMap((person) => (typing.has(person.user) ? [person.name] : []));
  if (!names.length) return null;
  return names.length > 2 ? `${names.length} people are typing…` : `${names.join(" and ")} ${names.length > 1 ? "are" : "is"} typing…`;
}

// A driver’s guidance can be applied automatically. Only offer a request to people who can suggest but cannot decide.
export function moveTargets(value: unknown, work: string, user: string) {
  return rows((value as Row)?.runs).flatMap(r => {
    const run = uuid(r.id), agent = uuid(r.agent), host = uuid(r.host);
    return run && uuid(r.work) === work && host && host !== user && r.hostKind === "mac" && r.source !== "terminal" &&
      r.state === "running" && (r.agent == null || agent)
      ? [{ run, agent, host: name(r.hostName) }] : [];
  });
}

/** Why a read of a request failed, from the error's code only: never a server message. */
export function readProblem(error: unknown): string {
  switch ((error as { reason?: unknown } | null)?.reason) {
    case "timeout": return "Your team didn’t answer in time.";
    case "offline": return "Can’t reach your team. Check your connection.";
    case "sessionEnded": return "Sign in again to read it.";
    case "work_not_found":
    case "work_not_allowed":
    case "team_role_not_allowed": return "You can’t read this request any more.";
    default: return "Your team’s answer couldn’t be read.";
  }
}

/** How long the whole set of page reads may take before a stalled poll fails. */
const READ_DEADLINE_MS = 20_000;

interface Options extends WatchTimers {
  moveProject?: string;
  focus: Focus;
  call: Sharing;
  track: (focus: Focus | null) => void;
  update: (team: TeamState) => void;
  refreshRuns: () => void;
  // Plans also receive work-level guidance. Between runs there is no lane watcher.
  readGuidance: () => boolean;
  newID: () => string;
  now: () => number;
  /**
   * A teammate's request opened as a page (never a list's rows): each poll also reads its runs, and while it needs
   * input (`asks`, or a run waiting on a permission) its questions; once published, its pull request, once.
   */
  page?: { asks: () => boolean; published: () => boolean; waiting?: () => Promise<unknown> };
  /** Notes to the team that haven't gone yet, kept beyond this watch; absent: kept while it lasts. */
  unsentNotes?: { get(): readonly UnsentNote[]; set(notes: readonly UnsentNote[]): void };
  /** Tests can use a shorter deadline for a poll. */
  readDeadlineMs?: number;
}

/** Someone who stops writing for this long isn't typing any more. */
const TYPING_MS = 5_000;

/** How many ticks an open, published request asks for its pull request before it stops asking. */
const PULL_REQUEST_TRIES = 5;

export function watchTeam({
  focus, call, track, update, refreshRuns, readGuidance, newID, now, moveProject, page, unsentNotes,
  visibilityTarget = typeof document === "undefined" ? null : document,
  schedule = setTimeout, cancel = clearTimeout, readDeadlineMs = READ_DEADLINE_MS,
}: Options) {
  // The whole poll has one budget. A slow read must not give every later read another 20 seconds.
  let expires = 0;
  const read: Sharing = (action, body) => new Promise((resolve, reject) => {
    const remaining = expires - Date.now();
    const timeout = () => reject({ reason: "timeout" });
    if (remaining <= 0) return timeout();
    const deadline = setTimeout(timeout, remaining);
    try {
      call(action, body).then(resolve, reject).finally(() => clearTimeout(deadline));
    } catch (error) {
      clearTimeout(deadline);
      reject(error);
    }
  });
  const { share, work, user } = focus;
  let state: TeamState = { work, user, members: [], people: [], handoffs: null, steering: null,
    busy: false, error: null, unavailable: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let hintTimer: ReturnType<typeof setTimeout> | undefined;
  let typingTimer: ReturnType<typeof setTimeout> | undefined;
  /** The lane the person writes to (null: the request); undefined while they don't. */
  let typingAt: string | null | undefined;
  let lastHint = -Infinity;
  let closed = false, polling = false, again = false, joined = false, pullRequestTries = 0;
  let generation = 0, nextMembers = 0, nextAttend = 0, nextWaiting = 0, nextCosts = 0;
  /** What the page's runs cost, and the runs and states it was read for: a run says its Vix once it has ended. */
  let costs: ReadonlyMap<string, RunCost> = new Map(), costsOf = "";
  const visible = () => !closed && visibilityTarget?.visibilityState !== "hidden";
  function set(change: Partial<TeamState>) {
    if (!closed) update(state = { ...state, ...change });
  }
  let unsent: readonly UnsentNote[] = [];
  const notes = requestNotes({ work, call, newID, now, update: (notes) => set({ notes }),
    kept: unsentNotes ?? { get: () => unsent, set: (next) => { unsent = next; } } });
  /** Tells the others only when it changes: a keystroke sends nothing by itself. */
  function setTyping(on: boolean, lane = focus.lane) {
    cancel(typingTimer);
    typingTimer = on && joined ? schedule(() => setTyping(false), TYPING_MS) : undefined;
    const next = on ? lane : undefined;
    if (!joined || next === typingAt) return;
    typingAt = next;
    // With lanes side by side, the message goes to the box's lane, not always the one being followed.
    track(on ? { ...focus, lane, typing: true } : focus);
  }
  function leave() {
    if (joined) track(null);
    joined = false;
    cancel(typingTimer);
    typingAt = undefined;
    if (state.people.length) set({ people: [] });
  }
  async function poll(initialPage = false) {
    // WebKit can report a hidden document before the window appears. Read an opened page once
    // even then, but keep presence, attendance and recurring polls limited to a visible window.
    if (closed || (!initialPage && !visible())) return;
    if (polling) { again = true; return; }
    polling = true;
    expires = Date.now() + readDeadlineMs;
    cancel(timer);
    const epoch = generation;
    try {
      const snapshot = handoffs(await read("handoffSnapshot", { work }), work);
      if (closed || (!initialPage && !visible()) || generation !== epoch) return;
      set({ handoffs: snapshot, unavailable: false, problem: null });
      if (visible() && !joined) {
        joined = true;
        track(focus);
      }
      if (now() >= nextMembers) {
        nextMembers = now() + 60_000;
        void call("teamMembers", { share }).then(answer => {
          if (state.handoffs) set({ members: members(answer) });
        }, () => {
          nextMembers = 0;
          set({ members: [] });
        });
      }
      void notes.tick();
      if (visible() && snapshot.run && snapshot.driver === user && now() >= nextAttend) {
        nextAttend = now() + 30_000;
        void call("steerAttend", { work }).catch(() => undefined);
      }
      // One runSnapshot a poll: the page's rows and the move targets read the same answer.
      let runSnapshot: Promise<unknown> | undefined;
      const readRuns = () => runSnapshot ??= read("runSnapshot", { work });
      if (page) await readPage(readRuns, epoch);
      if (readGuidance()) {
        const result = steering(await read("steerSnapshot", { work }), work);
        if (epoch === generation) {
          set({ steering: result });
          if (moveProject && result.canPropose && !result.canDecide) {
            const targets = await Promise.all([
              read("cloudProjectRead", { share, project: moveProject }), readRuns(),
            ]).then(([value, snapshot]) => {
              const project = (value as Row)?.project as Row | undefined;
              return project?.enabled === true && project.available === true &&
                uuid(project.share) === share && uuid(project.projectID) === moveProject
                ? moveTargets(snapshot, work, user) : [];
            }).catch(() => []);
            if (epoch === generation) set({ moveTargets: targets });
          } else set({ moveTargets: [] });
        }
      }
    } catch (error) {
      if (epoch !== generation) return;
      const reason = (error as { reason?: string })?.reason;
      if (["work_not_found", "work_not_allowed", "team_role_not_allowed", "sessionEnded"].includes(reason ?? "")) {
        leave();
        nextMembers = 0;
        notes.clear();
        set({ handoffs: null, steering: null, members: [], ...(page ? { runs: null, questions: [], pullRequest: null } : {}) });
      }
      set({ unavailable: true, problem: readProblem(error) });
    } finally {
      polling = false;
      if (visible()) timer = schedule(() => void poll(), again ? 100 : state.unavailable ? 15_000 : 5_000);
      again = false;
    }
  }
  const withCost = (run: TeamRun): TeamRun => {
    const cost = costs.get(run.id);
    return cost ? { ...run, model: run.model || cost.model, costMilli: run.costMilli ?? cost.costMilli } : run;
  };
  /** Reads the runs' models and Vix when a run appears or ends. The rows never wait for it. A failed read is tried again in
   *  half a minute, and so is one of a cloud run that just ended: its Vix settles a moment after it. */
  function readCosts(runs: readonly TeamRun[], epoch: number) {
    const of = runs.map((run) => `${run.id}:${run.active}`).join();
    if (!moveProject || !of || of === costsOf || now() < nextCosts) return;
    nextCosts = now() + 30_000;
    void call("workProjectRead", { share, project: moveProject }).then((answer) => {
      if (epoch !== generation) return;
      costs = runCosts(answer, work);
      const settling = runs.some((run) => run.host.kind === "cloud" && run.ended !== null && now() - run.ended < 120_000 && !costs.get(run.id)?.costMilli);
      if (!settling) { costsOf = of; nextCosts = 0; }
      if (state.runs) set({ runs: state.runs.map(withCost) });
    }, () => undefined);
  }
  /** The page's reads after the handoff read answered (so the person still reads this request). A failed read keeps
   *  what the last one answered and says so; it never ends the watch. */
  async function readPage(readRuns: () => Promise<unknown>, epoch: number) {
    if (!page) return;
    try {
      const runs = teamRuns(await readRuns(), work);
      if (epoch === generation) set({ runs: runs.map(withCost), runsFailed: false });
      readCosts(runs, epoch);
    } catch (error) {
      if (epoch === generation) set({ runsFailed: true, problem: readProblem(error) });
    }
    if (page.waiting && now() >= nextWaiting) {
      nextWaiting = now() + 30_000;
      void page.waiting().then((answer) => {
        const held = heldForFiles(answer);
        if (epoch === generation) set({ filesHeld: held.coordinator || held.agents.length > 0 });
      }, () => undefined);
    }
    if (page.asks() || state.runs?.some(run => run.status.tone === "needs-you")) {
      try {
        const questions = teamQuestions(await read("runQuestionsRead", { work }));
        if (epoch === generation) set(questions.length ? { questions, answered: false } : { questions });
      } catch {
        // Kept as last read; before any answer the card keeps its own words and points to the web.
      }
    } else if (state.questions?.length || state.answered) set({ questions: [], answered: false });
    // Asked until it answers with a pull request, a few ticks at most: the number can arrive after the state does, and
    // one failed read shouldn't hide it for the whole visit.
    if (pullRequestTries < PULL_REQUEST_TRIES && !state.pullRequest && page.published()) {
      pullRequestTries += 1;
      try {
        const found = deliveredPullRequest(await read("reviewRead", { work }));
        if (epoch === generation && typeof found === "object") set({ pullRequest: found });
      } catch {
        // Tried again on a later tick.
      }
    }
  }
  function visibility() {
    cancel(timer);
    if (visible()) void poll();
    else {
      cancel(hintTimer);
      hintTimer = undefined;
      leave();
    }
  }
  // A burst of hints should produce at most one round of reads per second, with a trailing read.
  function refreshHint() {
    hintTimer = undefined;
    if (!joined) return;
    lastHint = now();
    notes.hint();
    refreshRuns();
    void poll();
  }
  async function mutate(action: () => Promise<void>) {
    if (closed || state.busy) return false;
    set({ busy: true, error: null, notice: null });
    try {
      await action();
      return true;
    } catch (error) {
      set({ error: cloudWords(error) });
      return false;
    } finally {
      generation++;
      set({ busy: false });
      if (!closed) {
        refreshRuns();
        void poll();
      }
    }
  }
  const actions = guidance(() => ({ work, agent: null, steering: state.steering }), newID,
    async (action, body) => set({ steering: steering(await call(action, body), work) }));

  visibilityTarget?.addEventListener("visibilitychange", visibility);
  update(state);
  queueMicrotask(() => void poll(!!page));
  return {
    move(next: Focus) {
      if (focus.tab === next.tab && focus.lane === next.lane) return;
      cancel(typingTimer);
      typingAt = undefined;
      focus = next;
      if (joined) track(next);
    },
    typing: setTyping,
    event(event: PresenceEvent) {
      if (!joined || event.share !== share || event.work !== work) return;
      if (event.people) set({ people: event.people });
      // A run's live hint (`work:` topic, `run`) reads its runs again, like the person's own `user:` hint.
      if ((event.hint || event.run) && hintTimer === undefined) {
        const delay = lastHint + 1000 - now();
        if (delay > 0) hintTimer = schedule(refreshHint, delay);
        else refreshHint();
      }
    },
    answer(id: string, revision: number, accept: boolean) {
      const offer = state.handoffs?.offer;
      if (!offer || offer.waitingForHost || offer.id !== id || offer.recipient !== user || offer.revision !== revision) return false;
      return mutate(async () => {
        const result = await call("handoffAnswer", { operation: newID(), handoff: id, expected: revision, accept });
        set({ handoffs: handoffs(result, work) });
      });
    },
    offer(recipient: string) {
      if (!state.handoffs?.canTransfer || recipient === user || recipient === state.handoffs.driver ||
          !state.members.some(m => m.user === recipient && m.eligible)) return false;
      return mutate(async () => {
        const result = await call("handoffPropose", { handoff: newID(), work, schema: 1, kind: "driver", recipient, note: "" });
        set({ handoffs: handoffs(result, work) });
      });
    },
    /** Hands the request's next step to a teammate who may take it (a commenter or above), in one line; they accept or
     *  decline it. Never while one waits. */
    handOver(recipient: string, words: string) {
      const body = nextStepBody(work, recipient, words, newID(), user);
      const member = state.members.find(m => m.user === recipient);
      if (!body || !state.handoffs || state.handoffs.nextStep || !member || !member.role || member.role === "viewer") return false;
      return mutate(async () => {
        set({ handoffs: handoffs(await call("handoffPropose", body), work) });
      });
    },
    askMove(run: string) {
      const target = state.moveTargets?.find(t => t.run === run);
      if (!target || !state.steering?.canPropose || state.steering.canDecide) return false;
      return mutate(async () => {
        await guidance(() => ({ work, agent: target.agent, steering: state.steering }), newID,
          async (action, body) => set({ steering: steering(await call(action, body), work) })).propose(moveText);
      });
    },
    /** Answers a run's question from the page, only with an answer the server said this person may give. */
    answerQuestion(question: string, answer: CloudAnswer) {
      const asked = state.questions?.find(q => q.id === question);
      if (!asked || !asked.answers.includes(answer)) return false;
      return mutate(async () => {
        const result = (await call("runQuestionAnswer", { question, answer }) as Row)?.question as Row | undefined;
        if (uuid(result?.id) !== question || uuid(result?.run) !== asked.run || (result?.status !== "answered" && result?.status !== "done")) {
          throw { reason: "invalid_answer" };
        }
        // The request's state still says it waits until the list reads it again: say the answer went through meanwhile.
        set({ questions: (state.questions ?? []).filter(q => q.id !== question), answered: true });
      });
    },
    /**
     * Suggests (or, for the driver, sends) guidance; `pictures` uploads the composer's pictures first and answers their
     * ids (model/guidancePictures.ts). A server that takes one picture per guidance sends the first alone, and says so.
     */
    propose: (body: string, pictures?: () => Promise<string[]>) => mutate(async () => {
      const sent = await actions.propose(body, pictures ? await pictures() : []);
      if (sent.firstOnly) set({ notice: PICTURE_WORDS.firstOnly });
    }),
    /** Gives the next step or the outcome to `person` (null: nobody), from the request's latest snapshot; a change made
     *  meanwhile reads it again once. `onWork` gets the request's row the server answered. */
    assign: (role: AssignRole, person: string | null, onWork: (row: unknown) => void) => mutate(async () => {
      for (let attempt = 0; ; attempt++) {
        const current = responsibilityOf(await call("workSnapshot", { work }), work);
        const body = responsibilityBody(work, current, role, person, newID());
        if (!body) return;
        try {
          const answer = await call("workSetResponsibility", body) as Row;
          onWork(answer?.work);
          return;
        } catch (error) {
          if (attempt > 0 || (error as { reason?: string })?.reason !== "stale_revision") throw error;
        }
      }
    }),
    decide: (id: string, accept: boolean, revision: number) => mutate(() => actions.decide(id, accept, revision)),
    notes,
    dispose() {
      closed = true;
      visibilityTarget?.removeEventListener("visibilitychange", visibility);
      cancel(timer);
      cancel(hintTimer);
      leave();
    },
  };
}
