import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_WORDS_LIMIT, agentWords } from "../src/model/agentWords.ts";
import { parseReviewActivity } from "../src/model/aiReview.ts";
import { parseActivity } from "../src/model/coordinator.ts";
import { parseSideActivity, sideActivity, sideAsked, sideStarted, emptySideChat } from "../src/model/laneControls.ts";
import { apply, newThread } from "../src/model/thread.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
/** Longer than every bound these texts had before (20,000 at most). */
const long = Array.from({ length: 1_500 }, (_, n) => `Step ${n}: checked the form.`).join("\n");

test("an agent's words are whole, and past the window's own bound they say so", () => {
  assert.ok(long.length > 30_000);
  assert.equal(agentWords(long), long);
  assert.equal(agentWords(7), "");
  const cut = agentWords("ab👍cd", 3);
  assert.equal(cut, "ab\n\n… (4 more characters aren't shown.)");
  assert.ok(AGENT_WORDS_LIMIT >= 2 * 100_000);
});

test("a lane's message, plan and question reach the conversation whole", () => {
  let thread = newThread(id(1), id(2), "acme", "Check the form", 1);
  thread = apply(thread, "thread.activity", { kind: "narration", text: long }, 2);
  thread = apply(thread, "thread.question", { question: id(3), summary: `Run ${long}`, reason: long, offersAlwaysAllow: false }, 3);
  const [, said, asked] = thread.items;
  assert.ok(said?.kind === "agent" && said.text === long);
  assert.ok(asked?.kind === "question" && asked.summary === `Run ${long}` && asked.reason === long);
  thread = apply(thread, "thread.task", { task: id(4), state: "awaitingPlanApproval", status: "needsReview", plan: { goals: [long], changes: [{ description: long, files: ["a.ts"] }] } }, 4);
  assert.equal(thread.task?.plan?.goals[0], long);
  assert.equal(thread.task?.plan?.changes[0]?.description, long);
});

test("side chats, reviews and the coordinator's words are whole too", () => {
  let chat = sideStarted(sideAsked(emptySideChat, "q1", "Why?", 1), "q1", id(5));
  for (let n = 0; n < 2; n += 1) chat = sideActivity(chat, parseSideActivity({ thread: id(1), side: id(5), kind: "message", text: long })!);
  assert.equal(chat.exchanges[0]?.answer, `${long}\n\n${long}`);
  const review = parseReviewActivity({ thread: id(1), review: id(6), kind: "end", succeeded: true, summary: long,
    findings: [{ file: "a.ts", line: 1, severity: "nit", title: "Name", body: long }] });
  assert.equal(review?.summary, long);
  assert.equal(review?.findings[0]?.body, long);
  const message = parseActivity({ coordinator: id(7), kind: "message", text: long, at: 1 }, 1);
  assert.ok(message?.kind === "message" && message.text === long);
});
