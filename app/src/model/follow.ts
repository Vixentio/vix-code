// Following and muting a team request, for this person alone (the `sharing` function's `attention*` actions;
// supabase/functions/_shared/sharing/attention.ts). The server decides which of its own notifications a level lets
// through; here the same rule holds for Needs you and this computer's notifications: a followed request brings its news,
// a muted one doesn't, and neither ever hides something that waits for this person's own answer.

import type { Request } from "./request.ts";
import type { WorkItem } from "./work.ts";

export type FollowLevel = "follow" | "default" | "mute";
export type Levels = Readonly<Record<string, FollowLevel>>;

type Row = Record<string, unknown>;
const uuid = (value: unknown) =>
  typeof value === "string" && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value) ? value.toLowerCase() : null;

function levelOf(value: unknown): [string, FollowLevel] | null {
  const row = (value ?? {}) as Row;
  const work = uuid(row.work);
  return work && (row.level === "follow" || row.level === "default" || row.level === "mute") ? [work, row.level] : null;
}

/** `attentionRead` and `attentionSet`: the request's level. Throws `invalid_answer` for another request's, or none. */
export function readLevel(answer: unknown, work: string): FollowLevel {
  const level = levelOf((answer as Row | null)?.attention);
  if (!level || level[0] !== work.toLowerCase()) throw { reason: "invalid_answer" };
  return level[1];
}

/** `attentionInbox`: the levels of the requests with something new. A muted one is named only when it waits on the person. */
export function inboxLevels(answer: unknown): Record<string, FollowLevel> {
  const items = (answer as Row | null)?.items;
  return Object.fromEntries((Array.isArray(items) ? items.slice(0, 100) : []).map(levelOf).filter((each) => each !== null));
}

/** The team's request a request here is: a cloud request's, or one made here and shared with the team (it keeps its id). */
export function workOfRequest(request: Pick<Request, "id" | "cloud" | "localTeam">): string | null {
  if (request.cloud) return uuid(request.cloud.work);
  return request.localTeam?.status === "shared" ? uuid(request.id) : null;
}

export const isMuted = (levels: Levels | undefined, work: string | null | undefined) => !!work && levels?.[work.toLowerCase()] === "mute";

/** What a followed request's state is worth telling: its result to review, a stop, or that it's settled. */
export function followedEvent(state: string): "needsReview" | "failed" | "update" | null {
  if (state === "needs_review") return "needsReview";
  if (state === "failed") return "failed";
  return state === "accepted" || state === "delivered" ? "update" : null;
}

/** Teammates' requests this person follows, for notifications. Theirs here and the ones this computer runs bring their
 *  own news already (`known`, by the team request's id). */
export function followedWork(items: readonly WorkItem[], levels: Levels, known: ReadonlySet<string>): WorkItem[] {
  return items.filter((item) => levels[item.id.toLowerCase()] === "follow" && !known.has(item.id.toLowerCase()));
}

/** The two choices a request's menu offers at a level, each with the level it sets. */
export function followChoices(level: FollowLevel): { label: string; title: string; level: FollowLevel }[] {
  const follow = "Tells you when it’s ready for review, fails or is done";
  const mute = "Leaves out its news. Anything that waits for your answer still reaches you";
  return [
    level === "follow" ? { label: "Stop following", title: "Back to the usual news", level: "default" } : { label: "Follow", title: follow, level: "follow" },
    level === "mute" ? { label: "Unmute", title: "Back to the usual news", level: "default" } : { label: "Mute", title: mute, level: "mute" },
  ];
}

/** Why a level couldn't be set, in words. */
export function followWords(error: unknown): string {
  const reason = (error as { reason?: unknown } | null)?.reason;
  switch (reason) {
    case "work_not_found": case "team_role_not_allowed": return "You can’t see this request any more, so it can’t be followed or muted.";
    case "offline": return "You’re offline. Follow or mute it once you’re back.";
    case "sessionEnded": return "Sign in again to follow or mute requests.";
    default: return "That didn’t reach your team. Try again.";
  }
}
