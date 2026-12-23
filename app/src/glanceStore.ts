// The team at a glance, by team (its share): the month's Vix and the team's computers, read through `sharing` (Rust
// narrows both, `src-tauri/src/backend.rs`). Read when the app already reads team state: with the team work list
// (every 30 s while the window shows, and on focus), when a view shows another team, and after a cloud run of the team
// ends. Never more often than once in `GLANCE_FRESH` for a team, except after a run ends.

import type { AccountSummary } from "./ipc.ts";
import type { Sharing } from "./model/cloud.ts";
import { computers, monthMeter, type Computer, type MonthMeter } from "./model/glance.ts";
import type { Request } from "./model/request.ts";

export interface TeamGlance {
  /** Null when the server gave no month figure (or refused): the meter is left out. */
  meter: MonthMeter | null;
  /** Null when the list couldn't be read: the computers line is left out. */
  computers: Computer[] | null;
  loadedAt: number;
}

export type Glance = Record<string, TeamGlance>;

export const GLANCE_FRESH = 30_000;
/** At most this many teams are read for the Team work page's headers. */
export const GLANCE_TEAMS = 10;

type View = { kind: string; id?: string; item?: { share: string } };

/** The team of what is on screen: a cloud request's, a request shared with its team, or a team request opened read-only. */
export function teamInView(state: { view: View; requests: Record<string, Request> }): string | null {
  const { view } = state;
  if (view.kind === "shared") return view.item?.share || null;
  if (view.kind !== "thread" || !view.id) return null;
  const request = state.requests[view.id];
  if (request?.cloud?.share) return request.cloud.share;
  return request?.localTeam?.status === "shared" ? request.localTeam.share : null;
}

export function createGlance(
  ports: { sharing?: Sharing; now(): number },
  get: () => { account: AccountSummary | null; glance: Glance },
  patch: (share: string, value: TeamGlance) => void,
) {
  const reading = new Set<string>();

  async function refresh(share: string | null, force = false) {
    const { account, glance } = get();
    const call = ports.sharing;
    if (!share || !account?.signedIn || !call || reading.has(share)) return;
    const before = glance[share];
    if (!force && before && ports.now() - before.loadedAt < GLANCE_FRESH) return;
    reading.add(share);
    try {
      const [meter, list] = await Promise.all([
        call("creditBalanceRead", { share }).then(monthMeter, () => null),
        call("teamProjectStatus", { share }).then((answer) => computers(answer, account.userId), () => null),
      ]);
      // A sign-out or another account meanwhile: this team's figures aren't theirs.
      if (get().account === account) patch(share, { meter, computers: list, loadedAt: ports.now() });
    } finally {
      reading.delete(share);
    }
  }

  return { refresh };
}
