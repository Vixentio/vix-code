import assert from "node:assert/strict";
import { test } from "node:test";

import { laneRows } from "../src/model/findInLane.ts";
import type { ChatItem } from "../src/model/thread.ts";
import { answerAt, foldedRows, isMessage, mayChange, ownProof, stepUnderWay, turnModel, workGroups, workLine } from "../src/model/turnWork.ts";

const you = (id: string): ChatItem => ({ kind: "you", id, text: "do it" });
const agent = (id: string, at?: number): ChatItem => ({ kind: "agent", id, text: "ok", ...(at === undefined ? {} : { at }) });
const says = (id: string, text: string): ChatItem => ({ kind: "agent", id, text });
const tool = (id: string, summary: string, at?: number, durationMs?: number): ChatItem =>
  ({ kind: "tool", id, summary, ...(at === undefined ? {} : { at }), ...(durationMs === undefined ? {} : { durationMs }) });
const turn = (n: number, at?: number): ChatItem => ({ kind: "turn", id: `t:turn:${n}`, thread: "t", number: n, ...(at === undefined ? {} : { at }) });
const clock = ({ started, ended }: { started: number; ended: number | null }, now: number) => `${Math.round(((ended ?? now) - started) / 1000)}s`;

test("each turn's work gets one line at its start", () => {
  const rows = laneRows([
    you("0"), agent("a1", 1000), tool("r1", "Read a.ts", 2000, 100), tool("r2", "Read b.ts", 2100, 100), tool("e1", "Edit a.ts", 3000, 500),
    agent("a2", 4000), turn(1, 9000),
    you("y2"), agent("a3", 20000), turn(2, 26000),
  ], true);
  const groups = workGroups(rows, false);
  assert.deepEqual(groups.map((g) => [g.key, g.at, g.steps, g.turn, g.running]), [
    ["workagenta1", 0, 3, 1, false],
    ["workagenta3", 5, 0, 2, false],
  ]);
  // The end is the checkpoint's time; the start the first time an item carries.
  assert.equal(groups[0]!.started, 1000);
  assert.equal(groups[0]!.ended, 9000);
  assert.equal(workLine(groups[0]!, 0, clock), "Worked for 8s");
  assert.equal(workLine(groups[0]!, 0, () => "0s"), "Worked for a moment");
});

test("an answer without a step took from the person's message to its end, not from when it was whole", () => {
  const asked = (id: string, at: number): ChatItem => ({ kind: "you", id, text: "why?", at });
  // The first message isn't among a lane's rows: its time is said beside them.
  const items = [asked("0", 1000), agent("a1", 19000), turn(1, 20000), asked("y2", 30000), agent("a2", 42000), turn(2, 43000)];
  assert.deepEqual(workGroups(laneRows(items, true), false, 1000).map((group) => workLine(group, 0, clock)), ["Worked for 19s", "Worked for 13s"]);
  // Steps count from the first of them, as they did.
  assert.equal(workLine(workGroups(laneRows([asked("0", 1000), tool("r1", "Read a.ts", 5000, 100), agent("a1", 9000), turn(1, 10000)], true), false, 1000)[0]!, 0, clock), "Worked for 5s");
});

test("the last turn of a working thread runs: its clock is live", () => {
  const rows = laneRows([you("0"), agent("a1", 1000), tool("t1", "Run npm test", 2000)], true);
  const [group] = workGroups(rows, true);
  assert.equal(group!.running, true);
  assert.equal(group!.ended, null);
  assert.equal(workLine(group!, 17000, clock), "Working for 16s");
  // Once the thread stops with that call never answered, the turn's end is unknown: it says its steps, no time.
  const [done] = workGroups(rows, false);
  assert.equal(done!.running, false);
  assert.equal(done!.ended, null);
  assert.equal(workLine(done!, 17000, clock), "Worked · 1 step");
  // Had the call come back, the turn ends at the last time an item carries, its duration included.
  const answered = laneRows([you("0"), agent("a1", 1000), tool("t1", "Run npm test", 2000, 500)], true);
  assert.equal(workGroups(answered, false)[0]!.ended, 2500);
});

test("without times the line counts steps instead of inventing a duration", () => {
  const rows = laneRows([you("0"), tool("t1", "Run a"), tool("t2", "Edit b"), agent("a")], true);
  const [group] = workGroups(rows, false);
  assert.equal(workLine(group!, 0, clock), "Worked · 2 steps");
  assert.equal(workLine({ ...group!, running: true }, 0, clock), "Working");
});

test("a turn of words only, without a recorded end, has no line; a person's message closes a turn", () => {
  const rows = laneRows([you("0"), agent("a1", 1), you("y1"), tool("t1", "Run a", 5), you("y2"), agent("a2", 9)], true);
  const groups = workGroups(rows, false);
  assert.deepEqual(groups.map((g) => g.key), ["workstepst1"]);
});

test("a turn whose last tool never came back says no time", () => {
  // The engine stopped during `sleep 30`: the call has no result and no duration, so the turn's end is unknown.
  const rows = laneRows([you("0"), tool("e1", "Run echo p-1", 1000, 284), tool("s1", "Run sleep 30", 1300), you("y2")], true);
  const [group] = workGroups(rows, false);
  assert.equal(group!.ended, null);
  assert.equal(workLine(group!, 60_000, clock), "Worked · 2 steps");
});

test("a turn with only its checkpoint says nothing on its line", () => {
  const rows = laneRows([you("0"), agent("a1"), turn(1), turn(2)], true);
  const groups = workGroups(rows, false);
  assert.equal(groups.at(-1)!.turn, 2);
  assert.equal(groups.at(-1)!.steps, 0);
  assert.equal(workLine(groups.at(-1)!, 0, clock), "");
});

test("a checkpoint listed out of order never makes a turn end before it started", () => {
  // Real lanes can list an earlier turn's checkpoint after later work: its time is hours before the turn's items.
  const rows = laneRows([you("0"), tool("e1", "Run echo design-check", 30_000, 185), tool("s1", "Run sleep 20", 30_300, 20_100), agent("a1", 51_000), turn(2, 1_000)], true);
  const [group] = workGroups(rows, false);
  assert.equal(group!.ended, 51_000);
  assert.equal(workLine(group!, 60_000, clock), "Worked for 21s");
});

test("a finished turn names the model that answered in it, never another turn's", () => {
  const rows = laneRows([you("0"), agent("a1", 2000), turn(1, 9000), you("y2"), agent("a2", 20000), turn(2, 26000), you("y3"), turn(3, 31000)], true);
  const run = (model: string | null, startedAt: number, durationMs: number | null, step = "execute") => ({ model, step, startedAt, durationMs, costUSD: null });
  const runs = [run("opencode/a-free", 1000, 7000), run("claude-haiku-5-5", 9500, 300, "memoryPass"), run("deepseek/deepseek-flash", 19000, 6000), run("openai/gpt-7", 30000, 500)];
  const groups = workGroups(rows, false);
  assert.deepEqual(groups.map((group) => turnModel(group, runs)), ["opencode/a-free", "deepseek/deepseek-flash", null], "a refused turn has none");
  assert.equal(turnModel(groups[1]!, runs.slice(0, 2)), null, "not read yet: nothing is said rather than the turn before's");
  assert.equal(turnModel(groups[0]!, undefined), null);
  assert.equal(turnModel(workGroups(rows.slice(0, 1), true)[0]!, runs), null, "still working");
});

// MARK: - What a closed turn leaves

const notice = (id: string, tone: "failed" | "info"): ChatItem => ({ kind: "notice", id, tone, text: tone });
const answered = (id: string): ChatItem => ({ kind: "question", id, summary: "Run npm install", resolved: true }) as ChatItem;
/** The rows that stand while every turn is closed. */
function left(items: ChatItem[], active: boolean, how: { earlier?: boolean; writing?: boolean; over?: boolean } = {}): string[] {
  const rows = laneRows([you("0"), ...items], true);
  const folded = new Set([...foldedRows(rows, workGroups(rows, active), how).values()].flat());
  return rows.filter((_, index) => !folded.has(index)).map((row) => row.kind + row.id);
}

const LONG = "The invite button never sent anything, because the dialog closed before its form was read. ".repeat(3).trim();

test("while a turn runs nothing its agent says on the way stands as a message; what it ends with does", () => {
  const items = [agent("a1", 1), tool("r1", "Read a.ts", 2, 1), agent("a2", 3), tool("t1", "Run npm test", 4)];
  assert.deepEqual(left(items, true), []);
  assert.deepEqual(left(items.slice(0, 3), true), [], "nor while nothing follows it yet");
  const ended = [...items.slice(0, 3), tool("t1", "Run npm test", 4, 5), agent("a3", 10), turn(1, 11)];
  assert.deepEqual(left(ended, false), ["agenta3", "turnt:turn:1"], "they are its answer in the end");
  assert.deepEqual(left(ended, false, { earlier: true }), ["agenta3", "turnt:turn:1"]);
  assert.deepEqual(left([tool("r1", "Read a.ts", 2, 1), tool("t1", "Run npm test", 4)], true), [], "nothing said yet: the line says the step");
});

test("a message of some length stands while it is the newest, until a step follows it or the next one is written", () => {
  assert.deepEqual([isMessage("Now the edits."), isMessage("I’ll do two things:\n- the form\n- the dialog"), isMessage(LONG), isMessage("It works now.\n\nOne thing is left.")], [false, false, true, true]);
  const long = [agent("a1"), tool("r1", "Read a.ts", 2, 1), says("a2", LONG)];
  assert.deepEqual(left(long, true), ["agenta2"]);
  assert.deepEqual(left([...long, notice("n", "info")], true), ["agenta2", "noticen"]);
  assert.deepEqual(left(long, true, { writing: true }), []);
  assert.deepEqual(left([...long, tool("e1", "Edit a.ts", 4)], true), []);
});

test("its answer stands as soon as the agent is done, though the turn's checks still go on", () => {
  assert.deepEqual(left([tool("e1", "Edit a.ts", 2, 1), says("a", "The button works again.")], true, { over: true }), ["agenta"]);
});

test("one answer is left: words before it stand with it only when nothing was changed in between", () => {
  const remark = "I found the cause. " + LONG, end = says("z", "The invite button works again.");
  assert.deepEqual(left([says("a", remark), tool("e", "Edit a.ts", 2, 1), end, turn(1)], false), ["agentz", "turnt:turn:1"], "a report can't come before the edits it is about");
  assert.deepEqual(left([says("a", "Two things:\n- the form\n- the dialog"), tool("x", "Run node seed.js", 2, 1), end], false), ["agentz"]);
  // A long report, then its page is opened, then "Done.": the report is the answer.
  for (const between of ["Open a page in the browser", "Run npm test", "Run git status --short", "Run npm run dev", "Update its plan"]) {
    assert.deepEqual(left([says("a", LONG), tool("b", between, 2, 1), says("m", "One look at it."), says("z", "Done.")], false), ["agenta", "agentz"], between);
  }
  // Tidying up after the report doesn't make it an old one, and neither does a last edit when it leaves something open.
  for (const between of ["Run rm -f shot.png", "Run git add -A", "Run npm run format"])
    assert.deepEqual(left([tool("e", "Edit a.ts", 2, 1), says("a", LONG), tool("b", between, 2, 1), says("z", "Done.")], false), ["agenta", "agentz"], between);
  const open = LONG + "\n\nI couldn’t test paying by card, so try that before you publish it.";
  assert.deepEqual(left([tool("e", "Edit a.ts", 2, 1), says("a", open), tool("b", "Edit a.ts", 2, 1), says("z", "Done.")], false), ["agenta", "agentz"]);
  assert.deepEqual(left([says("a", open), tool("e", "Edit a.ts", 2, 1), says("m", "Now the form."), tool("b", "Edit b.ts", 2, 1), says("z", "Done.")], false), ["agentz"], "what it said before the work is about the work it was going to do");
});

test("words on the way that the person's next message cut off aren't an answer", () => {
  const cut = [agent("a1", 1), tool("e1", "Edit a.ts", 2, 1), you("y1"), agent("a2", 5), turn(1, 6)];
  assert.deepEqual(left(cut, false), ["youy1", "agenta2", "turnt:turn:1"]);
  assert.deepEqual(left([tool("e1", "Edit a.ts", 2, 1), agent("a1", 3), you("y1")], false), ["agenta1", "youy1"], "it ended with them, for all that is known");
});

test("each turn of a message closes on its own, and the person's words between them stay", () => {
  const items = [agent("a1", 1), tool("r1", "Read a.ts", 2, 1), agent("a2", 3), turn(1, 4), you("y1"), agent("a3", 5), tool("r2", "Read b.ts", 6, 1), agent("a4", 7), turn(2, 8)];
  assert.deepEqual(left(items, false), ["agenta2", "turnt:turn:1", "youy1", "agenta4", "turnt:turn:2"]);
});

test("what went wrong always stays; passing news stays while its message is the newest, and an answered question goes", () => {
  const items = [agent("a1", 1), notice("n1", "info"), tool("r1", "Read a.ts", 2, 1), answered("q1"), notice("n2", "failed"), agent("a2", 3), turn(1, 4)];
  assert.deepEqual(left(items, false), ["noticen1", "noticen2", "agenta2", "turnt:turn:1"]);
  assert.deepEqual(left(items, false, { earlier: true }), ["noticen2", "agenta2", "turnt:turn:1"]);
});

test("a turn that ended keeps its answer while the next one is written", () => {
  const items = [agent("a1", 1), turn(1, 2), you("y1"), agent("a2", 3), tool("r1", "Read a.ts", 4, 1)];
  assert.deepEqual(left(items, true, { writing: true }), ["agenta1", "turnt:turn:1", "youy1"]);
});

test("beside a closed turn stands what it is at: the step, or what its agent said last in one sentence", () => {
  const at = (...items: ChatItem[]) => stepUnderWay(laneRows([you("0"), ...items], true));
  const back = (id: string, summary: string, more: object = {}): ChatItem => ({ ...tool(id, summary, 1, 1), succeeded: true, ...more }) as ChatItem;
  assert.equal(at(back("r1", "Read a.ts"), tool("t1", "Run npm test", 2)), "Running the tests");
  assert.equal(at(back("r1", "Read a.ts"), back("t1", "Run npm test")), "Ran the tests", "not all it did, only the last of it");
  assert.equal(at(tool("t1", "Run npm test", 2), says("a1", "Now the `form`. It has **two** fields.")), "Now the form.");
  assert.equal(at(says("a1", "I’ll read v1.2 of a.ts first"), notice("n", "info")), "I’ll read v1.2 of a.ts first");
  assert.equal(at(says("a1", LONG)), null, "these stand under the line");
  assert.equal(at(back("t1", "Run npm test", { succeeded: undefined, allowed: false })), null, "never a denied one");
  assert.equal(at(agent("a1"), you("y")), null, "nor what came before the person wrote");
  assert.equal(at(), null);
});

test("what an agent's own steps show of its change counts from its last edit, and only what is certain", () => {
  const ran = (command: string, succeeded?: boolean): ChatItem => ({ kind: "tool", id: command, summary: `Run ${command}`, ...(succeeded === undefined ? {} : { succeeded }) }) as ChatItem;
  const edit = ran("x", true), edited = { ...edit, id: "e", summary: "Edit a.ts" } as ChatItem, page = { ...edit, id: "p", summary: "Open a page in the browser" } as ChatItem;
  assert.equal(ownProof([ran("npm test", true)]), null, "nothing was changed");
  assert.deepEqual(ownProof([ran("npm test", true), page, edited]), { opened: false }, "before the edit counts for nothing");
  assert.deepEqual(ownProof([edited, ran("npm test", false), ran("npm test", true), page]), { tests: true, opened: true });
  assert.deepEqual(ownProof([edited, ran("npm test", false)]), { tests: false, opened: false });
  for (const [command, succeeded] of [["npm test | tail -5", true], ["npm test && npm run build", false], ["npm test", undefined], ["npm run lint", true], ["npx jest --version", true], ["npm test -- --help", true], ["npx jest --listTests", true], ["pytest --collect-only", true]] as const) {
    assert.deepEqual(ownProof([edited, ran(command, succeeded)]), { opened: false }, command);
  }
  assert.equal(ownProof([edited, ran("npx playwright install chromium", true)])?.opened, false, "getting a browser opens no page");
  assert.equal(ownProof([edited, { ...edit, id: "m", summary: "Use mcp__playwright__browser_navigate" } as ChatItem])?.opened, true, "another browser may have been used");
});

test("a step may have changed a file unless it is certain that it didn't", () => {
  for (const command of ["git status --short", "ls src | head -5", "npm test", "cat a.ts 2>/dev/null", "cd app && grep -rn x src"]) assert.equal(mayChange({ summary: `Run ${command}` }), false, command);
  for (const command of ["cat > a.ts <<'EOF'", "find . -name x -delete", "npm run lint -- --fix", "node seed.js", "npm run dev", "echo $(rm a)"]) assert.equal(mayChange({ summary: `Run ${command}` }), true, command);
  assert.deepEqual([mayChange({ summary: "Edit a.ts" }), mayChange({ summary: "Edit a.ts", allowed: false }), mayChange({ summary: "Read a.ts" })], [true, false, false]);
});

test("an answer is looked for in its own turn only, and a turn counts what was refused in it", () => {
  const long = (id: string): ChatItem => ({ kind: "agent", id, text: "x".repeat(200) });
  const rows = laneRows([you("0"), long("a1"), turn(1), agent("a2"), turn(2), you("y"), { ...tool("d", "Run a"), allowed: false } as ChatItem, tool("r", "Read a", 1, 1)], true);
  assert.equal(answerAt(rows, 4), 2, "not the long words of the turn before");
  assert.equal(answerAt(rows), -1, "nothing was said since the person wrote");
  assert.deepEqual(workGroups(rows, false).map(({ denied }) => denied), [0, 0, 1]);
});
