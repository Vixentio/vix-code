// What is said in a request several agents work on, in the order it happened: the person's messages (once each, however many
// agents got them), and when agents started, finished, failed or stopped. Read from the agents' own conversations, which
// stay whole in the panel. Pure.

import type { Attachment } from "./attachments.ts";
import { plainLine } from "./markdown.ts";
import { firstLine } from "./queue.ts";
import { laneStage, type Lane, type Request } from "./request.ts";
import type { ChatItem } from "./thread.ts";

export type TalkEntry = { id: string; at: number } & (
  /** `to`: the agents it went to by name, or null when that was all of them. `thread`: one that got it, whose copy holds
   *  what was attached. */
  | { kind: "you"; text: string; to: string[] | null; thread: string; attachments?: Attachment[] }
  | { kind: "started"; agents: { thread: string; name: string }[] }
  | { kind: "finished" | "failed" | "stopped"; thread: string; name: string; words: string }
);

/** One message reaches its agents within moments; the same words later are a new message. */
const TOGETHER = 10_000;
/** Agents that start within a minute read as one start; within moments, even when one of them ended in between. */
const ONE_START = 60_000;

const line = (text: string) => plainLine(firstLine(text));

/** One agent's part: what was said to it, and how each of its turns ended. */
function laneTalk(lane: Lane, lanes: readonly Lane[], startedAt?: number): TalkEntry[] {
  const { thread } = lane;
  if (!thread) return [];
  const about = { thread: lane.threadId, name: lane.name };
  const entries: TalkEntry[] = [{ id: `${lane.threadId}:started`, at: startedAt ?? thread.createdAt, kind: "started", agents: [about] }];
  // A lane whose copy went away ended as it did before that.
  const stage = laneStage({ ...lane, gone: undefined }, lanes);
  let at = thread.createdAt;
  let words: Extract<ChatItem, { kind: "agent" }> | null = null;
  thread.items.forEach((item, index) => {
    at = item.at ?? at;
    if (item.kind === "agent") words = item;
    // Its first message is the task it was given; `from` is another's words (the coordinator's, the app's).
    if (item.kind === "you" && index > 0 && !item.from) {
      entries.push({ id: item.id, at, kind: "you", text: item.text, to: [lane.name], thread: lane.threadId, ...(item.attachments ? { attachments: item.attachments } : {}) });
    }
    if (item.kind === "turn" && words && index < thread.items.length - 1) {
      entries.push({ ...about, id: item.id, at, kind: "finished", words: line(words.text) });
      words = null;
    }
  });
  const last = words as Extract<ChatItem, { kind: "agent" }> | null;
  const end = { ...about, id: `${lane.threadId}:end`, at };
  if (stage === "done" || stage === "review") entries.push({ ...end, kind: "finished", words: last ? line(last.text) : "" });
  else if (stage === "failed") {
    const notice = thread.items.findLast((item) => item.kind === "notice" && item.tone === "failed");
    entries.push({ ...end, kind: "failed", words: line(thread.task?.failure?.message ?? (notice?.kind === "notice" ? notice.text : "")) });
  } else if (stage === "stopped") entries.push({ ...end, kind: "stopped", words: "" });
  return entries;
}

export function requestTalk(request: Pick<Request, "lanes" | "coordinator">): TalkEntry[] {
  // A coordinator's own clock says when it started each, among its words.
  const starts = new Map(request.coordinator?.entries.flatMap((entry) => (entry.kind === "lane" ? [[entry.lane, entry.at] as const] : [])));
  const all = request.lanes.flatMap((lane) => laneTalk(lane, request.lanes, starts.get(lane.threadId))).sort((a, b) => a.at - b.at);
  const running = request.lanes.filter((lane) => lane.thread).length;
  const talk: TalkEntry[] = [];
  for (const entry of all) {
    if (entry.kind === "you") {
      const same = talk.findLast((each) => each.kind === "you" && each.text === entry.text && entry.at - each.at <= TOGETHER && !each.to?.includes(entry.to![0]!));
      if (same?.kind === "you") { same.to!.push(...entry.to!); continue; }
    }
    const start = entry.kind === "started" && talk.findLast((each) => each.kind === "started");
    if (entry.kind === "started" && start && start.kind === "started" && entry.at - start.at <= (start === talk.at(-1) ? ONE_START : TOGETHER)) { start.agents.push(...entry.agents); continue; }
    talk.push(entry);
  }
  return talk.map((entry) => (entry.kind === "you" && entry.to!.length === running ? { ...entry, to: null } : entry));
}
