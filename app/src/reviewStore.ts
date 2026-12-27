// Takes what a review found further (model/findings.ts holds the states and decides): to the agent whose work it is about,
// to another one that looks again, and to those who build on what changed. A message goes the way every other to an agent
// does (`tell`), so it changes nothing about what that agent may do, and one that can't go is no message that went.

import { changedBrief, justTold, linesBrief, moveTo, nextMoves, putBack, repairBrief, settling, type Finding } from "./model/findings.ts";
import { isFinalPass, laneStage, type Request } from "./model/request.ts";
import type { Ports, State } from "./store.ts";

export function createReviews(
  ports: Pick<Ports, "newID" | "now">,
  read: () => Pick<State, "requests">,
  hooks: {
    save(request: Request): void;
    /** Starts the agents of a request that can start. */
    start(request: string): void;
    /** A message of Vix Code's own to an agent; false when it couldn't go. */
    tell(thread: string, words: string): Promise<boolean>;
    /** Words an agent at work can do without: nothing comes of it when it takes none now. */
    mention(thread: string, words: string): Promise<void>;
    /** Nobody was reached: what follows from that. */
    again(request: string): void;
  },
) {
  /** `asks`: it was only asked for its lines, of what it had itself or of what it `looked` at. */
  async function repair(id: string, thread: string, words: string, findings: readonly Finding[], { asks = false, looked = false } = {}) {
    if (await hooks.tell(thread, words)) return;
    const request = read().requests[id], lane = request?.lanes.find(({ threadId }) => threadId === thread);
    if (!request || !lane) return;
    // It is at something else since: it gets this when that turn ends.
    if (justTold(lane) || laneStage(lane, request.lanes) === "running") return asks ? undefined : hooks.save(putBack(request, new Set(findings.map((finding) => finding.id)), ports.now()));
    hooks.save(moveTo(request, new Set(findings.map((finding) => finding.id)), looked ? { state: "asks", at: ports.now(), words: "It was put right, but nobody could say whether it holds." } : { state: "open", at: ports.now(), by: thread, words: "It couldn’t be passed on to the agent whose work it is." }));
    hooks.again(id);
  }

  return {
    /** An agent's turn ended: what it said of findings is read, and what follows is begun. True while an agent is at one, so
     *  nothing is made of the request's work yet. */
    settled(id: string): boolean {
      const request = read().requests[id];
      if (!request) return false;
      const { request: next, moves } = nextMoves(request, ports.now(), ports.newID);
      if (next !== request) hooks.save(next);
      for (const move of moves) {
        if (move.kind === "repair") void repair(id, move.lane.threadId, repairBrief(move.findings, isFinalPass(move.lane)), move.findings);
        else if (move.kind === "lines") void repair(id, move.lane.threadId, linesBrief(move.findings, !!move.lane.rechecks), move.findings, { asks: true, looked: !!move.lane.rechecks });
        else if (move.kind === "changed") for (const lane of move.lanes) void hooks.mention(lane.threadId, changedBrief(move.name, move.findings));
      }
      if (moves.some(({ kind }) => kind === "recheck")) hooks.start(id);
      return moves.some(({ kind }) => kind !== "changed") || settling(next);
    },
  };
}
