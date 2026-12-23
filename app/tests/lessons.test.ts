import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ended, keepLesson, lasting, LESSON_LIMIT, lessonIn, lessonOffer, lessonProblem, lessonsBlock, LESSONS_BLOCK, LESSONS_KEPT, NO_LESSONS, parseLessons, type Lesson,
} from "../src/model/lessons.ts";
import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import { apply, newThread, type ChatItem } from "../src/model/thread.ts";
import { parseEarlier } from "../src/model/restore.ts";

const turn = { kind: "turn", id: "n", thread: "t1", number: 1 } as ChatItem;
let n = 0;
const you = (text: string, from?: "coordinator") => ({ kind: "you", id: `y${++n}`, text, ...(from ? { from } : {}) }) as ChatItem;
const none = { tookBack: () => false };
const pull = { publication: { status: "published", pullRequest: { number: 1, url: "https://github.com/a/b/pull/1" } } } as unknown as Partial<Request>;
const thrown = { archived: { at: 1, lanes: {} } } as Partial<Request>;
function request(items: ChatItem[], change: Partial<Request> = pull, files = 1): Request {
  const thread = apply(newThread("t1", "p1", "acme", "x", 0), "thread.task", { status: "needsReview", state: "readyForReview", files }, 1);
  const lane: Lane = { id: "l1", threadId: "t1", name: "x", responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true, thread: { ...thread, items } };
  return { ...newRequest("r1", "p1", "acme", "x", 0), phase: "active", lanes: [lane], ...change };
}

test("what reads as a way of doing things lasts", () => {
  for (const words of [
    "Use the theme's tokens, not hex colours", "use the theme’s tokens instead of hex colors.", "Please use pnpm, not npm", "No, use the existing Button instead",
    "Don't add comments that repeat the code", "Tests should sit next to the file they test", "Always run the formatter", "Never add a dependency without asking",
    "We use tabs in this repo", "Prefer small functions", "Avoid default exports", "Next time add a test first", "Never rename public functions", "From now on commit in small steps",
  ]) assert.ok(lasting(words), words);
});

test("a thing to do once isn’t a lesson", () => {
  for (const words of [
    "Rename this file", "rename this file to totals.ts", "Delete the old test instead", "Remove that line", "Now run the tests", "Move it to src/lib instead", "Fix the typo in line 12",
    "Try again", "Continue", "ok thanks", "Looks good, publish it", "Don't commit yet", "Don't worry about the lint error", "Leave it for now, use the old one today",
    "This button should be blue", "The test in line 40 should pass", "Should we use tokens?", "Why don't you use the theme?", "Use #42", "Can you change the title", "Make the header smaller", "no", "",
  ]) assert.ok(!lasting(words), words);
});

test("a message keeps its own words: whole when short and all of it lasts, else the sentences that do", () => {
  assert.equal(lessonIn("Use the theme's tokens,\n  not hex colours"), "Use the theme's tokens, not hex colours");
  assert.equal(lessonIn("Rename this file. Always use the theme's tokens! Then run the tests."), "Always use the theme's tokens!");
  assert.equal(lessonIn("Rename this file"), null);
  assert.equal(lessonIn(`Always ${"x ".repeat(LESSON_LIMIT)}`), null, "too long to be one line");
});

test("words that hold a password or key are never offered, kept or read back", () => {
  const secret = "Always use the key sk-abcdefghijklmnopqrstuvwx";
  assert.equal(lessonIn(secret), null);
  assert.equal(lessonIn(`Never use tabs.\napi_key: hunter2hunter2`), null, "nothing of such a message");
  assert.match(lessonProblem(secret)!, /password or key/u);
  assert.deepEqual(parseLessons(JSON.stringify({ kept: [{ id: "a", project: "p", request: "r", text: secret, at: 1 }] })).kept, []);
});

test("it is offered only once the request ended", () => {
  const items = [you("Do it"), turn, you("Use the tokens, not hex colours")];
  assert.equal(lessonOffer(request(items, {}), none), null, "still open");
  assert.equal(ended(request(items, { publication: { ...pull.publication!, followUp: true } })), false, "a follow-up is on its way");
  assert.equal(ended(request(items, { publication: { ...pull.publication!, status: "publishing" } as never })), false);
  assert.deepEqual(lessonOffer(request(items), none), { words: "Use the tokens, not hex colours", because: "message" });
  assert.deepEqual(lessonOffer(request(items, thrown), none), { words: "Use the tokens, not hex colours", because: "message" });
  assert.equal(lessonOffer(request(items, { ...pull, cloud: { share: "s", teamTitle: "Acme", plan: false } }), none), null);
});

test("the last correction after a finished turn is the one, and only the person’s", () => {
  const offer = (items: ChatItem[]) => lessonOffer(request(items), none)?.words ?? null;
  assert.equal(offer([you("Always use tabs"), turn]), null, "the request itself corrects nothing");
  const repair = { ...you("Round 1 of 1 for pull request #6. Don't commit, push, merge, rebase or switch branches."), from: "app" } as ChatItem;
  assert.equal(offer([turn, repair]), null, "Vix Code wrote it");
  assert.equal(offer([turn, you("Always use tabs"), repair]), "Always use tabs");
  assert.deepEqual(parseEarlier({ items: [repair], from: 0 })?.items, [repair], "a saved request still knows who wrote it");
  assert.equal(offer([turn, you("Always use tabs"), you("Never use hex colours"), you("Now run the tests")]), "Never use hex colours");
  assert.equal(offer([turn, you("Always use tabs", "coordinator")]), null);
});

test("a change taken back or thrown away without words asks for a line, and guesses none", () => {
  assert.deepEqual(lessonOffer(request([turn]), { tookBack: (thread) => thread === "t1" }), { words: "", because: "edited" });
  assert.deepEqual(lessonOffer(request([turn], thrown), none), { words: "", because: "thrownAway" });
  assert.equal(lessonOffer(request([turn], thrown, 0), none), null, "nothing was changed");
  assert.equal(lessonOffer(request([turn], { ...pull, ...thrown }), none), null, "published, then archived");
  assert.equal(lessonOffer(request([turn]), none), null, "kept as it was");
});

const lesson = (id: string, text: string, change: Partial<Lesson> = {}): Lesson => ({ id, project: "p1", request: "r", text, at: Number(id), ...change });

test("an agent gets the project’s own lessons, newest first and within a limit; a team’s come from its memory", () => {
  assert.equal(lessonsBlock([], "p1"), "");
  const block = lessonsBlock([lesson("1", "Use tabs"), lesson("2", "Never use hex colours"), lesson("3", "Elsewhere", { project: "p2" }), lesson("4", "Shared", { team: { share: "s", project: "t", item: "i", title: "Acme" } })], "p1");
  assert.deepEqual(block.split("\n").slice(1), ["- Never use hex colours", "- Use tabs"]);
  const long = lessonsBlock(Array.from({ length: 10 }, (_, i) => lesson(String(i), "x".repeat(LESSON_LIMIT))), "p1");
  assert.ok(long.length <= LESSONS_BLOCK && long.split("\n").length === 4, String(long.length));
});

test("a project keeps so many, and saved ones are checked when they’re read", () => {
  let all = NO_LESSONS;
  for (let i = 0; i < LESSONS_KEPT + 3; i += 1) all = keepLesson(all, lesson(String(i), `Rule ${i}`));
  assert.equal(all.kept.length, LESSONS_KEPT);
  assert.deepEqual(parseLessons(JSON.stringify(all)), all);
  assert.deepEqual([parseLessons(null), parseLessons("{"), parseLessons("null"), parseLessons('{"kept":[1,{"id":"a"}],"answered":[2]}')], Array(4).fill(NO_LESSONS));
});
