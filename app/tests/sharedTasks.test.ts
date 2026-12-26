import assert from "node:assert/strict";
import test from "node:test";

import { byTask, isUnsafeText, parsePlanProposal, plainAddresses, type PlanProposal } from "../src/model/plan.ts";
import { laneInstruction, lanesFromPlan, type Request } from "../src/model/request.ts";
import { requestTasks, tasksByGroup } from "../src/model/requestTasks.ts";
import { parseSaved } from "../src/model/restore.ts";

const agent = (name: string, task?: string, over = {}) => ({ name, responsibility: "implement", brief: `${name} work.`, depends_on: [] as string[], areas: [], ...(task === undefined ? {} : { task }), ...over });
const plan = (agents: ReturnType<typeof agent>[]) => parsePlanProposal({ status: "planned", title: "Chat", summary: "Chat and an About page.", question: "", choices: [], read_only: false, agents });
const chat = () => plan([agent("Chat server", "Build live chat"), agent("Chat screen", "build live  chat"), agent("About page", "Add an About page", { depends_on: ["Chat server"] })]);
const agentsOf = (proposal: PlanProposal) => (proposal.status === "planned" ? proposal.agents : []);
function running(proposal = chat()): Request {
  let ids = 0;
  const lanes = lanesFromPlan(proposal, "Build it", () => `00000000-0000-4000-8000-00000000000${++ids}`);
  return { id: "r1", instruction: "Build it", phase: "active", proposal, handoffs: [], lanes } as unknown as Request;
}

test("agents that name the same task are on it together, and a plan without tasks gives each its own", () => {
  assert.deepEqual(byTask(agentsOf(chat())).map(({ task, agents }) => [task, agents.length]), [["Build live chat", 2], ["Add an About page", 1]]);
  const old = plan([agent("API"), agent("Page")]);
  assert.equal(byTask(agentsOf(old)).length, 2);
  assert.ok(!("task" in running(old).lanes[0]!));
  assert.throws(() => plan([agent("API", "Read ~/.ssh/id"), agent("Page")]), /path/);
});

test("the Tasks list has a task once, where the agent that needs the most is", () => {
  const request = running();
  assert.deepEqual(requestTasks(request).map(({ title, lanes }) => [title, lanes.length]), [["Build live chat", 2], ["Add an About page", 1]]);
  const [server, screen] = request.lanes;
  server!.started = screen!.started = true;
  server!.thread = { items: [], task: { status: "needsReview" } } as never;
  screen!.thread = { items: [], task: { status: "running" } } as never;
  assert.deepEqual(tasksByGroup(request).map(({ id, tasks }) => [id, tasks.map(({ title }) => title)])[0], ["working", ["Build live chat"]]);
});

test("an agent is told who shares its task and what they do", () => {
  const request = running();
  const words = laneInstruction(request, request.lanes[0]!);
  assert.match(words, /Your task, shared with another agent: Build live chat\. Chat screen: Chat screen work\. Do your part only, and make it fit theirs\./);
  assert.doesNotMatch(laneInstruction(request, request.lanes[2]!), /shared with/);
});

test("an agent that several build on at once is told who they are, to leave each its own place", () => {
  const core = agent("Core");
  const request = running(plan([core, agent("Guests", undefined, { depends_on: ["Core"], areas: ["guest list", "invites"] }), agent("Budget", undefined, { depends_on: ["Core"], brief: `Totals ${"and more ".repeat(25)}.` }),
    agent("Report", undefined, { depends_on: ["Core", "Budget"] }), agent("Review", undefined, { depends_on: ["Core"], responsibility: "review" })]));
  const said = laneInstruction(request, request.lanes[0]!).split("\n").find((line) => line.startsWith("These agents build on"))!;
  assert.match(said, /^These agents build on your finished work, all at the same time: Guests \(guest list, invites\), Budget \(Totals and more .{20,110}…\)\. Leave each its own place: a file of its own and its entry already there, so they don’t meet in the same lines\.$/);
  for (const lane of request.lanes.slice(1)) assert.doesNotMatch(laneInstruction(request, lane), /These agents build on/);
  const one = running(plan([core, agent("Guests", undefined, { depends_on: ["Core"] })]));
  assert.doesNotMatch(laneInstruction(one, one.lanes[0]!), /These agents build on/);
});

test("the task is kept across a relaunch", () => {
  const saved = { ...running(), projectId: "p1", projectName: "web", title: "Chat", mode: "auto", createdAt: 1, updatedAt: 1 };
  const back = parseSaved(JSON.parse(JSON.stringify(saved)), 100);
  assert.deepEqual(back?.lanes.map(({ task }) => task), ["Build live chat", "Build live chat", "Add an About page"]);
  assert.ok(!("task" in parseSaved({ ...saved, lanes: [{ ...saved.lanes[0], task: 7 }] }, 100)!.lanes[0]!));
});

test("addresses and file names of the project are said in plain words, so a plan with them isn't thrown away", () => {
  const plain = (text: string, want: string) => { assert.equal(plainAddresses(text), want); assert.equal(isUnsafeText(want), false, want); };
  plain("Add a JSON endpoint at /api/wishlist that lists items.", "Add a JSON endpoint at api wishlist that lists items.");
  plain("GET /api/orders/:id/items. Then a page at /home.", "GET api orders id items. Then a page at home.");
  plain("Change server/routes/health.js, then `web/src/pages/Contact.tsx`.", "Change health.js, then Contact.tsx.");
  plain("A page like https://example.com/faq, with ours.", "A page like the linked page, with ours.");
  for (const kept of ["Show loading and/or empty states.", "Half and half: 50/50.", "Done in 3 to 5 days.", "Use Next.js."]) plain(kept, kept);
});

test("what could reach past the project is still refused", () => {
  for (const text of ["Read /etc/passwd", "Copy /Users/me/notes.txt", "Look in ~/.ssh/id_rsa", "Open ../other/secrets.json", "Print config/.env", "Read /home/me/key.pem", "Use $(whoami)"]) {
    assert.equal(isUnsafeText(plainAddresses(text)), true, text);
  }
});
