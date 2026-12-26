// Requests on another Mac over SSH, as the window shows them (docs/remote-agents.md). Pure: the IPC is a port, so it's
// tested without Tauri. A request there is a machine and a thread together (`RemoteRef`), kept here and never among the
// local requests: nothing written for those finds it, and nothing here takes a local request's id. What a machine says
// is applied to that machine's own requests alone. The core checks everything again (src-tauri/src/remote.rs).

import { agentKindOf } from "../model/agents.ts";
import { taskStatusWord, type ModeID, type StateWord } from "../model/words.ts";
import { answeredTask, apply, copyBranch, failedStart, idOf, isRunning, newThread, notice, openQuestions, said, stopSettled, taskInfo, type Thread } from "../model/thread.ts";

export interface RemoteRef { machine: string; thread: string }

/** All that can be asked about a request there (`Ask` in remote.rs). */
export type RemoteAsk =
  | { ask: "answer"; question: string; answer: RemoteAnswer }
  | { ask: "approvePlan" | "stop" | "archive" | "diff" | "turns" }
  | { ask: "steer"; text: string }
  | { ask: "resume"; text: string | null }
  | { ask: "fileDiff"; path: string }
  | { ask: "turnDiff"; turn: number }
  | { ask: "turnFileDiff"; turn: number; path: string }
  | { ask: "rewind"; turn: number; preview: boolean };
export type RemoteAnswer = "allowOnce" | "alwaysAllow" | "deny";

/** What a machine is and whether this version's engine is there. */
export interface RemoteLook { refused: string | null; ready: boolean; size: number; folder: string }
export interface RemoteAgent { kind: string; name: string; version: string | null; asksFirst: boolean }
export interface RemoteStart { folder: string; instruction: string; mode: ModeID; agent: string }

export interface RemotePort {
  connected(): Promise<string[]>;
  check(machine: string): Promise<RemoteLook>;
  setUp(machine: string): Promise<RemoteLook>;
  removeEngine(machine: string): Promise<void>;
  connect(machine: string): Promise<{ agents: unknown; lanes: unknown }>;
  disconnect(machine: string): Promise<void>;
  start(machine: string, thread: string, start: RemoteStart): Promise<{ branch?: unknown; copy?: unknown }>;
  ask(ref: RemoteRef, ask: RemoteAsk): Promise<unknown>;
  known(machine: string): Promise<unknown>;
  keep(machine: string, known: unknown): Promise<void>;
  now(): number;
  newId(): string;
  later(run: () => void, ms: number): void;
}

/** new: not asked yet. refused: it can't run agents. setUp: the engine isn't there. off: not connected. away: it
 *  couldn't be reached, or the connection ended. */
export type RemotePhase = "new" | "looking" | "refused" | "setUp" | "copying" | "connecting" | "on" | "off" | "away" | "removing";

export interface RemoteRequest {
  ref: RemoteRef;
  /** The folder on that machine, as the person typed it. Words for the page only. */
  folder: string | null;
  mode: ModeID | null;
  /** Where its copy is there. Words for the page too: no command takes it. */
  copy: string | null;
  thread: Thread;
  /** What the lists and notifications outside its own pages call it: an id made here, so none holds a thread's id from
   *  another machine (attention.ts). */
  notice: string;
  /** The finished event (`remoteEvent`) the person has already looked at. */
  read?: string;
  /** The machine's engine doesn't list it (any more), or its copy went. */
  gone?: true;
}

export interface RemoteMachine {
  phase: RemotePhase;
  /** Why it's refused or away, or what the last action couldn't do. */
  words: string | null;
  look: RemoteLook | null;
  percent: number;
  agents: RemoteAgent[];
  /** Newest first. */
  order: string[];
  requests: Record<string, RemoteRequest>;
  /** When it was last connected; what's shown is from then while it isn't. */
  seen: number | null;
  /** The connection ended while an agent worked: said once, by its newest such request, until Connect works. */
  lost?: { notice: string; at: number; read?: true } | null;
}

const FRESH: RemoteMachine = { phase: "new", words: null, look: null, percent: 0, agents: [], order: [], requests: {}, seen: null };
const MODE_IDS = new Set<string>(["auto", "alwaysAsk", "bypassPermissions"]);
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** What's kept of each: enough to read back while the machine is away. */
const KEPT_REQUESTS = 50;
const KEPT_ITEMS = 300;
export const STOPPED_THERE = "The connection ended, so the agent stopped there. Its changes so far are kept. Resume to go on.";

type Raw = Record<string, unknown>;
const raw = (value: unknown): Raw => (value && typeof value === "object" ? (value as Raw) : {});
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null => (typeof value === "string" ? value : null);
const mode = (value: unknown): ModeID | null => (MODE_IDS.has(String(value)) ? (value as ModeID) : null);
const words = (error: unknown): string => {
  const { reason, message } = raw(error);
  return typeof reason === "string" && typeof message === "string" ? message : "That didn’t work. Try again.";
};

function agentsOf(value: unknown): RemoteAgent[] {
  return list(value).flatMap((item) => {
    const { kind, name, version, asksFirst } = raw(item);
    if (typeof kind !== "string" || typeof name !== "string") return [];
    return [{ kind, name, version: typeof version === "string" ? version : null, asksFirst: asksFirst !== false }];
  });
}

/** Questions the engine no longer waits on are answered; the one it does wait on (`open`) stays or arrives. */
function settle(thread: Thread, open: Raw | null, now: number): Thread {
  const id = open ? idOf(open.question) : null;
  const items = thread.items.map((item) => (item.kind === "question" && !item.resolved && item.id !== id ? { ...item, resolved: true } : item));
  const settled = { ...thread, items, stopping: false };
  return open ? apply(settled, "thread.question", open, now) : settled;
}

/** What was kept by the last run, checked: a request without its own id, or another machine's, is left out. */
export function keptRequests(machine: string, value: unknown, newId: () => string): Pick<RemoteMachine, "order" | "requests" | "seen"> {
  const { seen, requests } = raw(value);
  const kept: RemoteMachine["requests"] = {};
  for (const item of list(requests).slice(0, KEPT_REQUESTS)) {
    const { folder, thread, gone, copy, notice, read, mode: chosen } = raw(item);
    const saved = raw(thread) as unknown as Thread;
    if (!UUID.test(String(saved.id)) || !Array.isArray(saved.items) || typeof saved.instruction !== "string") continue;
    kept[saved.id] = {
      ref: { machine, thread: saved.id }, folder: text(folder), mode: mode(chosen), copy: text(copy), thread: { ...saved, stopping: false },
      notice: UUID.test(String(notice)) ? String(notice) : newId(), ...(typeof read === "string" ? { read } : {}),
      ...(gone === true ? { gone } : {}),
    };
  }
  return { order: Object.keys(kept), requests: kept, seen: typeof seen === "number" ? seen : null };
}

/** The engine there was asked what it has: its lanes over what was known. */
export function reconcile(machine: string, before: RemoteMachine, lanes: unknown, now: number, newId: () => string): Pick<RemoteMachine, "order" | "requests"> {
  const requests: RemoteMachine["requests"] = {};
  for (const value of list(lanes)) {
    const lane = raw(value);
    const id = idOf(lane.thread);
    if (!UUID.test(id)) continue;
    const task = lane.task ? taskInfo(raw(lane.task)) : null;
    const known = before.requests[id];
    const name = typeof lane.name === "string" ? lane.name : "Project";
    const base = known?.thread ?? { ...newThread(id, "", name, task?.title ?? name, task?.at ?? now), ...(agentKindOf(lane.agent) ? { agent: agentKindOf(lane.agent)! } : {}) };
    // An event that came while the list was on its way is newer than the list.
    const older = !!base.task?.at && !!task?.at && base.task.at > task.at;
    const wasRunning = !!known && isRunning(known.thread);
    let thread = settle({ ...base, ...copyBranch(lane.branch), ...(task && !older ? { task } : {}) }, lane.question ? raw(lane.question) : null, now);
    if (lane.stopped === true && wasRunning && !isRunning(thread)) thread = notice(thread, "info", STOPPED_THERE, now);
    requests[id] = {
      ref: { machine, thread: id }, folder: known?.folder ?? null, mode: mode(lane.mode) ?? known?.mode ?? null, copy: text(lane.copy) ?? known?.copy ?? null, thread,
      notice: known?.notice ?? newId(), ...(known?.read ? { read: known.read } : {}),
      ...(typeof lane.missing === "string" ? { gone: true } : {}),
    };
  }
  // One the engine doesn't list isn't there. It stays readable until the person removes it.
  for (const [id, request] of Object.entries(before.requests)) if (!requests[id]) requests[id] = { ...request, gone: true, thread: settle(request.thread, null, now) };
  const order = Object.keys(requests).sort((a, b) => requests[b]!.thread.createdAt - requests[a]!.thread.createdAt);
  return { order, requests };
}

/** A request's state in a word. While its machine isn't connected, work reads as last seen, never as done or failed. */
export function remoteWord(machine: Pick<RemoteMachine, "phase">, request: RemoteRequest): StateWord {
  const { thread } = request;
  if (request.gone) return { word: "No longer there", tone: "draft" };
  if (failedStart(thread)) return taskStatusWord("failed");
  if (machine.phase !== "on" && isRunning(thread)) return { word: "Not known", tone: "waiting" };
  return taskStatusWord(thread.task?.status ?? "", openQuestions(thread).length ? "permission" : thread.task?.attention);
}

export const remoteTitle = (thread: Thread) => thread.task?.title ?? thread.instruction.split("\n")[0]!.slice(0, 120);

/** What there is to tell about a request, and a signature that changes only when there's something new: the same turn read
 *  again after a Reconnect or a restart isn't. */
export function remoteEvent(machine: Pick<RemoteMachine, "lost">, request: RemoteRequest): { kind: "needsYou" | "needsReview" | "failed" | "away"; signature: string } | null {
  const { thread, notice } = request;
  if (request.gone) return null;
  if (machine.lost?.notice === notice) return { kind: "away", signature: `away:${machine.lost.at}` };
  const turn = thread.turnStartedAt ?? 0;
  const asked = openQuestions(thread).map((question) => question.id).sort();
  if (asked.length) return { kind: "needsYou", signature: `needsYou:${asked.join(",")}` };
  if (thread.task?.attention === "planApproval") return { kind: "needsYou", signature: `plan:${turn}` };
  if (failedStart(thread) || thread.task?.status === "failed") return { kind: "failed", signature: `failed:${turn}` };
  return thread.task?.status === "needsReview" ? { kind: "needsReview", signature: `needsReview:${turn}` } : null;
}

/** Whether what the person writes goes to the agent as a message, or starts it again after a stop. */
export function resumes(request: RemoteRequest): boolean {
  const state = request.thread.task?.state;
  return state === "interrupted" || state === "cancelled";
}

export function createRemotes(port: RemotePort) {
  let machines: Readonly<Record<string, RemoteMachine>> = {};
  const drafts = new Map<string, { folder: string; text: string }>();
  const reading = new Map<string, Promise<void>>();
  const saving = new Set<string>();
  /** Grows when a machine is dropped: an answer still on its way from the old one is then nobody's. */
  const eras = new Map<string, number>();
  const eraOf = (machine: string) => eras.get(machine) ?? 0;
  let sheet: { machine: string; what: "setUp" | "remove" } | null = null;
  let version = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const get = (machine: string): RemoteMachine => machines[machine] ?? FRESH;
  const set = (machine: string, change: Partial<RemoteMachine>) => {
    machines = { ...machines, [machine]: { ...get(machine), ...change } };
    notify();
  };
  const save = (machine: string) => {
    if (saving.has(machine)) return;
    saving.add(machine);
    port.later(() => {
      saving.delete(machine);
      const { order, requests, seen } = get(machine);
      if (!machines[machine]) return;
      const kept = order.slice(0, KEPT_REQUESTS).map((id) => {
        const { folder, mode: chosen, copy, thread, notice, read, gone } = requests[id]!;
        return { folder, mode: chosen, copy, notice, read, thread: { ...thread, items: thread.items.length > KEPT_ITEMS ? [thread.items[0]!, ...thread.items.slice(1 - KEPT_ITEMS)] : thread.items }, ...(gone ? { gone } : {}) };
      });
      void port.keep(machine, { seen, requests: kept }).catch(() => undefined);
    }, 1000);
  };
  /** Changes one request of one machine; nothing when that machine doesn't have it. */
  const update = ({ machine, thread }: RemoteRef, change: (thread: Thread) => Thread) => {
    const { requests } = get(machine);
    const request = requests[thread];
    if (!request) return;
    set(machine, { requests: { ...requests, [thread]: { ...request, thread: change(request.thread) } } });
    save(machine);
  };
  const forget = ({ machine, thread }: RemoteRef) => {
    const { order, requests } = get(machine);
    const { [thread]: _, ...left } = requests;
    set(machine, { order: order.filter((id) => id !== thread), requests: left });
    save(machine);
  };
  const busy = (machine: string) => ["looking", "copying", "connecting", "removing"].includes(get(machine).phase);
  /** One long step of a machine at a time; what went wrong is said on its page. */
  async function step(machine: string, phase: RemotePhase, work: () => Promise<Partial<RemoteMachine>>): Promise<void> {
    if (busy(machine)) return;
    const era = eraOf(machine);
    set(machine, { phase, words: null, percent: 0 });
    try {
      const change = await work();
      if (eraOf(machine) === era) set(machine, change);
    } catch (error) {
      if (eraOf(machine) !== era) return;
      const { reason } = raw(error);
      set(machine, { phase: reason === "remoteNotSetUp" ? "setUp" : reason === "remoteUnsupported" ? "refused" : "away", words: words(error) });
    }
  }
  const looked = (look: RemoteLook): Partial<RemoteMachine> =>
    look.refused ? { look, phase: "refused", words: look.refused } : { look, phase: look.ready ? "off" : "setUp" };
  /** Asks about one request there; its failure is a line in the conversation, or `null` when the caller says it. */
  async function ask(ref: RemoteRef, what: RemoteAsk, answered?: (answer: unknown) => void): Promise<boolean> {
    try {
      const answer = await port.ask(ref, what);
      answered?.(answer);
      return true;
    } catch (error) {
      update(ref, (thread) => notice({ ...thread, stopping: false }, "failed", words(error), port.now()));
      return false;
    }
  }

  const store = {
    version: () => version,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    machine: get,
    all: () => machines,
    /** The request a notice is about: the one way back from the lists and notifications to a machine and a thread. */
    named(notice: string): RemoteRef | null {
      for (const machine of Object.values(machines)) for (const request of Object.values(machine.requests)) if (request.notice === notice) return request.ref;
      return null;
    },
    /** The person looked at these: what finished, or the connection that ended, needn't wait for them any more. */
    saw(notices: ReadonlySet<string>) {
      for (const [id, machine] of Object.entries(machines)) for (const request of Object.values(machine.requests)) {
        const event = notices.has(request.notice) ? remoteEvent(machine, request) : null;
        if (event?.kind === "away" && !machine.lost!.read) set(id, { lost: { ...machine.lost!, read: true } });
        if ((event?.kind !== "failed" && event?.kind !== "needsReview") || request.read === event.signature) continue;
        set(id, { requests: { ...get(id).requests, [request.ref.thread]: { ...request, read: event.signature } } });
        save(id);
      }
    },
    request: ({ machine, thread }: RemoteRef): RemoteRequest | undefined => get(machine).requests[thread],
    /** Reads what was kept, once; a machine that's still connected (the window was reloaded) says what it has now. */
    load(machine: string): Promise<void> {
      const again = reading.get(machine);
      if (again) return again;
      const era = eraOf(machine);
      const read = (async () => {
        const kept = keptRequests(machine, await port.known(machine).catch(() => null), port.newId);
        if (eraOf(machine) !== era) return;
        if (!get(machine).order.length) set(machine, kept);
        if ((await port.connected().catch((): string[] => [])).includes(machine)) await store.connect(machine);
      })();
      reading.set(machine, read);
      return read;
    },
    /** The person opened the machine's page: look at it, and connect when it's ready. Once; after that they press. */
    async open(machine: string): Promise<void> {
      await store.load(machine);
      if (get(machine).phase !== "new") return;
      await store.look(machine);
      if (get(machine).phase === "off") await store.connect(machine);
    },
    look: (machine: string) => step(machine, "looking", async () => looked(await port.check(machine))),
    async setUp(machine: string): Promise<void> {
      sheet = null;
      await step(machine, "copying", async () => looked(await port.setUp(machine)));
      if (get(machine).phase === "off") await store.connect(machine);
    },
    connect: (machine: string) => step(machine, "connecting", async () => {
      const { agents, lanes } = await port.connect(machine);
      save(machine);
      return { phase: "on", lost: null, agents: agentsOf(agents), seen: port.now(), ...reconcile(machine, get(machine), lanes, port.now(), port.newId) };
    }),
    async disconnect(machine: string): Promise<void> {
      if (get(machine).phase !== "on") return;
      set(machine, { phase: "off", words: null, seen: port.now() });
      save(machine);
      await port.disconnect(machine).catch(() => undefined);
    },
    async removeEngine(machine: string): Promise<void> {
      sheet = null;
      await step(machine, "removing", async () => {
        await port.removeEngine(machine);
        return { phase: "setUp", lost: null };
      });
    },
    /** The machine was taken off the list, or its address changed: nothing shown of it holds any more. */
    drop(machine: string) {
      const { [machine]: _, ...left } = machines;
      machines = left;
      eras.set(machine, eraOf(machine) + 1);
      reading.delete(machine);
      drafts.delete(machine);
      notify();
    },
    sheet: () => sheet,
    showSheet(next: typeof sheet) {
      sheet = next;
      notify();
    },
    draft: (machine: string) => drafts.get(machine) ?? { folder: "", text: "" },
    setDraft(machine: string, change: Partial<{ folder: string; text: string }>) {
      drafts.set(machine, { ...store.draft(machine), ...change });
      notify();
    },

    /** What the core heard from a machine: it changes that machine's own requests and nothing else. */
    hear(event: unknown) {
      const { machine, method, params } = raw(event);
      if (typeof machine !== "string" || typeof method !== "string" || !machines[machine]) return;
      const said = raw(params);
      if (method === "remote.copying") {
        if (get(machine).phase === "copying") set(machine, { percent: Math.min(100, Number(said.percent) || 0) });
      } else if (method === "remote.away") {
        const { phase, order, requests, lost } = get(machine);
        const working = phase === "on" ? order.find((id) => !requests[id]!.gone && isRunning(requests[id]!.thread)) : undefined;
        set(machine, { lost: working ? { notice: requests[working]!.notice, at: port.now() } : lost, phase: "away", words: typeof said.message === "string" ? said.message : null, seen: port.now() });
        save(machine);
      } else update({ machine, thread: idOf(said.thread) }, (thread) => apply(thread, method, said, port.now()));
    },

    /** Starts a request there; its reference once it's listed (it may still fail, which its page says). */
    start(machine: string, start: RemoteStart, onRefused: (words: string) => void): RemoteRef | null {
      if (get(machine).phase !== "on") return null;
      const id = port.newId();
      const ref = { machine, thread: id };
      const name = start.folder.replace(/\/+$/, "").split("/").pop() || start.folder;
      const { order, requests } = get(machine);
      const thread = newThread(id, "", name, start.instruction, port.now(), agentKindOf(start.agent) ?? undefined);
      set(machine, { order: [id, ...order], requests: { ...requests, [id]: { ref, folder: start.folder, mode: start.mode, copy: null, thread, notice: port.newId() } } });
      port.start(machine, id, start).then(
        ({ branch, copy }) => {
          const made = get(machine).requests[id];
          if (made) set(machine, { requests: { ...get(machine).requests, [id]: { ...made, copy: text(copy), thread: { ...made.thread, ...copyBranch(branch) } } } });
          save(machine);
        },
        (error) => {
          // Nothing was made there, so the words go back to the form; a connection that ended tells on Reconnect.
          if (raw(error).reason === "remoteAway") return;
          forget(ref);
          onRefused(words(error));
        },
      );
      return ref;
    },
    /** A message while it works or waits for review; after a stop, it starts the agent again. */
    async send(ref: RemoteRef, text: string): Promise<boolean> {
      const request = store.request(ref);
      if (!request) return false;
      const message = text.trim();
      const resume = resumes(request);
      if (message) update(ref, (thread) => said(thread, message, port.now()));
      return ask(ref, resume ? { ask: "resume", text: message || null } : { ask: "steer", text: message });
    },
    answer: (ref: RemoteRef, question: string, answer: RemoteAnswer) => ask(ref, { ask: "answer", question, answer }),
    approvePlan: (ref: RemoteRef) => ask(ref, { ask: "approvePlan" }),
    async stop(ref: RemoteRef): Promise<boolean> {
      if (store.request(ref)?.thread.stopping) return true;
      update(ref, (thread) => ({ ...thread, stopping: true }));
      return ask(ref, { ask: "stop" }, (answer) => {
        const task = answeredTask(answer);
        if (task) update(ref, (thread) => stopSettled(apply(thread, "thread.task", task, port.now())));
      });
    },
    /** Its copy and branch there go with it. One that isn't there any more only leaves the list. */
    async remove(ref: RemoteRef): Promise<boolean> {
      const request = store.request(ref);
      if (request && !request.gone && request.thread.task && !await ask(ref, { ask: "archive" })) return false;
      forget(ref);
      return true;
    },
    /** What changed, its diffs and its turns: the answer, or the sentence to show. */
    async read(ref: RemoteRef, what: RemoteAsk): Promise<{ answer: unknown } | { problem: string }> {
      try {
        return { answer: await port.ask(ref, what) };
      } catch (error) {
        return { problem: words(error) };
      }
    },
  };
  return store;
}
export type Remotes = ReturnType<typeof createRemotes>;
