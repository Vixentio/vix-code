// Lessons: once a request ends, the person may keep what they had to correct, in their own words, for the next time.
// No model reads or writes anything here. These are plain rules over the person's own messages; what they don't
// recognise as something for the next time isn't offered. Pure; lessonStore.ts keeps the lessons.

import { checkOutgoing } from "./cloud.ts";
import { looksSecret } from "./promptHistory.ts";
import { contenders, racing } from "./race.ts";
import type { Request } from "./request.ts";
import { delivered } from "./pushOnly.ts";

/** A lesson's characters: one saved item of the team's memory. */
export const LESSON_LIMIT = 500;
/** What an agent gets of them, newest first; and how many a project keeps. */
export const LESSONS_BLOCK = 2_000;
export const LESSONS_KEPT = 50;

export interface Lesson {
  id: string;
  /** The folder's id on this computer. */
  project: string;
  text: string;
  at: number;
  /** The request it came from. */
  request: string;
  /** The team memory item it was proposed as; absent: only for the person, on this computer. */
  team?: { share: string; project: string; item: string; title: string };
}

/** What a request ends with: the person's own words to keep, or why they're asked for a line. */
export interface LessonOffer { words: string; because: "message" | "edited" | "thrownAway" }

const oneLine = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/gu, " ").replace(/\s+/gu, " ").trim();

/** Words that say how things are done here, whatever the request. */
const LASTING = /\b(?:always|never|every time|next time|from now on|in general|in this (?:project|repo|repository|codebase)|we (?:use|don.?t|never|always|prefer))\b/iu;
/** Words of a correction. */
const CORRECTS = /\b(?:instead|rather than|don.?t|do not|shouldn.?t|should|must(?:n.?t)?|prefer|avoid|make sure|stop \w+ing|not (?:the|a|an|with|by|in)\b|, not )|^(?:please |no,? |actually,? )*(?:use|follow|keep to|stick to)\b/iu;
/** A thing to do once: an order about this change, or words that point at something on screen. */
const ORDER = /^(?:please |now |then |also |and |ok(?:ay)?,? |no,? |actually,? |can you |could you )*(?:re-?run|re-?try|try|run|rename|delete|remove|move|add|create|open|close|commit|push|publish|merge|revert|undo|redo|fix|change|update|make|set|put|show|explain|continue|go|start|stop|wait|check|look|finish|resolve|rebase|test|swap|replace|bump|install)\b/iu;
const POINTS = /\b(?:this|that|these|those) (?:file|line|function|test|button|page|one|part|change|commit|branch|section|component|name|word|error|bug)\b|\b(?:line|step|row) \d+|#\d+\b|\b(?:above|below|over here|right here)\b/iu;
const FOR_NOW = /\b(?:yet|for now|right now|just now|today|this time|just this|only this|this once|worry|bother|mind)\b/iu;

/** Whether a sentence says how to do things, rather than what to do once. */
export function lasting(sentence: string): boolean {
  const text = oneLine(sentence);
  if (text.endsWith("?") || text.split(" ").length < 3 || looksSecret(text)) return false;
  if (LASTING.test(text)) return !FOR_NOW.test(text);
  return CORRECTS.test(text) && !ORDER.test(text) && !POINTS.test(text) && !FOR_NOW.test(text);
}

/** At their ends and at line ends; a line that ends with a comma goes on in the next. */
const sentences = (text: string) => text.split(/(?<!,[^\S\n]*)\n+|(?<=[.!?;])\s+/u).map(oneLine).filter(Boolean);

/** What to keep of a message, in its own words: the whole of a short one, only the sentences that last of a longer
 *  one. Null when nothing in it is for the next time, or it holds what reads as a password or key. */
export function lessonIn(message: string): string | null {
  if (looksSecret(message)) return null;
  const all = sentences(message);
  const kept = all.filter(lasting);
  if (!kept.length) return null;
  const whole = oneLine(message);
  const words = kept.length === all.length && whole.length <= LESSON_LIMIT ? whole : kept.join(" ");
  return words.length <= LESSON_LIMIT ? words : null;
}

export interface LessonFacts {
  /** The person took part of the lane's change back in Review, or rewound it. */
  tookBack(thread: string): boolean;
}

/** Whether the request came to its end: published with nothing more on its way, or archived. */
export function ended(request: Request): boolean {
  if (request.archived) return true;
  const { publication } = request;
  return !!delivered(publication) && publication!.status === "published" && !publication!.followUp;
}

/** The one thing to offer for a request, or null: its last correction in words, else a line about a change they undid. */
export function lessonOffer(request: Request, facts: LessonFacts): LessonOffer | null {
  if (request.cloud || !ended(request) || racing(request)) return null;
  const lanes = contenders(request).filter((lane) => lane.thread && !lane.cloud && !lane.thread.cloud);
  for (const { thread } of [...lanes].reverse()) {
    const items = thread!.items;
    const first = items.findIndex((item) => item.kind === "turn");
    // Before a turn ended nothing was there to correct. A coordinator's words, and Vix Code's own, aren't the person's.
    for (const item of first < 0 ? [] : items.slice(first).reverse()) {
      const words = item.kind === "you" && !item.from ? lessonIn(item.text) : null;
      if (words) return { words, because: "message" };
    }
  }
  const changed = lanes.some(({ thread }) => !!thread!.task?.files);
  if (request.archived && !request.archived.merged && !delivered(request.publication) && changed) return { words: "", because: "thrownAway" };
  return lanes.some((lane) => facts.tookBack(lane.threadId)) ? { words: "", because: "edited" } : null;
}

/** Why these words can't be kept, or null. The person wrote or shortened them: only an empty line, a long one and what
 *  reads as a password or key are refused. */
export function lessonProblem(words: string): string | null {
  const text = oneLine(words);
  if (!text) return "Write the lesson in one line.";
  if ([...text].length > LESSON_LIMIT) return `Keep it to ${LESSON_LIMIT} characters.`;
  try { checkOutgoing(text); } catch { return "This looks like it holds a password or key. Take it out."; }
  return looksSecret(text) ? "This looks like it holds a password or key. Take it out." : null;
}
export const lessonText = oneLine;

const HEAD = "Lessons the person kept from earlier requests in this project. Follow them, unless the request above says otherwise.";

/** The person's own lessons of a project, newest first, as many as its agents get. */
export function lessonsFor(lessons: readonly Lesson[], project: string): Lesson[] {
  let room = LESSONS_BLOCK - HEAD.length;
  return lessons.filter((lesson) => lesson.project === project && !lesson.team).sort((a, b) => b.at - a.at)
    .filter((lesson) => (room -= lesson.text.length + 3) >= 0);
}

/** The block a new request's agents on this computer get after the person's words; empty without lessons. */
export function lessonsBlock(lessons: readonly Lesson[], project: string): string {
  const mine = lessonsFor(lessons, project);
  return mine.length ? [HEAD, ...mine.map((lesson) => `- ${lesson.text}`)].join("\n") : "";
}

export interface Lessons { kept: readonly Lesson[]; /** Requests the person answered for, newest last. */ answered: readonly string[] }
export const NO_LESSONS: Lessons = { kept: [], answered: [] };
const ANSWERED = 1_000;

export const answer = (all: Lessons, request: string): Lessons =>
  all.answered.includes(request) ? all : { ...all, answered: [...all.answered, request].slice(-ANSWERED) };

/** With one more; the same when the project is full. */
export function keepLesson(all: Lessons, lesson: Lesson): Lessons {
  return all.kept.filter((each) => each.project === lesson.project).length >= LESSONS_KEPT ? all : { ...all, kept: [lesson, ...all.kept] };
}

/** The saved lessons, checked; what can't be read, or reads as a secret, is left out. */
export function parseLessons(raw: string | null | undefined): Lessons {
  let value: { kept?: unknown; answered?: unknown };
  try { value = JSON.parse(raw ?? "") ?? {}; } catch { return NO_LESSONS; }
  const str = (each: unknown) => (typeof each === "string" && each.length > 0 && each.length <= 200 ? each : null);
  const kept = (Array.isArray(value.kept) ? value.kept : []).flatMap((each): Lesson[] => {
    const row = (each ?? {}) as Record<string, unknown>;
    const [id, project, request] = [str(row.id), str(row.project), str(row.request)];
    if (!id || !project || !request || typeof row.text !== "string" || lessonProblem(row.text) || typeof row.at !== "number") return [];
    const team = (row.team ?? null) as Record<string, unknown> | null;
    const at = { share: str(team?.share), project: str(team?.project), item: str(team?.item), title: str(team?.title) };
    if (team && !(at.share && at.project && at.item)) return [];
    return [{ id, project, request, text: oneLine(row.text), at: row.at, ...(team ? { team: { share: at.share!, project: at.project!, item: at.item!, title: at.title ?? "the team" } } : {}) }];
  });
  return { kept, answered: (Array.isArray(value.answered) ? value.answered : []).flatMap((each) => str(each) ?? []).slice(-ANSWERED) };
}
