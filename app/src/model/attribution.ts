// Which message of a conversation changed what: for Review, which shows the whole change of all of them. Read from the
// turns the engine kept of each agent's copy, never from what an agent says of itself. Pure.

import { askedAt, exchangeAt, exchangeNow, wentOn } from "./exchange.ts";
import { contenders } from "./race.ts";
import { instructionTitle, type Lane, type Request } from "./request.ts";
import type { LaneTurns } from "./turns.ts";

export interface Round {
  /** The message's place among the conversation's. */
  index: number;
  title: string;
  /** Each file once, with the agent that changed it last. */
  files: { path: string; thread: string }[];
}

/** The message a turn of an agent's belongs to: the last one it worked for that was sent before the turn ended. An agent
 *  that is stopped by the next message still finished what the one before asked. */
function messageOf(request: Request, lane: Lane, endedAt: number): number {
  let of = lane.exchange ?? 0;
  for (let index = of + 1; index <= exchangeNow(request); index += 1) {
    if (wentOn(request, index, lane.threadId) && askedAt(request, index) <= endedAt) of = index;
  }
  return of;
}

/** What each message changed, in order, without those that changed nothing. `published`: the files the pull request
 *  changes, when they are known. A file a later message changed again stands under both. */
export function roundsOf(request: Request, turns: Record<string, LaneTurns | undefined>, published?: readonly string[]): Round[] {
  const files = new Map<number, Map<string, string>>();
  const made = contenders(request).flatMap((lane) => (lane.writes && !lane.gone ? (turns[lane.threadId]?.turns ?? []).map((turn) => ({ lane, turn })) : []));
  for (const { lane, turn } of made.sort((a, b) => a.turn.at - b.turn.at)) {
    if (turn.state !== "current") continue;
    const changed = turn.files.filter(({ path }) => !turns[lane.threadId]!.reverted?.includes(path) && (!published || published.includes(path)));
    if (!changed.length) continue;
    const of = messageOf(request, lane, turn.at), there = files.get(of) ?? new Map<string, string>();
    for (const { path } of changed) there.set(path, lane.threadId);
    files.set(of, there);
  }
  return [...files].sort(([a], [b]) => a - b).map(([index, changed]) => {
    const { proposal, instruction } = exchangeAt(request, index);
    return {
      index, title: (proposal && proposal.status !== "unclear" && proposal.title) || instructionTitle(instruction),
      files: [...changed].map(([path, thread]) => ({ path, thread })).sort((a, b) => a.path.localeCompare(b.path)),
    };
  });
}
