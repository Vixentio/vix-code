// The team, live, and "Assigned to you" (model/teamLive.ts, model/assign.ts). Rust follows the person's teams over one
// Realtime connection (`team_live`); a teammate's run starting, changing or ending reads that request's live card again
// (`workCards`, narrowed by Rust), and the work list and the team's computers with it, at most once a second per team.
// A notification hint reads the unread "assigned to you" notifications again. Without hints (an older server, no
// connection) the same reads ride the work list's 30 s poll: hints only make them sooner.

import type { AccountSummary } from "./ipc.ts";
import { assignedNotes, type AssignedNote } from "./model/assign.ts";
import { cardWorks, liveCards, liveShares, teamLiveEventOf, type LiveCard } from "./model/teamLive.ts";
import type { WorkItem } from "./model/work.ts";

export interface TeamLiveState {
  /** Whether each followed team's topic is live (joined); absent until Rust said. */
  live: Record<string, boolean>;
  /** Each request's latest live card, by work id. */
  cards: Record<string, LiveCard>;
}

export const EMPTY_TEAM_LIVE: TeamLiveState = { live: {}, cards: {} };

export interface TeamLivePorts {
  teamLive?: { follow(input: { user: string; shares: string[] } | null): Promise<void> };
  assigned?: { read(): Promise<unknown>; seen(ids: string[]): Promise<void> };
  /** The `chat` function (only `workCards` here). */
  chat?(action: string, body: Record<string, unknown>): Promise<unknown>;
  now(): number;
  watchTimers?: { schedule?(fn: () => void, ms: number): ReturnType<typeof setTimeout>; cancel?(handle: ReturnType<typeof setTimeout> | undefined): void };
}

interface View {
  account: AccountSummary | null;
  localOnly: boolean;
  teamProjects: readonly { share: string }[];
  work: { items: WorkItem[] };
  teamLive: TeamLiveState;
  assigned: AssignedNote[];
}

/** A burst of hints for one team reads at most once a second, with a trailing read. */
export const HINT_GAP = 1_000;

export function createTeamLive(
  ports: TeamLivePorts,
  get: () => View,
  patch: (change: { teamLive?: TeamLiveState; assigned?: AssignedNote[] }) => void,
  hooks: { refreshWork(): void; refreshGlance(share: string): void; goal?(share: string, goal: string): void },
) {
  const schedule = ports.watchTimers?.schedule ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancel = ports.watchTimers?.cancel ?? ((handle: ReturnType<typeof setTimeout> | undefined) => clearTimeout(handle));
  let followed = "";
  let following: { user: string; shares: string[] } | null = null;
  const pending = new Map<string, Set<string>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const lastRead = new Map<string, number>();
  let assignedReading: Promise<void> | null = null;
  let assignedAgain = false;

  function user(): string | null {
    const { account, localOnly } = get();
    return account?.signedIn && !localOnly ? account.userId : null;
  }

  /** Follows the person's teams (or stops), when who is signed in or which teams changed. */
  function sync() {
    const me = user();
    const shares = me ? liveShares(get().teamProjects, get().work.items) : [];
    const input = me && shares.length ? { user: me, shares } : null;
    const key = input ? `${input.user}:${input.shares.join(",")}` : "";
    if (key === followed) return;
    followed = key;
    following = input;
    if (!input) {
      for (const timer of timers.values()) cancel(timer);
      timers.clear();
      pending.clear();
      const { teamLive, assigned } = get();
      if (Object.keys(teamLive.live).length || Object.keys(teamLive.cards).length || assigned.length) {
        patch({ teamLive: { live: {}, cards: {} }, assigned: [] });
      }
    }
    void ports.teamLive?.follow(input).catch(() => undefined);
  }

  async function readCards(share: string, hinted: readonly string[]) {
    const works = cardWorks(hinted, get().work.items, share);
    if (!ports.chat || !works.length || !following) return;
    const who = following;
    try {
      const cards = liveCards(await ports.chat("workCards", { share, works }), ports.now());
      if (following !== who) return;
      const next = { ...get().teamLive.cards };
      for (const work of works) delete next[work];
      for (const card of cards) next[card.work] = card;
      patch({ teamLive: { ...get().teamLive, cards: next } });
    } catch {
      // Kept as last read: an older server without `workCards`, or offline. The rows keep their list state.
    }
  }

  function flush(share: string) {
    timers.delete(share);
    const hinted = [...(pending.get(share) ?? [])];
    pending.delete(share);
    lastRead.set(share, ports.now());
    hooks.refreshWork();
    hooks.refreshGlance(share);
    void readCards(share, hinted);
  }

  async function readAssigned() {
    if (!ports.assigned || !user()) return;
    if (assignedReading) { assignedAgain = true; return assignedReading; }
    const who = following?.user ?? user();
    assignedReading = (async () => {
      do {
        assignedAgain = false;
        try {
          const notes = assignedNotes(await ports.assigned!.read());
          if (user() === who) patch({ assigned: notes });
        } catch {
          // An older server or offline: the last read stays (none at first).
        }
      } while (assignedAgain);
    })().finally(() => { assignedReading = null; });
    return assignedReading;
  }

  return {
    sync,
    /** A `team-live` event from Rust. */
    event(value: unknown) {
      const event = teamLiveEventOf(value);
      if (!event || !following) return;
      if (event.kind === "notification") { void readAssigned(); return; }
      if (!following.shares.includes(event.share)) return;
      if (event.kind === "status") {
        const { teamLive } = get();
        if (teamLive.live[event.share] !== event.live) patch({ teamLive: { ...teamLive, live: { ...teamLive.live, [event.share]: event.live } } });
        return;
      }
      if (event.kind === "goal") { hooks.goal?.(event.share, event.goal); return; }
      pending.set(event.share, new Set([...(pending.get(event.share) ?? []), event.work]));
      if (timers.has(event.share)) return;
      const wait = (lastRead.get(event.share) ?? -Infinity) + HINT_GAP - ports.now();
      if (wait > 0) timers.set(event.share, schedule(() => flush(event.share), wait));
      else flush(event.share);
    },
    /** After each work list read (the polling fallback): the busy requests' cards, and the assigned notifications. */
    afterWorkList() {
      if (!following) return;
      const listed = new Set(get().work.items.map((item) => item.id));
      const { teamLive } = get();
      const kept = Object.fromEntries(Object.entries(teamLive.cards).filter(([work]) => listed.has(work)));
      if (Object.keys(kept).length !== Object.keys(teamLive.cards).length) patch({ teamLive: { ...teamLive, cards: kept } });
      for (const share of following.shares) if (!timers.has(share)) void readCards(share, []);
      void readAssigned();
    },
    readAssigned,
    /** The person opened a request they were assigned: its unread notifications are read. */
    async seen(work: string) {
      const notes = get().assigned.filter((note) => note.work === work);
      if (!notes.length || !ports.assigned) return;
      patch({ assigned: get().assigned.filter((note) => note.work !== work) });
      try {
        await ports.assigned.seen(notes.map((note) => note.id));
      } catch {
        void readAssigned();
      }
    },
    dispose() {
      for (const timer of timers.values()) cancel(timer);
      timers.clear();
      if (following) void ports.teamLive?.follow(null).catch(() => undefined);
      following = null;
      followed = "";
    },
  };
}
