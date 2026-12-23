// What Keep it moving takes from a pull request's page, which is GitHub's content and other people's words. Pure. A
// comment or a log is context for the agent and at most a reason to start a round or to stop: never permission, and
// never a setting. Only people who can push to the repository are heard; everyone else's words stay on the page.

import { openThreads, type ConversationItem, type PullPage, type ReviewThread } from "./pullPage.ts";

const later = (at: string | null, since: string) => !!at && at > since;

/** The newest time on the page: what was said before Keep it moving was turned on never stops it. */
export function latestAt(page: Pick<PullPage, "conversation" | "threads">): string {
  const times = [...page.conversation.map((item) => item.at), ...page.threads.flatMap((thread) => thread.comments.map((comment) => comment.at))];
  return times.reduce<string>((newest, at) => (at && at > newest ? at : newest), "");
}

/** Whose right to push is asked about: people with something new to say, newest first. */
export function speakers(page: PullPage, since: string, answered: readonly number[]): string[] {
  const said = [
    ...page.conversation.filter((item) => later(item.at, since)),
    ...page.threads.flatMap((thread) => thread.comments.filter((comment) => later(comment.at, since))),
    ...openThreads(page).flatMap((thread) => thread.comments.filter((comment) => !answered.includes(comment.id))),
  ];
  const newest = said.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  return [...new Set(newest.flatMap((item) => (item.author ? [item.author] : [])))];
}

/** The page with only the words of people who can push. */
export function heard(page: PullPage, writers: ReadonlySet<string>): PullPage {
  const known = (item: { author: string | null }) => item.author !== null && writers.has(item.author);
  return {
    ...page,
    conversation: page.conversation.filter(known),
    threads: page.threads.map((thread) => ({ ...thread, comments: thread.comments.filter(known) })).filter((thread) => thread.comments.length > 0),
  };
}

/** Open threads with something a round hasn't answered. The pull request's own author replying in one asks nothing. */
export function unanswered(page: PullPage, answered: readonly number[]): ReviewThread[] {
  return openThreads(page).filter((thread) => thread.comments.some((comment, index) =>
    !answered.includes(comment.id) && (index === 0 || comment.author !== page.author)));
}

/** Read over `ownWords`, where white space is at most one character: a comment of blank lines or names costs nothing. */
const ASKS_TO_STOP = /(?:^|[.!?:;\n])\s?(?:@[\w-]+[,:]?\s){0,8}(?:please\s|pls\s|can you\s|could you\s)?(?:stop|hold off|hold on|pause)\b|\b(?:don[’']?t|do not)\s(?:push|merge|touch|change|commit)\b/i;

/** Someone's own words: what they quote, and code, isn't theirs to ask with. */
const ownWords = (body: string) => body.replace(/```[\s\S]*?(?:```|$)/g, " ").replace(/`[^`\n]*`/g, " ").replace(/^[^\S\n]*>.*$/gm, " ")
  .replace(/[^\S\n]+/g, " ").replace(/(?: ?\n)+ ?/g, "\n");

/** Who asked to stop since Keep it moving was turned on. Matched on plain words, so it errs towards stopping. */
export function asksToStop(page: PullPage, since: string): string | null {
  const said = [...page.conversation, ...page.threads.flatMap((thread) => thread.comments)];
  return said.find((item) => later(item.at, since) && ASKS_TO_STOP.test(ownWords(item.body)))?.author ?? null;
}

/** Whoever requested changes since then without a comment on any line: nothing there says which code to change. */
export function unmappedReview(page: PullPage, since: string): string | null {
  const latest = new Map<string, ConversationItem>();
  const before = new Map<string, string>();
  for (const item of page.conversation) {
    if (item.kind !== "review" || !item.author || !item.at) continue;
    before.set(item.author, latest.get(item.author)?.at ?? "");
    latest.set(item.author, item);
  }
  for (const [author, review] of latest) {
    if (review.state !== "changesRequested" || !later(review.at, since)) continue;
    const onLines = page.threads.some((thread) => thread.comments.some((comment) =>
      comment.author === author && later(comment.at, before.get(author)!) && comment.at! <= review.at!));
    if (!onLines) return author;
  }
  return null;
}

/** 53 bits of a text, to compare two logs without keeping either. */
function hash(text: string): string {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 2654435761);
    b = Math.imul(b ^ code, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** How a check failed: its log without what changes on every run (times, durations, commit and run ids). */
export function failureSign(log: string): string {
  return hash(log
    .replace(/\d{4}-\d\d-\d\d[T ][\d:.]+Z?/g, "")
    .replace(/\b\d+(?:\.\d+)?\s?(?:ms|s|sec|secs|seconds|m|min|mins|minutes)\b/g, "")
    .replace(/\b(?=[0-9a-f]*\d)[0-9a-f]{7,}\b/gi, "")
    .replace(/\s+/g, " ").trim());
}

/** A check whose log can't be read here (another service's) fails the same way whenever it fails. */
export const NO_LOG = "no log";
