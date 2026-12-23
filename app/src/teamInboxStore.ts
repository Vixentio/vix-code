// What a team asks of this person, beside its requests (Needs you): agents' messages held for their Deliver or Discard
// (model/agentMessages.ts) and handovers waiting for their answer or sent by them (model/handovers.ts). Read with the
// work list's poll and on a notification hint; every action reads both again. The server decides who may each time;
// this store only shows what it answered and sends what the person chose.

import type { AccountSummary } from "./ipc.ts";
import { decidedMessage, decideWords, heldMessages, type AgentMessage } from "./model/agentMessages.ts";
import type { Sharing } from "./model/cloud.ts";
import { EMPTY_HANDOVERS, handoverFailure, handoverInbox, type HandoverInbox } from "./model/handovers.ts";

export interface TeamInboxState {
  held: AgentMessage[];
  handovers: HandoverInbox;
  /** Items being decided or answered now (a message's or a handover's id). */
  busy: string[];
  /** Why the last action on an item failed, by its id. */
  errors: Record<string, string>;
}

export const EMPTY_TEAM_INBOX: TeamInboxState = { held: [], handovers: EMPTY_HANDOVERS, busy: [], errors: {} };

export interface TeamInboxPorts {
  sharing?: Sharing;
  newID(): string;
}

interface View {
  account: AccountSummary | null;
  localOnly: boolean;
  teamInbox: TeamInboxState;
}

const reasonOf = (error: unknown) => (error as { reason?: string } | null)?.reason;

export function createTeamInbox(ports: TeamInboxPorts, get: () => View, patch: (teamInbox: TeamInboxState) => void) {
  let reading: Promise<void> | null = null;
  let again = false;

  function user(): string | null {
    const { account, localOnly } = get();
    return account?.signedIn && !localOnly ? account.userId : null;
  }
  const set = (change: Partial<TeamInboxState>) => patch({ ...get().teamInbox, ...change });

  /** Reads what's held and the handovers again (one read at a time; a call meanwhile reads once more after it). */
  function refresh(): Promise<void> {
    const sharing = ports.sharing;
    const who = user();
    if (!sharing || !who) {
      const { held, handovers } = get().teamInbox;
      if (held.length || handovers.waiting.length || handovers.sent.length) patch(EMPTY_TEAM_INBOX);
      return Promise.resolve();
    }
    if (reading) { again = true; return reading; }
    reading = (async () => {
      do {
        again = false;
        const [held, handovers] = await Promise.all([
          sharing("agentMessagesHeld", {}).then(heldMessages).catch(() => null),
          sharing("handoffInbox", {}).then((answer) => handoverInbox(answer, who)).catch(() => null),
        ]);
        if (user() !== who) return;
        // A failed read (an older server, offline) keeps the last one.
        set({ ...(held ? { held } : {}), ...(handovers ? { handovers } : {}) });
      } while (again);
    })().finally(() => { reading = null; });
    return reading;
  }

  async function act(item: string, action: () => Promise<void>, words: (reason: string | undefined) => string): Promise<boolean> {
    const state = get().teamInbox;
    if (state.busy.includes(item)) return false;
    const errors = Object.fromEntries(Object.entries(state.errors).filter(([id]) => id !== item));
    set({ busy: [...state.busy, item], errors });
    try {
      await action();
      return true;
    } catch (error) {
      set({ errors: { ...get().teamInbox.errors, [item]: words(reasonOf(error)) } });
      return false;
    } finally {
      set({ busy: get().teamInbox.busy.filter((id) => id !== item) });
      void refresh();
    }
  }

  return {
    refresh,
    /** Deliver (as guidance to its run) or Discard a held message. */
    decide(message: string, deliver: boolean) {
      const sharing = ports.sharing;
      if (!sharing || !get().teamInbox.held.some((m) => m.id === message)) return Promise.resolve(false);
      return act(message, async () => {
        const decided = decidedMessage(await sharing("agentMessageDecide", { message, deliver }));
        if (decided?.id !== message) throw { reason: "invalid_answer" };
        set({ held: get().teamInbox.held.filter((m) => m.id !== message) });
      }, decideWords);
    },
    /** Takes or declines a handover waiting on this person, against the revision it was shown at. */
    answer(handover: string, accept: boolean) {
      const sharing = ports.sharing;
      const waiting = get().teamInbox.handovers.waiting.find((h) => h.id === handover);
      if (!sharing || !waiting || waiting.status !== "proposed") return Promise.resolve(false);
      return act(handover, async () => {
        await sharing("handoffAnswer", { operation: ports.newID(), handoff: handover, expected: waiting.revision, accept });
        const { handovers } = get().teamInbox;
        set({ handovers: { ...handovers, waiting: handovers.waiting.filter((h) => h.id !== handover) } });
      }, handoverFailure);
    },
    /** Takes back a handover this person sent, while it still waits. */
    cancel(handover: string) {
      const sharing = ports.sharing;
      const sent = get().teamInbox.handovers.sent.find((h) => h.id === handover);
      if (!sharing || !sent || sent.status === "accepted") return Promise.resolve(false);
      return act(handover, async () => {
        await sharing("handoffCancel", { operation: ports.newID(), handoff: handover, expected: sent.revision });
        const { handovers } = get().teamInbox;
        set({ handovers: { ...handovers, sent: handovers.sent.filter((h) => h.id !== handover) } });
      }, handoverFailure);
    },
  };
}
