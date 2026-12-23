// Reads a page keeps while it's open, each on its own short poll (no Realtime needed: a change reads within the tick).
// - `watchAgentChat`: a team request's messages from agents and each run's inbound policy (model/agentMessages.ts),
//   with Deliver, Discard and the policy for whoever the server lets decide.
// - `watchChangeShare`: where a run on this computer stands for the team's reviewers and the project's review rule
//   (model/teamReview.ts), with the native-confirmed switch for the team's owner.
// - `watchReviewWait`: whom a cloud run's Publish waits for (`reviewRead`). The server holds Publish; this only reads.

import {
  chatSettings, decidedMessage, decideWords, policyBody, workMessages, type AgentMessage, type ChatSettings, type InboundPolicy,
} from "./model/agentMessages.ts";
import type { Sharing } from "./model/cloud.ts";
import { readChange, type CloudChange } from "./model/cloudReview.ts";
import { changeShare, reviewRule, reviewWait, teamProjectOf, type ChangeShare, type ReviewWait } from "./model/teamReview.ts";

export interface WatchClock {
  schedule?(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
  cancel?(handle: ReturnType<typeof setTimeout> | undefined): void;
}

const reasonOf = (error: unknown) => (error as { reason?: string } | null)?.reason;

/** A poll that reads once at once, then every `every` ms, one read at a time, until disposed. */
export function poller(read: () => Promise<void>, every: number, clock: WatchClock) {
  const schedule = clock.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancel = clock.cancel ?? ((handle: ReturnType<typeof setTimeout> | undefined) => clearTimeout(handle));
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false, reading: Promise<void> | null = null;
  async function tick() {
    if (closed) return;
    cancel(timer);
    if (!reading) reading = read().finally(() => { reading = null; });
    await reading;
    if (!closed) timer = schedule(() => void tick(), every);
  }
  queueMicrotask(() => void tick());
  return {
    get closed() { return closed; },
    now: tick,
    dispose() { closed = true; cancel(timer); },
  };
}

export interface AgentChatState {
  loaded: boolean;
  messages: AgentMessage[];
  canDecide: boolean;
  settings: ChatSettings | null;
  busy: boolean;
  error: string | null;
}

export const EMPTY_AGENT_CHAT: AgentChatState = { loaded: false, messages: [], canDecide: false, settings: null, busy: false, error: null };

export function watchAgentChat(work: string, call: Sharing, update: (state: AgentChatState) => void, clock: WatchClock = {}) {
  let state = EMPTY_AGENT_CHAT;
  const set = (change: Partial<AgentChatState>) => { if (!poll.closed) update(state = { ...state, ...change }); };
  const poll = poller(async () => {
    const [messages, settings] = await Promise.all([
      call("agentMessages", { work }).then(workMessages).catch(() => null),
      call("agentChatSettings", { work }).then((answer) => chatSettings(answer, work)).catch(() => null),
    ]);
    // An older server answers neither: the page shows nothing of this.
    set({ loaded: true, ...(messages ?? {}), ...(settings ? { settings } : {}) });
  }, 20_000, clock);
  async function act(action: () => Promise<void>, words: (reason: string | undefined) => string) {
    if (state.busy) return false;
    set({ busy: true, error: null });
    try {
      await action();
      return true;
    } catch (error) {
      set({ error: words(reasonOf(error)) });
      return false;
    } finally {
      set({ busy: false });
      void poll.now();
    }
  }
  update(state);
  return {
    /** Deliver or Discard one of this request's held messages. */
    decide(message: string, deliver: boolean) {
      if (!state.canDecide || !state.messages.some((m) => m.id === message && m.status === "held")) return Promise.resolve(false);
      return act(async () => {
        const decided = decidedMessage(await call("agentMessageDecide", { message, deliver }));
        if (decided?.id !== message) throw { reason: "invalid_answer" };
        set({ messages: state.messages.map((m) => m.id === message ? decided : m) });
      }, decideWords);
    },
    /** One run's inbound policy, for whoever may manage it. */
    setPolicy(handle: string, inbound: InboundPolicy) {
      const current = state.settings?.handles.find((h) => h.id === handle);
      if (!state.settings?.canManage || !current || (current.inbound === inbound && current.source === "own")) return Promise.resolve(false);
      return act(async () => {
        set({ settings: chatSettings(await call("agentChatSettingsSet", policyBody(current, inbound)), work) });
      }, (reason) => reason === "agent_chat_not_allowed" ? "Only the request’s owner or the team’s owner sets this." : "Vix Code couldn’t change that. Try again.");
    },
    dispose: poll.dispose,
  };
}

export interface ChangeShareState {
  loaded: boolean;
  share: ChangeShare | null;
  /** The project's "Require a teammate's review before publishing"; null until read (or on an older server). */
  reviewRequired: boolean | null;
  busy: boolean;
  /** Something the last action did or why it failed, in the page's words. */
  notice: string | null;
  error: string | null;
}

export const EMPTY_CHANGE_SHARE: ChangeShareState = { loaded: false, share: null, reviewRequired: null, busy: false, notice: null, error: null };

/** A run on this computer in a team project: the work is the request's id, `project` the owner's project id. */
export function watchChangeShare(input: { work: string; share: string; project: string }, call: Sharing,
  turnOn: (share: string, project: string) => Promise<unknown>, update: (state: ChangeShareState) => void, clock: WatchClock = {}) {
  let state = EMPTY_CHANGE_SHARE;
  let teamProject: string | null = null;
  const set = (change: Partial<ChangeShareState>) => { if (!poll.closed) update(state = { ...state, ...change }); };
  const poll = poller(async () => {
    const share = await call("agentChangeList", { work: input.work }).then(changeShare).catch(() => null);
    teamProject ??= await call("agentChangeSettings", { share: input.share, project: input.project }).then(teamProjectOf).catch(() => null);
    const rule = teamProject ? await call("reviewRuleRead", { project: teamProject }).then((a) => reviewRule(a, teamProject!)).catch(() => null) : null;
    set({ loaded: true, ...(share ? { share } : {}), ...(rule ? { reviewRequired: rule.required } : {}) });
  }, 30_000, clock);
  update(state);
  return {
    /** Turns the project's switch on (the core asks natively first). A declined dialog changes nothing and says nothing. */
    async turnOn() {
      if (state.busy || state.share?.kind !== "off" || !state.share.canSet) return false;
      set({ busy: true, error: null, notice: null });
      try {
        await turnOn(input.share, input.project);
        set({ notice: "Turned on. This run’s change goes to reviewers the next time the agent finishes." });
        return true;
      } catch (error) {
        const reason = reasonOf(error);
        if (reason !== "declined") set({ error: reason === "teamOwnerOnly" ? "Only the team’s owner can turn this on." : "Vix Code couldn’t turn it on. Try again." });
        return false;
      } finally {
        set({ busy: false });
        void poll.now();
      }
    },
    dispose: poll.dispose,
  };
}

export function watchReviewWait(work: string, call: Sharing, update: (wait: ReviewWait | null) => void, clock: WatchClock = {}) {
  let closed = false;
  const poll = poller(async () => {
    const wait = await call("reviewRead", { work }).then(reviewWait).catch(() => undefined);
    if (!closed && wait !== undefined) update(wait);
  }, 15_000, clock);
  return { dispose() { closed = true; poll.dispose(); } };
}

/** A request's changes as its reviewers read them (`agentChangeList`), once; null when the server didn't answer. */
export function listSharedChanges(work: string, call: Sharing): Promise<ChangeShare | null> {
  return call("agentChangeList", { work }).then(changeShare).catch(() => null);
}

/** One agent's change with its diffs (`agentChangeRead`), checked against the run the list named. */
export function readSharedChange(work: string, change: { agent: string | null; run: string }, call: Sharing): Promise<CloudChange> {
  return call("agentChangeRead", { work, ...(change.agent ? { agent: change.agent } : {}) })
    .then((answer) => readChange(answer, { run: change.run }))
    .catch((): CloudChange => ({ kind: "failed" }));
}
