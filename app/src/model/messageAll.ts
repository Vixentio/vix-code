// One message to every agent of a request at once: who gets it, and why the others don't, by the composer's own rule
// (steering.ts). Pure; the store sends it lane by lane, so each agent's chat shows it as any other message.

import { takesFollowUp } from "./publication.ts";
import { contenders } from "./race.ts";
import type { Lane, Request } from "./request.ts";
import { canSteer, steerBlocked } from "./steering.ts";
import { delivered } from "./pushOnly.ts";

export interface MessageAll {
  gets: Lane[];
  not: { lane: Lane; why: string }[];
}

/** One that hasn't begun gets the words by itself: in its first ones (`Lane.told`), or after its first turn when those are
 *  on their way already. */
export const hearsLater = (lane: Lane): boolean => !lane.cloud && !lane.cancelled && !lane.gone && (!lane.started || !!lane.thread?.creating);

/** `followUps`: the engine adds rounds to a published pull request (`followUpsHere`). `plans`: it takes a change to a plan. */
export function messageAll(request: Request, followUps: boolean, plans = false): MessageAll {
  const result: MessageAll = { gets: [], not: [] };
  const publication = request.publication;
  // A race that was decided goes on as its winner's alone.
  for (const lane of contenders(request)) {
    if (lane.cancelled) continue;
    const followUp = takesFollowUp(request, lane, followUps);
    const cloud = !!lane.cloud || !!lane.thread?.cloud;
    const held = cloud ? null : publication?.status === "publishing" ? `${lane.name}’s change is being published.`
      : delivered(publication) && !followUp ? `${lane.name}’s change is published.` : null;
    if (!held && canSteer(lane, followUp, plans)) result.gets.push(lane);
    else result.not.push({ lane, why: held ?? (hearsLater(lane) ? `${lane.name} gets it ${lane.started ? "after its first turn" : "when it starts"}.` : null) ?? steerBlocked(lane, followUp, plans) ?? "" });
  }
  return result;
}

/** It's worth offering once a request has more than one agent. */
export const offersMessageAll = (request: Request) => contenders(request).filter((lane) => !lane.cancelled).length > 1;
