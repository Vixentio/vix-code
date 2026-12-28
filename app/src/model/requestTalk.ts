// What is said in a request several agents work on, in the order it happened: the person's messages (once each, however many
// agents got them) and what the agents answered to those, and to the request itself when it only asked something. That
// agents start, finish and hand over isn't said here: the request's progress shows it once, in one place
// (model/requestProgress.ts). Of a later message it is what came of that one (model/exchange.ts). Read from the agents' own conversations, which stay whole in the panel. Pure.

import { foldsFor, leftOpen, type Folds } from "./answer.ts";
import { mayAsk, type Aside } from "./asides.ts";
import type { Attachment } from "./attachments.ts";
import { routedBy } from "./laneMessages.ts";
import { isFinalPass, laneStage, type Lane, type Request } from "./request.ts";
import { racing } from "./race.ts";
import { mayChange } from "./turnWork.ts";
import { opening } from "./wrapUp.ts";

export type TalkEntry = { id: string; at: number } & (
  /** `to`: the agents it went to by name, or null when that was all of them. `thread`: one that got it, whose copy holds
   *  what was attached. */
  | { kind: "you"; text: string; to: string[] | null; thread: string; attachments?: Attachment[] }
  /** An agent's last message in the turn the person's message started or changed; only its first words when several agents
   *  answer the same, `whole` is then all of it. `name`: null when Vix Code itself answers, by whichever agent has everyone's
   *  work. `folds`: what of it may fold (model/answer.ts). */
  | { kind: "answer"; thread: string; name: string | null; text: string; whole?: string; folds: Folds }
  /** What several agents made of one message, right under it and changed in place. `own`: of the exchange's own words, whose
   *  progress and end are said for the whole of it (RunProgress, ChangeLine). */
  | { kind: "heard"; heard: Heard[]; own?: true }
);
type You = Extract<TalkEntry, { kind: "you" }>;
type Answer = Extract<TalkEntry, { kind: "answer" }> & { to: string; changed: boolean };

/** What became of a message at one agent that got it. */
export interface Heard {
  thread: string; name: string;
  /** Its own part of it, where it got less than all of the message. */
  asked?: string;
  state: "missed" | "waits" | "working" | "needsYou" | "failed" | "stopped" | "done";
  /** It may have changed something because of it. */
  changed: boolean;
  /** What it said at the end of that turn. */
  answer: string;
}

/** `at`: the message among the agent's items. */
function cameOf(lane: Lane, lanes: readonly Lane[], at: number): Pick<Heard, "state" | "changed" | "answer"> {
  const after = lane.thread?.items.slice(at + 1) ?? [], ends = after.findIndex(({ kind }) => kind === "turn"), next = after.findIndex(({ kind }) => kind === "you");
  // Words that came in the same turn, after these, have its answer.
  const joined = next >= 0 && (ends < 0 || next < ends), turn = ends < 0 ? after : after.slice(0, ends);
  const said = joined ? undefined : turn.findLast((item) => item.kind === "agent" && item.text.trim());
  const stage = laneStage({ ...lane, gone: undefined }, lanes), over = ends >= 0 && after.slice(ends).some(({ kind }) => kind === "you");
  const state = over ? "done" : stage === "failed" || stage === "stopped" ? stage : stage === "needs-you" ? "needsYou" : stage === "running" ? (ends >= 0 ? "done" : "working")
    // It has the words, and hasn't begun with them yet.
    : stage === "review" || stage === "done" ? (ends >= 0 || said ? "done" : "working") : "waits";
  return { state, changed: turn.some((item) => item.kind === "tool" && mayChange(item)), answer: state === "done" && said?.kind === "agent" ? said.text.trim() : "" };
}

/** What became of a message that was passed on in parts (model/asides.ts). */
export function passedTo(request: Pick<Request, "lanes">, aside: Aside): Heard[] {
  return (aside.to ?? []).flatMap(({ thread, words, state }): Heard[] => {
    const lane = request.lanes.find(({ threadId }) => threadId === thread);
    if (!lane) return [];
    const one = { thread, name: lane.name, asked: words }, nothing = { changed: true, answer: "" };
    if (state === "missed") return [{ ...one, ...nothing, state }];
    // Sent with others that waited, it is in one message with them.
    const at = lane.thread?.items.findIndex((item, index) => item.kind === "you" && (routedBy(item.from) === aside.id || (index > 0 && !item.from && item.text.includes(words)))) ?? -1;
    if (at >= 0) return [{ ...one, ...cameOf(lane, request.lanes, at) }];
    if (!lane.started || lane.queued?.items.some(({ from }) => routedBy(from) === aside.id)) return [{ ...one, ...nothing, state: "waits" }];
    // It read them among its first words, so its answer is about all of its work. Of one that got them long ago they aren't here any more.
    return [{ ...one, ...nothing, state: state === "going" ? "working" : state === "waits" ? cameOf(lane, request.lanes, 0).state : "done" }];
  });
}

const names = new Intl.ListFormat("en", { type: "conjunction" });
/** How a message gets on at those who got it, in a few words. What went wrong is said beside its agent (`toKnow`). */
export function standing(heard: readonly Heard[]): string {
  const say = (state: Heard["state"], one: string, more: string, changed?: boolean) => {
    const who = heard.filter((each) => each.state === state && (changed === undefined || each.changed === changed)).map(({ name }) => name);
    return who.length ? [`${names.format(who.length > 4 ? [...who.slice(0, 3), `${who.length - 3} more`] : who)} ${who.length === 1 ? one : more}`] : [];
  };
  return [...say("working", "is on it.", "are on it."), ...say("needsYou", "waits for you.", "wait for you."), ...say("waits", "reads it when it starts.", "read it when they start."),
    ...say("done", "is done and changed no files.", "are done and changed no files.", false), ...say("done", "is done.", "are done.", true)].join(" ");
}

/** One message reaches its agents within moments; the same words later are a new message. */
const TOGETHER = 10_000;

/** Whether an agent's last words are the answer to the request: nobody in it changes files, and nobody waits for these. */
const answers = (request: Pick<Request, "lanes" | "race">, lane: Lane): boolean => request.lanes.length > 1 && !racing(request) && !lane.leftOut &&
  request.lanes.every((each) => !each.writes && (each.leftOut || each.cancelled || !each.dependsOnLaneIds.includes(lane.id)));

/** What the person has to know of one agent, a line each: that it didn't get the words or didn't get through, what it says it
 *  couldn't do, and the question it ends with. */
export function toKnow({ state, answer }: Heard): string[] {
  if (state === "missed") return ["Didn’t get this. Write to it again."];
  if (state === "failed") return ["Failed before it was done with this."];
  return state === "stopped" ? ["Stopped before it was done with this."] : leftOpen(answer);
}

/** One agent's part: what the person said to it, and what it said to that at the end of the turn. `answersRequest`: its task
 *  is the request's question, which it can take several turns to answer. `instruction`: the exchange's own words. */
function laneTalk(lane: Lane, answersRequest: boolean, instruction: string): (You | Answer)[] {
  const { thread } = lane;
  if (!thread) return [];
  const entries: ReturnType<typeof laneTalk> = [];
  let at = thread.createdAt;
  let asked: string | null = null;
  let words = "";
  let whole = false;
  let question = instruction, changed = false;
  const answer = () => {
    if (asked && words) entries.push({ id: `${asked}:answer`, at, kind: "answer", thread: lane.threadId, name: isFinalPass(lane) ? null : lane.name, text: words, to: whole ? "" : asked, folds: foldsFor(question, changed), changed });
    if (words) asked = null;
    words = "";
  };
  thread.items.forEach((item, index) => {
    at = item.at ?? at;
    if (item.kind === "agent") words = item.text.trim();
    if (item.kind === "tool" && mayChange(item)) changed = true;
    // Its first message is the task it was given, unless the person's reply is what started it; `from` is another's words
    // (the coordinator's, the app's). One of an earlier message begins this part of its conversation with what put it to work
    // again: the exchange's own words, or others the person wrote to it.
    const theirs = item.kind === "you" && !item.from ? item.text : undefined;
    const again = index === 0 && !!lane.wentOn && !!instruction && !!theirs && !theirs.includes(instruction) && !instruction.includes(theirs);
    const text = index === 0 && !again ? lane.asked : theirs;
    if (item.kind === "you") {
      if (whole) answer();
      whole = answersRequest && index === 0;
      // Words that put it to work again are the exchange's own, said over all of its agents.
      asked = text || whole || (index === 0 && lane.wentOn) ? item.id : null;
      [words, question, changed] = ["", text || instruction, false];
      const attachments = index === 0 && !again ? lane.attached : item.attachments;
      if (text) entries.push({ id: item.id, at, kind: "you", text, to: (index === 0 && !again) || isFinalPass(lane) ? null : [lane.name], thread: lane.threadId, ...(attachments ? { attachments } : {}) });
    }
    if (item.kind === "turn" && !whole) answer();
  });
  // A turn that ended without its own line.
  if (thread.task && ["needsReview", "complete"].includes(thread.task.status)) answer();
  return entries;
}

type Talked = Pick<Request, "lanes" | "race"> & Partial<Pick<Request, "instruction">>;
export function requestTalk(request: Talked): TalkEntry[] {
  const { instruction = "" } = request;
  const all = request.lanes.flatMap((lane) => laneTalk(lane, answers(request, lane), instruction)).sort((a, b) => a.at - b.at);
  const working = (at: number) => request.lanes.filter(({ thread }) => thread && thread.createdAt <= at).length;
  const talk: (You | Answer)[] = [];
  // The message each of its copies stands for: several agents got it.
  const one = new Map<string, string>(), copies = new Map<string, { thread: string; id: string }[]>();
  for (const entry of all) {
    if (entry.kind === "you") {
      const same = entry.to && talk.findLast((each) => each.kind === "you" && each.text === entry.text && entry.at - each.at <= TOGETHER && !!each.to && !each.to.includes(entry.to![0]!));
      const first = same?.kind === "you" ? same : entry;
      copies.set(first.id, [...copies.get(first.id) ?? [], { thread: entry.thread, id: entry.id }]);
      if (first !== entry) { first.to!.push(...entry.to!); one.set(entry.id, first.id); continue; }
    }
    talk.push(entry);
  }
  // Those to the exchange's own words stand for one message too: nothing says it again.
  const said = new Set(talk.map(({ id }) => id));
  const message = ({ to }: Answer) => one.get(to) ?? (said.has(to) ? to : ":exchange");
  const answered = new Map<string, Answer[]>();
  for (const entry of talk) if (entry.kind === "answer" && entry.to) answered.set(message(entry), [...answered.get(message(entry)) ?? [], entry]);
  // Several agents at one message are told of together, unless it asked something and their answers are all it is for.
  const heard = new Map<string, Heard[]>();
  for (const entry of talk) {
    const got = entry.kind === "you" ? copies.get(entry.id)! : [];
    if (entry.kind !== "you" || got.length < 2) continue;
    const list = got.map(({ thread, id }): Heard => {
      const lane = request.lanes.find(({ threadId }) => threadId === thread)!;
      return { thread, name: lane.name, ...cameOf(lane, request.lanes, lane.thread!.items.findIndex((item) => item.id === id)) };
    });
    if (!mayAsk(entry.text) || list.some(({ changed }) => changed)) heard.set(entry.id, list);
  }
  const own = answered.get(":exchange") ?? [], together = own.length > 1 && (!mayAsk(instruction) || own.some(({ changed }) => changed));
  if (together) heard.set(":exchange", own.map(({ thread, name, text, changed }) => ({ thread, name: name ?? "Vix Code", state: "done", changed, answer: text })));
  return talk.flatMap((entry): TalkEntry[] => {
    if (entry.kind === "you") {
      const list = heard.get(entry.id);
      return [entry.to && entry.to.length >= working(entry.at) ? { ...entry, to: null } : entry, ...(list ? [{ id: `${entry.id}:heard`, at: entry.at, kind: "heard" as const, heard: list }] : [])];
    }
    const { to, changed: _changed, ...answer } = entry;
    if (to && heard.has(message(entry))) return entry === own.at(-1) && together ? [{ id: ":exchange:heard", at: entry.at, kind: "heard", heard: heard.get(":exchange")!, own: true }] : [];
    return [to && answered.get(message(entry))!.length > 1 ? { ...answer, text: opening(answer.text), whole: answer.text } : answer];
  });
}
