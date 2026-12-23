// Which team requests this person follows or muted (model/follow.ts), read through `sharing`. One read names the
// requests with something new; the rest that could say something here are asked one by one, a few with each work list.
// An unread level counts as the usual one. An older server answers `unknown_action`: the choices are left out.

import type { AccountSummary } from "./ipc.ts";
import type { Sharing } from "./model/cloud.ts";
import { followWords, inboxLevels, readLevel, type FollowLevel, type Levels } from "./model/follow.ts";
import { notOnServer } from "./model/teamSetup.ts";

export interface FollowState {
  levels: Levels;
  /** Requests whose choice is being saved. */
  pending: string[];
  unavailable: boolean;
}

export const EMPTY_FOLLOWS: FollowState = { levels: {}, pending: [], unavailable: false };

/** How long a level that was read is believed before it's read again. */
export const FOLLOW_FRESH = 5 * 60_000;
/** At most this many requests are asked one by one after a work list. */
export const FOLLOW_READS = 12;

interface View { account: AccountSummary | null; localOnly: boolean; follows: FollowState }

export function createFollows(
  ports: { sharing?: Sharing; now(): number },
  get: () => View,
  patch: (follows: FollowState) => void,
  say: (words: string) => void,
) {
  let who: string | null = null;
  let inboxAt = -Infinity;
  const readAt = new Map<string, number>();
  const reading = new Set<string>();

  /** The person signed in now; what was read for someone else is forgotten. */
  function user(): string | null {
    const { account, localOnly, follows } = get();
    const now = account?.signedIn && !localOnly ? account.userId : null;
    if (now !== who) {
      who = now;
      inboxAt = -Infinity;
      readAt.clear();
      reading.clear();
      if (follows !== EMPTY_FOLLOWS) patch(EMPTY_FOLLOWS);
    }
    return now;
  }
  const put = (levels: Levels) => patch({ ...get().follows, levels: { ...get().follows.levels, ...levels } });

  async function read(work: string) {
    const me = user();
    if (!ports.sharing || !me || get().follows.unavailable || reading.has(work)) return;
    reading.add(work);
    const asked = ports.now();
    try {
      const level = readLevel(await ports.sharing("attentionRead", { work }), work);
      // A choice made meanwhile is newer than this read.
      if (user() !== me || (readAt.get(work) ?? -Infinity) > asked || get().follows.pending.includes(work)) return;
      readAt.set(work, asked);
      put({ [work]: level });
    } catch (error) {
      if (user() !== me) return;
      readAt.set(work, asked);
      if (notOnServer(error)) patch({ ...EMPTY_FOLLOWS, unavailable: true });
    } finally {
      reading.delete(work);
    }
  }

  return {
    /** A page or a menu shows this request: its level, unless it was read lately. */
    look(id: string) {
      const work = id.toLowerCase();
      return ports.now() - (readAt.get(work) ?? -Infinity) < 30_000 ? Promise.resolve() : read(work);
    },
    /** After a work list: the levels of `works`, the ones that matter most first. */
    async refresh(works: readonly string[]) {
      const me = user();
      if (!ports.sharing || !me || get().follows.unavailable || !works.length) return;
      const now = ports.now();
      if (now - inboxAt >= FOLLOW_FRESH) {
        inboxAt = now;
        try {
          const levels = inboxLevels(await ports.sharing("attentionInbox", {}));
          if (user() !== me) return;
          const newest = Object.entries(levels).filter(([work]) => (readAt.get(work) ?? -Infinity) <= now && !get().follows.pending.includes(work));
          for (const [work] of newest) readAt.set(work, now);
          put(Object.fromEntries(newest));
        } catch (error) {
          if (user() !== me) return;
          if (notOnServer(error)) { patch({ ...EMPTY_FOLLOWS, unavailable: true }); return; }
        }
      }
      const stale = [...new Set(works.map((work) => work.toLowerCase()))].filter((work) => now - (readAt.get(work) ?? -Infinity) >= FOLLOW_FRESH);
      for (const work of stale.slice(0, FOLLOW_READS)) await read(work);
    },
    async set(id: string, level: FollowLevel): Promise<boolean> {
      const work = id.toLowerCase();
      const me = user();
      const { follows } = get();
      if (!ports.sharing || !me || follows.unavailable || follows.pending.includes(work)) return false;
      patch({ ...follows, pending: [...follows.pending, work] });
      const done = () => patch({ ...get().follows, pending: get().follows.pending.filter((each) => each !== work) });
      try {
        const saved = readLevel(await ports.sharing("attentionSet", { work, level }), work);
        if (user() !== me) return false;
        readAt.set(work, ports.now());
        put({ [work]: saved });
        done();
        return true;
      } catch (error) {
        if (user() !== me) return false;
        done();
        say(followWords(error));
        return false;
      }
    },
  };
}
