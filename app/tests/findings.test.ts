import assert from "node:assert/strict";
import { test } from "node:test";
import { decided, type Finding, FINDINGS_FORM, findingsRecord, heldBy, inOneMessage, isSettled, linesBrief, type Move, nextMoves, parseAnswers, parseFindings, putBack, readFindings, repairBrief, reviewOpen, reviewWords, savedReview, stateOf, TRIES } from "../src/model/findings.ts";
import { laneInstruction, orderLanes, startLane, summariseRequest, type Lane, type Request } from "../src/model/request.ts";
import { parseSaved } from "../src/model/restore.ts";

const REPORT = [
  "I read the stock rules and tried a delivery twice.", "",
  "- [blocker] A delivery that is sent twice is counted twice", "  Where: src/stock/deliveries.ts:42", "  Why: posting the same delivery again adds its amount again.", "  Fix: refuse a delivery whose number is already there", "",
  "- [should-fix] An empty name is saved", "  Where: src/items/form.ts", "  Why: the form has no check",
  "- [nit] A heading is in two sizes", "- [ask] Should archived items count towards the total?",
].join("\n");

const lane = (threadId: string, options: Partial<Lane> = {}): Lane => ({
  id: threadId, threadId, name: threadId[0]!.toUpperCase() + threadId.slice(1), responsibility: "implement", brief: `Build ${threadId}.`, writes: true, dependsOn: options.dependsOnLaneIds ?? [], dependsOnLaneIds: [], areas: [], started: true,
  thread: { id: threadId, projectId: "p1", projectName: "Stock", instruction: "", createdAt: 1, updatedAt: 1, task: { status: "running", state: "editing", files: 1, added: 1, removed: 0 }, items: [{ kind: "you", id: `${threadId}:0`, text: "Build", at: 1 }], written: [], stopping: false },
  ...options,
}) as unknown as Lane;

/** Two agents that build, and one that reviews what they did. `alone`: it started with them, and nobody waits for it. */
function team(options: { alone?: boolean; more?: Lane[]; reviewer?: Partial<Lane> } = {}) {
  let clock = 10, ids = 0;
  const written = (id: string, files: string[], more: Partial<Lane> = {}) => { const made = lane(id, more); return { ...made, thread: { ...made.thread!, written: files } }; };
  let request = {
    id: "r1", projectId: "p1", projectName: "Stock", instruction: "Build a stock app", phase: "active", mode: "auto", handoffs: [], createdAt: 1, updatedAt: 1, followed: null, planError: null,
    proposal: { status: "planned", title: "Stock", summary: "A stock app.", readOnly: false, agents: [] },
    lanes: [written("deliveries", ["src/stock/deliveries.ts"]), written("items", ["src/items/form.ts"]),
      lane("reviewer", { responsibility: "review", writes: false, brief: "Review the stock rules.", dependsOnLaneIds: options.alone ? [] : ["deliveries", "items"], ...options.reviewer }), ...(options.more ?? [])],
  } as unknown as Request;
  const get = (id: string) => request.lanes.find(({ threadId }) => threadId === id)!;
  const change = (id: string, next: (lane: Lane) => Lane) => { request = { ...request, lanes: request.lanes.map((each) => (each.threadId === id ? next(each) : each)) }; };
  const status = (id: string, word: string, words?: string, more: object = {}) => {
    clock += 1;
    change(id, (each) => ({ ...each, started: true, thread: { ...(each.thread ?? lane(id).thread!), items: [...(each.thread?.items ?? []), ...(words ? [{ kind: "agent" as const, id: `${id}:${clock}`, text: words, at: clock }] : [])],
      ...(word === "running" ? { turnStartedAt: clock } : { turnEndedAt: clock }), task: { ...(each.thread?.task ?? lane(id).thread!.task!), status: word, state: word, ...more } } }) as Lane);
  };
  /** What the store does with the moves: a message goes into the agent's conversation, and its turn begins. */
  const moves = (): Move[] => {
    clock += 1;
    const next = nextMoves(request, clock, () => `again-${ids += 1}`);
    request = next.request;
    for (const move of next.moves) if (move.kind === "repair" || move.kind === "lines") {
      clock += 1;
      change(move.lane.threadId, (each) => ({ ...each, thread: { ...each.thread!, items: [...each.thread!.items, { kind: "you", id: `${each.threadId}:${clock}`, text: move.kind === "lines" ? linesBrief(move.findings, !!move.lane.rechecks) : repairBrief(move.findings), from: "app", at: clock }] } }) as Lane);
    }
    return next.moves;
  };
  return {
    get request() { return request; }, set request(next) { request = next; }, get, change, status, moves,
    done: (id: string, words = `${id} is done.`) => status(id, "needsReview", words),
    findings: () => request.lanes.flatMap(({ review }) => review?.findings ?? []),
    states: () => request.lanes.flatMap(({ review }) => review?.findings ?? []).map((finding) => `${finding.id} ${stateOf(finding)}`),
    kinds: (list: Move[]) => list.map((move) => (move.kind === "changed" ? `changed ${move.lanes.map(({ threadId }) => threadId)}` : `${move.kind} ${move.lane.threadId}${move.kind === "repair" ? ` ${move.findings.map(({ id }) => id)}` : ""}`)),
  };
}

test("a review in its form is read with everything it says, whatever a program does to the marks", () => {
  const list = parseFindings(REPORT);
  assert.deepEqual(list.map(({ severity, title, where, asks }) => [severity, title, where, asks]), [
    ["blocker", "A delivery that is sent twice is counted twice", "src/stock/deliveries.ts:42", undefined], ["should-fix", "An empty name is saved", "src/items/form.ts", undefined],
    ["nit", "A heading is in two sizes", undefined, undefined], ["should-fix", "Should archived items count towards the total?", undefined, true],
  ]);
  assert.equal(list[0]!.fix, "refuse a delivery whose number is already there");
  assert.deepEqual(parseFindings("1. **[Should fix]** It is slow\n   **Where:** `src/a.ts`\n   Why: it reads\n   everything\n\nMore words.").map(({ severity, title, where, why }) => [severity, title, where, why]), [["should-fix", "It is slow", "`src/a.ts`", "it reads everything"]]);
  assert.deepEqual(parseFindings("All good.\n\nNo findings."), []);
  assert.deepEqual(parseFindings("I looked at everything and found no problems."), []);
  assert.deepEqual(parseFindings(""), []);
});

test("a review that isn't in the form is kept whole as one finding, so nothing it says is lost", () => {
  const [one, ...rest] = parseFindings("## Review\n\nThe totals are wrong when two people save at once, because the second one overwrites the first.");
  assert.equal(rest.length, 0);
  assert.match(one!.title, /^The totals are wrong/);
  assert.match(one!.why!, /overwrites the first/);
});

test("answers name what they are about, also several at once, and the last word on one counts", () => {
  assert.deepEqual(parseAnswers("Done.\n\n- **Fixed F1:** it refuses now\nNot a problem F2: it is checked before\nleft f3, F4: small\nAsk F5: which one?\nFixed F5: chosen").map(({ id, how, words }) => [id, how, words]), [
    ["F1", "fixed", "it refuses now"], ["F2", "rejected", "it is checked before"], ["F3", "left", "small"], ["F4", "left", "small"], ["F5", "fixed", "chosen"]]);
  assert.deepEqual(parseAnswers("I fixed F1 and it works."), []);
});

test("an answer is read however it is marked up or turned round, and a denial is never taken for the opposite", () => {
  const how = (line: string) => parseAnswers(line).map(({ id, how: state, words }) => `${id} ${state} ${words}`);
  for (const line of ["Fixed F1 — refused", "**Fixed F1**: refused", "Fixed **F1**: refused", "Fixed F1 (blocker): refused", "Fixed F1 [blocker]: refused", "Fixed F1. refused", "- **Fixed F1:** refused", "1. Fixed F1: refused", "Fixed: F1 refused".replace("F1 ", "F1: "), "`Fixed F1:` refused", "F1 fixed: refused", "F1 is fixed: refused", "F1: Fixed - refused"])
    assert.deepEqual(how(line), ["F1 fixed refused"], line);
  for (const line of ["Not fixed F1: twice", "F1 is not fixed: twice", "F1: not fixed, twice", "F1 is still there: twice", "Still open F1 — twice", "**F1** still broken: twice"]) assert.deepEqual(how(line), ["F1 open twice"], line);
  assert.deepEqual(how("Fixed F1"), ["F1 fixed "], "without a word on it too");
  // In part is not put right, and what is missing stays where the person reads it.
  assert.deepEqual(how("Fixed F1 (partly): only on the server"), ["F1 open partly: only on the server"]);
  for (const line of ["Fixed F1 (server only): refused", "Fixed F1 [not tested]: refused", "F1 (half) fixed: refused"]) assert.match(how(line)[0]!, /^F1 open .*: refused$/, line);
  for (const line of ["Fixed F1: only half of it, the other half is still there", "Fixed F1: partly, the page is left"]) assert.match(how(line)[0]!, /^F1 open /, line);
  for (const line of ["Fixed F1: only the owner can delete it now", "Fixed F1 (tickets.ts): refused", "Fixed F1: not a number is refused"]) assert.match(how(line)[0]!, /^F1 fixed /, line);
  for (const both of ["Still there F1: on the phone\nFixed F1: on the desktop", "Fixed F1: on the desktop\nStill there F1: on the phone"]) assert.deepEqual(how(both), ["F1 open on the phone"], both);
  for (const line of ["Fixed F12abc", "F1 needs a fix", "We fixed F1 last week", "Fixed F1: what you saw that shows it"]) assert.deepEqual(how(line), [], line);
});

test("nothing that matters is lost when a review is read: not in plain words, not behind twenty small things, and not what it says of the form", () => {
  assert.equal(parseFindings("The totals are wrong when two people save at once. I found no other problems.").length, 1, "it found one");
  assert.equal(parseFindings("Two people who save at once overwrite each other. Apart from that there are no issues.").length, 1);
  assert.deepEqual(parseFindings("I read everything and tried it twice. No problems found."), []);
  const many = parseFindings(`${Array.from({ length: 60 }, (_, n) => `- [nit] Small thing ${n + 1}`).join("\n")}\n- [blocker] The last one loses data`);
  assert.deepEqual([many[0]!.title, many.length, many.at(-1)!.title], ["The last one loses data", 40, "The review lists 22 more small things"]);
  assert.deepEqual(parseFindings("I was asked to write entries like this:\n- [blocker] What is wrong, in one sentence\n  Where: the file and line, or the behaviour\n\nNo findings."), []);
});

test("the report of a reviewer nobody waits for reaches the agents whose work it is about, and is checked again by another", () => {
  const all = team({ alone: true });
  all.done("reviewer", REPORT);
  assert.deepEqual(all.kinds(all.moves()), [], "both still build: they get it when their turn ends");
  assert.deepEqual(all.states(), ["F1 queued", "F2 queued", "F3 left", "F4 asks"]);
  all.done("items");
  assert.deepEqual(all.kinds(all.moves()), ["repair items F2"]);
  all.done("deliveries");
  assert.deepEqual(all.kinds(all.moves()), ["repair deliveries F1"]);
  assert.deepEqual(all.kinds(all.moves()), [], "told once, however often this is read");
  all.status("deliveries", "running");
  all.status("items", "running");
  all.done("items", "I added a check.\n\nFixed F2: an empty name is refused");
  assert.deepEqual(all.kinds(all.moves()), [], "the one that isn't small is still being put right");
  all.done("deliveries", "Fixed F1: the number is unique now, and sending it twice adds it once");
  const [again] = all.moves();
  assert.equal(again!.kind, "recheck");
  const second = (again as { lane: Lane }).lane;
  assert.deepEqual([second.name, second.writes, second.rechecks, second.dependsOnLaneIds], ["Reviewer 2", false, ["F1", "F2"], ["deliveries", "items"]]);
  assert.match(second.brief, /F1 \[blocker\] A delivery that is sent twice[^]*Since: It says this is put right: the number is unique now/);
  all.status(second.threadId, "running");
  assert.deepEqual(all.kinds(all.moves()), []);
  all.done(second.threadId, "I sent it twice.\nFixed F1: the second one is refused\nFixed F2: seen in the form");
  assert.deepEqual(all.kinds(all.moves()), []);
  assert.deepEqual(all.states(), ["F1 verified", "F2 verified", "F3 left", "F4 asks"]);
  assert.equal(heldBy(all.request), null);
  assert.equal(reviewWords(all.request), "The review found 4 things: 2 are put right and checked again, 1 is left as it is, and 1 is for you to decide. Should archived items count towards the total?");
  assert.deepEqual(findingsRecord(all.request, 4_000).slice(0, 1), ["  Reviewer reviewed the work and found 4 things (2 are put right and checked again, 1 is left as it is, and 1 is for the person to decide):"]);
  assert.match(findingsRecord(all.request, 4_000).join("\n"), /F1 \[blocker\][^\n]*Now: put right, and checked again by another agent, Reviewer 2: the second one is refused/);
});

test("small things alone start no second review", () => {
  const all = team();
  for (const id of ["deliveries", "items"]) all.done(id);
  all.done("reviewer", "- [should-fix] An empty name is saved\n  Where: src/items/form.ts");
  assert.deepEqual(all.kinds(all.moves()), ["repair items F1"]);
  all.status("items", "running");
  all.done("items", "Fixed F1: refused now");
  assert.deepEqual(all.kinds(all.moves()), []);
  assert.equal(reviewWords(all.request), "The review found one thing: it’s put right.");
  assert.deepEqual(findingsRecord(all.request, 900), ["  Reviewer reviewed the work and found one thing:", "  - F1 [should-fix] An empty name is saved (src/items/form.ts). Now: put right, by the word of the agent that did it, Items: refused now"]);
});

test("a finding goes to whom the review names, whose file it is, whose part it is, or who waits for the review", () => {
  const to = (report: string, more: Lane[] = [], alone = false) => {
    const all = team({ alone, more });
    for (const id of ["deliveries", "items"]) all.done(id);
    all.done("reviewer", report);
    all.moves();
    return all.findings()[0]!.steps.at(-1)!;
  };
  assert.equal(to("- [should-fix] A\n  Where: src/items/form.ts\n  Whose: Deliveries").by, "deliveries");
  assert.equal(to("- [should-fix] A\n  Where: src/items/form.ts").by, "items");
  assert.equal(to("- [should-fix] A\n  Where: src/pages/home.tsx", [lane("pages", { areas: ["src/pages/**"], started: false, thread: null, dependsOnLaneIds: ["items"] })]).by, "pages");
  assert.equal(to("- [should-fix] A").by, "items", "the last whose work it read");
  assert.deepEqual([to("- [should-fix] A", [lane("page", { started: false, thread: null, dependsOnLaneIds: ["reviewer"] })], true)].map(({ by, state }) => [by, state]), [["page", "assigned"]]);
  assert.equal(to("- [should-fix] A", [], true).state, "open", "nobody's part: whoever puts everyone's work together gets it");
});

test("an agent that waits for the review and is to put right what it found starts, and has it in its first words", () => {
  const all = team({ alone: true, more: [lane("page", { started: false, thread: null, dependsOnLaneIds: ["reviewer"] })] });
  for (const id of ["deliveries", "items"]) all.done(id);
  all.done("reviewer", "- [blocker] The model has no place for a price");
  assert.deepEqual(all.kinds(all.moves()), []);
  assert.deepEqual(orderLanes(all.request.lanes).readyToStart.map(({ id }) => id), ["page"]);
  all.request = startLane(all.request, "page", 12);
  assert.deepEqual(all.states(), ["F1 repairing"]);
  const words = laneInstruction(all.request, all.get("page"));
  assert.match(words, /F1 \[blocker\] The model has no place for a price/);
  assert.doesNotMatch(words, /tried before/);
  all.done("page", "Fixed F1: there is one now");
  assert.deepEqual(all.kinds(all.moves()), ["recheck again-1"]);
});

test("whoever waits for a review waits until what would spoil its work is settled, and no longer", () => {
  const all = team({ more: [lane("docs", { started: false, thread: null, dependsOnLaneIds: ["reviewer"] })] });
  for (const id of ["deliveries", "items"]) all.done(id);
  all.done("reviewer", REPORT);
  assert.deepEqual(all.kinds(all.moves()), ["repair deliveries F1", "repair items F2"]);
  assert.equal(reviewOpen(all.get("reviewer")), true);
  assert.deepEqual(orderLanes(all.request.lanes).readyToStart, []);
  all.status("deliveries", "running");
  all.done("deliveries", "Fixed F1: refused");
  all.moves();
  assert.deepEqual(orderLanes(all.request.lanes).readyToStart.map(({ id }) => id), ["docs"], "the small one holds nobody up");
  all.request = startLane(all.request, "docs", 60);
  assert.match(all.request.handoffs.find(({ from }) => from === "Reviewer")!.summary, /F1 \[blocker\][^\n]*Now: put right/);
});

test("what isn't put right is tried a second time by its agent, told what was still wrong, and then it is the person's", () => {
  const all = team();
  for (const id of ["deliveries", "items"]) all.done(id);
  all.done("reviewer", "- [blocker] A delivery is counted twice\n  Where: src/stock/deliveries.ts");
  let checks = 0;
  for (let round = 1; round <= TRIES; round += 1) {
    assert.deepEqual(all.kinds(all.moves()), ["repair deliveries F1"], `round ${round}`);
    all.status("deliveries", "running");
    all.done("deliveries", `Fixed F1: try ${round}`);
    assert.deepEqual(all.kinds(all.moves()), [`recheck again-${checks += 1}`]);
    all.status(`again-${checks}`, "running");
    all.done(`again-${checks}`, "Still there F1: two at the same moment still count twice");
  }
  assert.deepEqual(all.kinds(all.moves()), []);
  assert.deepEqual(all.states(), ["F1 open"]);
  assert.match(all.get("deliveries").thread!.items.findLast((item) => item.kind === "you")!.text, /Since: two at the same moment[^]*tried before didn’t settle this/);
  assert.equal(heldBy(all.request), "The review found something that isn’t put right: A delivery is counted twice.");
  assert.deepEqual([summariseRequest(all.request).section, summariseRequest(all.request).detail], ["needs-you", heldBy(all.request)]);
});

test("an agent can say that it doesn't hold, and another one looks; leaving what spoils the work is the person's to decide", () => {
  const all = team();
  for (const id of ["deliveries", "items"]) all.done(id);
  all.done("reviewer", "- [blocker] A\n  Where: src/stock/deliveries.ts\n- [blocker] B\n  Where: src/items/form.ts");
  all.moves();
  all.status("deliveries", "running"); all.status("items", "running");
  all.done("deliveries", "Not a problem F1: the store refuses it");
  all.done("items", "Left F2: it was like this before");
  const [move] = all.moves();
  assert.deepEqual([move!.kind, (move as { lane: Lane }).lane.rechecks], ["recheck", ["F1"]]);
  assert.match((move as { lane: Lane }).lane.brief, /It says this isn’t a problem: the store refuses it/);
  assert.deepEqual(all.states(), ["F1 rejected", "F2 asks"]);
  assert.equal(heldBy(all.request), "B: it was like this before.");
});

test("an agent that says nothing of it, breaks off or is stopped hasn't settled it, and a stopped one isn't started again", () => {
  const start = () => { const all = team(); for (const id of ["deliveries", "items"]) all.done(id); all.done("reviewer", "- [blocker] A\n  Where: src/stock/deliveries.ts"); all.moves(); all.status("deliveries", "running"); return all; };
  const silent = start();
  silent.done("deliveries", "I looked at it.");
  assert.deepEqual(silent.kinds(silent.moves()), ["lines deliveries"], "asked only what came of it, not for the work again");
  silent.status("deliveries", "running");
  silent.done("deliveries", "Still nothing in the form.");
  assert.deepEqual(silent.kinds(silent.moves()), ["repair deliveries F1"], "then it isn't put right, and tried once more");
  const broke = start();
  broke.status("deliveries", "failed", undefined, { failure: { code: "agentFailed", message: "It broke." } });
  assert.deepEqual([broke.kinds(broke.moves()), broke.states()], [[], ["F1 open"]]);
  const stopped = start();
  stopped.status("deliveries", "stopped");
  assert.deepEqual([stopped.kinds(stopped.moves()), stopped.states(), stopped.kinds(stopped.moves())], [[], ["F1 open"], []]);
  assert.match(heldBy(stopped.request)!, /isn’t put right: A\./);
});

test("agents at work on top of what was put right hear of it, others don't", () => {
  const all = team({ more: [lane("page", { dependsOnLaneIds: ["deliveries"] }), lane("look", { dependsOnLaneIds: ["items"] })] });
  for (const id of ["deliveries", "items"]) all.done(id);
  all.done("reviewer", "- [should-fix] A\n  Where: src/stock/deliveries.ts");
  all.moves();
  all.status("deliveries", "running");
  all.done("deliveries", "Fixed F1: renamed");
  assert.deepEqual(all.kinds(all.moves()), ["changed page"]);
  assert.deepEqual(all.kinds(all.moves()), []);
});

test("a second review that finds the same thing adds nothing, and one that finds it again opens it", () => {
  const all = team({ more: [lane("second", { responsibility: "review", writes: false, dependsOnLaneIds: ["deliveries", "items"] })] });
  for (const id of ["deliveries", "items"]) all.done(id);
  all.done("reviewer", "- [should-fix] A delivery that is sent twice is counted twice\n  Where: src/stock/deliveries.ts:42");
  all.moves();
  all.status("deliveries", "running");
  all.done("deliveries", "Fixed F1: refused");
  all.moves();
  all.done("second", "- [should-fix] A delivery sent twice is counted twice\n  Where: src/stock/deliveries.ts:50\n  Why: two at once");
  assert.deepEqual(all.kinds(all.moves()), ["repair deliveries F1"]);
  assert.equal(all.findings().length, 1);
});

test("a message the person had waiting for the reviewer doesn't hide its report, and its later words are no new review", () => {
  const all = team();
  for (const id of ["deliveries", "items"]) all.done(id);
  all.status("reviewer", "running", REPORT);
  all.change("reviewer", (each) => ({ ...each, thread: { ...each.thread!, items: [...each.thread!.items, { kind: "you", id: "q", text: "Which file?", at: 13.5 }] } }) as Lane);
  all.status("reviewer", "needsReview", "It is src/stock/deliveries.ts.");
  all.moves();
  assert.equal(all.findings().length, 4);
  all.done("reviewer", "You are welcome.");
  all.moves();
  assert.equal(all.findings().length, 4);
});

test("what the engine says late of the turn before is no answer to what an agent was just told", () => {
  const all = team();
  for (const id of ["deliveries", "items"]) all.done(id);
  all.done("reviewer", REPORT);
  assert.ok(all.kinds(all.moves()).some((move) => move.startsWith("repair deliveries")));
  all.change("deliveries", (each) => ({ ...each, thread: { ...each.thread!, items: [...each.thread!.items, { kind: "tool", id: "late", text: "Edit src/stock/deliveries.ts", at: 99 }, { kind: "turn", id: "t", thread: "deliveries", number: 1 }] } }) as unknown as Lane);
  assert.deepEqual(all.moves(), [], "it isn't asked again before it began");
  assert.equal(stateOf(all.findings()[0]!), "repairing");
});

test("agents aren't written to about one finding without end, whatever becomes of the messages", () => {
  const all = team();
  for (const id of ["deliveries", "items"]) all.done(id);
  all.done("reviewer", REPORT);
  let told = 0;
  for (let n = 0; n < 12; n += 1) {
    const mine = all.moves().filter((move) => move.kind === "repair" && move.lane.threadId === "deliveries");
    told += mine.length;
    all.request = putBack(all.request, new Set(["F1"]), 200 + n);
    all.status("deliveries", "running");
    all.done("deliveries", "");
  }
  assert.equal(told, 4);
  assert.equal(stateOf(all.findings()[0]!), "open", "then it is the person's");
  const again = decided(all.request, "F1", "fix", 300);
  assert.ok(again, "who can still have it put right");
});

test("nothing is taken further in a race, once it is published or put away, or while the person's next message is planned", () => {
  for (const change of [{ archived: true }, { phase: "cancelled" }, { publication: { status: "published", pullRequest: { url: "https://example.test/1" } } }]) {
    const all = team();
    for (const id of ["deliveries", "items"]) all.done(id);
    all.done("reviewer", REPORT);
    all.request = { ...all.request, ...change } as never;
    assert.deepEqual(all.moves(), [], JSON.stringify(change));
  }
});

test("a review the person asked for by itself is the answer, in its own words", () => {
  const all = team();
  all.request = { ...all.request, lanes: [all.get("reviewer")] };
  assert.doesNotMatch(laneInstruction(all.request, all.get("reviewer")), /End with what you found/);
  all.done("reviewer", REPORT);
  assert.deepEqual([all.moves(), all.findings()], [[], []]);
  assert.match(laneInstruction(team().request, team().get("reviewer")), new RegExp(FINDINGS_FORM.split("\n")[1]!.replace(/[[\]]/g, "\\$&")));
});

test("as many findings as one message holds go at once, the worst first", () => {
  const long = (id: string, severity: Finding["severity"]): Finding => ({ id, severity, title: "x".repeat(200), where: "w".repeat(300), why: "y".repeat(1_200), fix: "z".repeat(600), steps: [{ state: "queued", at: 1, by: "deliveries" }] });
  const list = [long("F1", "nit"), long("F2", "blocker"), long("F3", "should-fix")], first = inOneMessage(list);
  assert.deepEqual(first.map(({ id }) => id), ["F2"]);
  assert.ok(repairBrief(first, true).length <= 4_000);
  assert.equal(inOneMessage(list.map((finding) => ({ ...finding, why: "short", fix: "short", where: "a.ts" }))).length, 3);
});

test("findings come back after a restart as they stood, and what is broken in a file is left out", () => {
  const all = team();
  for (const id of ["deliveries", "items"]) all.done(id);
  all.done("reviewer", REPORT);
  all.moves();
  const saved = JSON.parse(JSON.stringify(all.get("reviewer").review));
  assert.deepEqual(savedReview(saved), all.get("reviewer").review);
  assert.equal(savedReview({ item: "a", findings: "no" }), undefined);
  assert.deepEqual(savedReview({ item: "a", findings: [{ id: "F1", severity: "huge", title: "x" }, { id: "../x", severity: "nit", title: "x" }, { id: "F2", severity: "nit", title: "ok", steps: [{ state: "sold" }, { state: "left", at: 3 }] }] })?.findings,
    [{ id: "F2", severity: "nit", title: "ok", steps: [{ state: "left", at: 3 }] }]);
  const back = parseSaved(JSON.parse(JSON.stringify(all.request)), 100);
  assert.deepEqual(back?.lanes.find(({ threadId }) => threadId === "reviewer")?.review, all.get("reviewer").review);
});

test("nothing new to read gives the same request, so nothing is saved for it", () => {
  const all = team();
  assert.equal(readFindings(all.request, 5), all.request);
  assert.ok(isSettled({ id: "F1", severity: "nit", title: "a", steps: [{ state: "left", at: 1 }] }));
});
