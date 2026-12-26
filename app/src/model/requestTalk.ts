// What is said in a request several agents work on, in the order it happened: the person's messages (once each, however many
// agents got them) and what the agents answered to those, and to the request itself when it only asked something. That
// agents start, finish and hand over isn't said here: the request's progress shows it once, in one place
// (model/requestProgress.ts). Read from the agents' own conversations, which stay whole in the panel. Pure.

import type { Attachment } from "./attachments.ts";
import { isFinalPass, type Lane, type Request } from "./request.ts";
import { racing } from "./race.ts";
import { opening } from "./wrapUp.ts";

export type TalkEntry = { id: string; at: number } & (
  /** `to`: the agents it went to by name, or null when that was all of them. `thread`: one that got it, whose copy holds
   *  what was attached. */
  | { kind: "you"; text: string; to: string[] | null; thread: string; attachments?: Attachment[] }
  /** An agent's first words of its last message in the turn the person's message started or changed; all of them when they
   *  are the answer to the request. */
  | { kind: "answer"; thread: string; name: string; text: string }
);

/** One message reaches its agents within moments; the same words later are a new message. */
const TOGETHER = 10_000;

/** Whether an agent's last words are the answer to the request: nobody in it changes files, and nobody waits for these. */
const answers = (request: Pick<Request, "lanes" | "race">, lane: Lane): boolean => request.lanes.length > 1 && !racing(request) && !lane.leftOut &&
  request.lanes.every((each) => !each.writes && (each.leftOut || each.cancelled || !each.dependsOnLaneIds.includes(lane.id)));

/** One agent's part: what the person said to it, and what it said to that at the end of the turn. `answersRequest`: its task
 *  is the request's question, which it can take several turns to answer. */
function laneTalk(lane: Lane, answersRequest: boolean): TalkEntry[] {
  const { thread } = lane;
  if (!thread) return [];
  const entries: TalkEntry[] = [];
  let at = thread.createdAt;
  let asked: string | null = null;
  let words = "";
  let whole = false;
  const answer = () => {
    if (asked && words) entries.push({ id: `${asked}:answer`, at, kind: "answer", thread: lane.threadId, name: lane.name, text: whole ? words : opening(words) });
    if (words) asked = null;
    words = "";
  };
  thread.items.forEach((item, index) => {
    at = item.at ?? at;
    if (item.kind === "agent") words = item.text.trim();
    // Its first message is the task it was given, unless the person's reply is what started it; `from` is another's words
    // (the coordinator's, the app's).
    const text = index === 0 ? lane.asked : item.kind === "you" && !item.from ? item.text : undefined;
    if (item.kind === "you") {
      if (whole) answer();
      whole = answersRequest && index === 0;
      asked = text || whole ? item.id : null;
      words = "";
      const attachments = index === 0 ? lane.attached : item.attachments;
      if (text) entries.push({ id: item.id, at, kind: "you", text, to: index === 0 || isFinalPass(lane) ? null : [lane.name], thread: lane.threadId, ...(attachments ? { attachments } : {}) });
    }
    if (item.kind === "turn" && !whole) answer();
  });
  // A turn that ended without its own line.
  if (thread.task && ["needsReview", "complete"].includes(thread.task.status)) answer();
  return entries;
}

export function requestTalk(request: Pick<Request, "lanes" | "race">): TalkEntry[] {
  const all = request.lanes.flatMap((lane) => laneTalk(lane, answers(request, lane))).sort((a, b) => a.at - b.at);
  const working = (at: number) => request.lanes.filter(({ thread }) => thread && thread.createdAt <= at).length;
  const talk: TalkEntry[] = [];
  for (const entry of all) {
    if (entry.kind === "you" && entry.to) {
      const same = talk.findLast((each) => each.kind === "you" && each.text === entry.text && entry.at - each.at <= TOGETHER && !!each.to && !each.to.includes(entry.to![0]!));
      if (same?.kind === "you") { same.to!.push(...entry.to!); continue; }
    }
    talk.push(entry);
  }
  return talk.map((entry) => (entry.kind === "you" && entry.to && entry.to.length >= working(entry.at) ? { ...entry, to: null } : entry));
}
