// Teammates' guidance for the runs this computer hosts (model/hostGuidance.ts): the store reads each hosted request's
// steering (`steerSnapshot`) while hosting is on, and sends the driver's answer (`steerDecide`). Accepted guidance
// reaches the agent through the engine's own inbox for the run, never from here.
import { steering, type CloudSteering } from "./model/cloudWatch.ts";
import { guidanceError, pendingGuidance } from "./model/hostGuidance.ts";
import { hostedFinished, type HostedRun } from "./model/host.ts";
import { answerResult, handBacks, readHostedReview, resultActions, resultProblem, reviewRun, type Decision, type HostedReview } from "./model/hostReview.ts";
import type { Ports, State } from "./store.ts";

interface ResultState {
  pending?: "share" | "continue";
  version?: string;
  attempt?: number;
  error?: string;
}

export interface HostGuidanceState {
  /** Shared by Needs you and the run page, scoped to the exact ended run. */
  results: Record<string, ResultState>;
  /** The server run by local task, including the ID released at review. */
  runs: Record<string, string>;
  /** Questions after review, grouped by work and then by run. */
  questions: Record<string, ReturnType<typeof handBacks>>;
  /** Works whose last steering read failed. */
  unread: string[];
  /** Each hosted request's steering, by work id. */
  steering: Record<string, CloudSteering>;
  /** Guidance ids with an answer on its way. */
  busy: string[];
  errors: Record<string, string>;
}

export const emptyHostGuidance: HostGuidanceState = { results: {}, runs: {}, questions: {}, unread: [], steering: {}, busy: [], errors: {} };

export const GUIDANCE_POLL_MS = 15_000;

export function createHostGuidance(
  ports: Pick<Ports, "sharing" | "newID" | "watchTimers" | "host">,
  get: () => Pick<State, "account" | "host" | "localOnly" | "hostGuidance">,
  patch: (change: Partial<HostGuidanceState>) => void,
  refreshHost?: () => Promise<void>,
) {
  const schedule = ports.watchTimers?.schedule ?? setTimeout;
  const cancel = ports.watchTimers?.cancel ?? clearTimeout;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let identity = "";

  let user: string | null = null;
  /** Done runs whose guidance was read with nothing waiting: not read again (a new run of the request is). */
  let settled = new Set<string>();

  /** A done run whose teammate's guidance still waits for a decision: it stays read until someone decides it. A done
   *  run listed without its guidance read yet (after a restart) is read once to find out. */
  function waiting(task: HostedRun): boolean {
    if (!settled.has(task.id) && !get().hostGuidance.steering[task.work]) return true;
    const { steering, runs } = get().hostGuidance;
    const known = steering[task.work];
    return !!known && pendingGuidance({ ...task, run: task.run || runs[task.id] || "" }, known).length > 0;
  }

  function openTasks(): HostedRun[] {
    const { account, host, localOnly } = get();
    if (!account?.signedIn || localOnly || !host.enabled || host.takeover || !ports.sharing) return [];
    return host.live.tasks.filter(t => t.work && (!hostedFinished(t) || t.status?.tone === "review" || waiting(t)));
  }

  function signature(tasks: HostedRun[]) {
    const { account } = get();
    const owner = account?.signedIn ? account.userId : null;
    return JSON.stringify([owner, tasks.map(t => [t.id, t.work, t.run, t.status?.tone === "review"])]);
  }

  async function recover(task: HostedRun, epoch: number) {
    try {
      const run = reviewRun(await ports.sharing!("runSnapshot", { work: task.work }), task);
      if (epoch === generation && run) patch({ runs: { ...get().hostGuidance.runs, [task.id]: run } });
    } catch {
      // Steering still works for the request while its run ID is unavailable.
    }
  }

  function current(task: HostedRun) {
    const live = openTasks().find(t => t.id === task.id && t.work === task.work && t.state === task.state);
    if (!live || !task.run || get().hostGuidance.runs[task.id] !== task.run) throw { reason: "stale_run" };
    return ports.sharing!;
  }

  async function readQuestions(work: string, epoch: number) {
    try {
      const byRun = handBacks(await ports.sharing!("workHandBacks", { work }), work);
      if (epoch === generation) patch({ questions: { ...get().hostGuidance.questions, [work]: byRun } });
    } catch {
      // Keep any question already shown. The next pass retries the read.
    }
  }

  /** Marks the done runs of a request that its fresh guidance leaves nothing to decide on. */
  function settle(work: string, snapshot: ReturnType<typeof steering>) {
    const { runs } = get().hostGuidance;
    for (const task of openTasks()) {
      if (task.work === work && hostedFinished(task) && task.status?.tone !== "review" &&
          !pendingGuidance({ ...task, run: task.run || runs[task.id] || "" }, snapshot).length) settled.add(task.id);
    }
  }

  async function read(work: string, epoch: number) {
    try {
      const snapshot = steering(await ports.sharing!("steerSnapshot", { work }), work);
      if (epoch !== generation) return;
      // Before the patch: it runs `sync`, which stops watching these runs and forgets their guidance. A run not marked by
      // then looks unread again, and is read again at once, without end.
      settle(work, snapshot);
      const { steering: latest, unread } = get().hostGuidance;
      patch({ steering: { ...latest, [work]: snapshot }, unread: unread.filter(id => id !== work) });
    } catch {
      const { unread } = get().hostGuidance;
      if (epoch === generation && !unread.includes(work)) patch({ unread: [...unread, work] });
    }
  }

  function sync() {
    const tasks = openTasks();
    const wanted = [...new Set(tasks.map(task => task.work))];
    const { account, hostGuidance } = get();
    const owner = account?.signedIn ? account.userId : null;
    const key = signature(tasks);
    if (key === identity) return;
    identity = key;
    cancel(timer);
    const epoch = ++generation;
    const previous = user === owner ? hostGuidance : emptyHostGuidance;
    if (user !== owner) settled = new Set();
    user = owner;
    const reviews = [...new Set(tasks.filter(t => t.status?.tone === "review").map(t => t.work))];
    const questions = Object.fromEntries(Object.entries(previous.questions).filter(([work]) => reviews.includes(work)));
    const kept = Object.fromEntries(Object.entries(previous.steering).filter(([work]) => wanted.includes(work)));
    const runs: Record<string, string> = {};
    for (const task of tasks) {
      // The lease ends at review: the run's ID stays with the task through review, and while its guidance waits.
      const run = task.run || previous.runs[task.id];
      if (run) runs[task.id] = run;
    }
    const results = Object.fromEntries(tasks.flatMap(task => {
      const result = previous.results[task.run];
      return result && task.status?.tone === "review" ? [[task.run, result]] : [];
    }));
    patch({ runs, results, questions, steering: kept, unread: previous.unread.filter(work => wanted.includes(work)),
      errors: wanted.length ? previous.errors : {}, busy: wanted.length ? previous.busy : [] });
    if (!wanted.length) return;
    async function pass() {
      if (epoch !== generation) return;
      // The snapshot has no local task ID. Never guess between multiple tasks for the same work and agent.
      const missing = tasks.filter(t => !get().hostGuidance.runs[t.id] && t.status?.tone === "review" &&
        tasks.filter(other => t.work === other.work && t.agentId === other.agentId).length === 1);
      await Promise.all([...wanted.map(work => read(work, epoch)), ...reviews.map(work => readQuestions(work, epoch)),
        ...missing.map(task => recover(task, epoch))]);
      if (epoch !== generation) return;
      // A done run's guidance decided meanwhile (or one that just started waiting) changes what's read.
      if (signature(openTasks()) !== identity) sync();
      else timer = schedule(pass, GUIDANCE_POLL_MS);
    }
    void pass();
  }

  return {
    sync,
    async act(task: HostedRun, action: "share" | "continue") {
      const { host, account, hostGuidance } = get();
      const live = openTasks().find(t => t.id === task.id && t.run === task.run && t.work === task.work);
      const before = hostGuidance.results[task.run];
      const snapshot = hostGuidance.unread.includes(task.work) ? undefined : hostGuidance.steering[task.work];
      if (!ports.host || !live || host.pending || host.live.answering || before?.pending || before?.attempt ||
          (action === "share" && before?.version) || !resultActions(live, host, snapshot)[action]) return;
      const update = (result: ResultState) => patch({ results: { ...get().hostGuidance.results, [task.run]: result } });
      const pending = { ...before, pending: action, error: undefined };
      update(pending);
      let result: ResultState;
      try {
        result = action === "share"
          ? { version: (await ports.host.shareReview(task.id, task.run)).version }
          : { ...before, error: undefined, attempt: (await ports.host.continueWithGuidance(task.id, task.run)).attempt };
      } catch (error) {
        result = { ...before, error: resultProblem(error) };
      }
      if (get().account !== account || get().hostGuidance.results[task.run] !== pending) return;
      update(result);
      void refreshHost?.();
      if (result.error) {
        void read(task.work, generation);
        void readQuestions(task.work, generation);
      }
    },
    async review(task: HostedRun) {
      const call = current(task);
      const host = ports.host;
      return readHostedReview(call, task, get().hostGuidance.questions[task.work],
        host?.finalMessage ? () => host.finalMessage(task.id, task.run) : undefined);
    },
    async answer(task: HostedRun, result: NonNullable<HostedReview["result"]>, decision: Decision, note?: string) {
      return answerResult(current(task), task, result, decision, note);
    },
    dispose() {
      generation++;
      cancel(timer);
    },
    /** Accepts or declines a teammate's guidance for a hosted request, as its driver. */
    async decide(work: string, instruction: string, accept: boolean): Promise<boolean> {
      const { account, hostGuidance } = get();
      const item = hostGuidance.steering[work]?.instructions.find((entry) => entry.id === instruction);
      if (!ports.sharing || !account?.signedIn || !item || item.status !== "received" || hostGuidance.busy.includes(instruction)) {
        return false;
      }
      if (!hostGuidance.steering[work]?.canDecide) return false;
      const errors = Object.fromEntries(Object.entries(hostGuidance.errors).filter(([id]) => id !== instruction));
      patch({ busy: [...hostGuidance.busy, instruction], errors });
      let done = false;
      try {
        await ports.sharing("steerDecide", { operation: ports.newID(), instruction, expected: item.revision, accept });
        done = true;
      } catch (error) {
        if (get().account === account) patch({ errors: { ...get().hostGuidance.errors, [instruction]: guidanceError(error) } });
      }
      if (get().account !== account) return false;
      // Read the request's guidance again either way: a stale answer shows the guidance as it is now.
      if (openTasks().some(t => t.work === work)) await read(work, generation);
      if (get().account !== account) return false;
      patch({ busy: get().hostGuidance.busy.filter((id) => id !== instruction) });
      return done;
    },
  };
}
