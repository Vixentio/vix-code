import assert from "node:assert/strict";
import { test } from "node:test";

import { findInLane, laneRows, rowKey } from "../src/model/findInLane.ts";
import type { ChatItem } from "../src/model/thread.ts";
import { stepsWords, usedApp, callWords, stepNow, type Steps } from "../src/model/steps.ts";
import { askedAbout, editedFile, isCheck, lookWords, rowChanges, rowTools, sharedOutcome, toolVerb, toolWork, troubles, turnFilesWords } from "../src/model/toolRows.ts";
import type { Turn } from "../src/model/turns.ts";
import { workGroups } from "../src/model/turnWork.ts";

const you: ChatItem = { kind: "you", id: "0", text: "go" };
const tool = (id: string, summary: string, reason?: string): ChatItem => ({ kind: "tool", id, summary, succeeded: true, ...(reason ? { reason } : {}) });
const turn = (files: Turn["files"], filesChanged = files.length): Turn =>
  ({ number: 2, base: 1, at: 0, state: "current", expires: null, files, filesChanged, added: 0, removed: 0, truncated: false });

test("a call's line says what it did and to what", () => {
  assert.deepEqual(toolWork("Edit src/a.ts"), { kind: "edit", action: "Edit", target: "src/a.ts", paths: ["src/a.ts"] });
  assert.deepEqual(toolWork("Read src/a.ts, src/b.ts").paths, ["src/a.ts", "src/b.ts"]);
  assert.deepEqual(toolWork("Search the project"), { kind: "search", action: "Search", target: "the project", paths: [] });
  assert.deepEqual(toolWork("Run cat a.ts, b.ts").paths, [], "a command isn't a path");
  assert.equal(toolWork("Look at the page").kind, "other");
  assert.equal(editedFile("Write docs/My notes.md"), "docs/My notes.md");
  assert.equal(editedFile("Edit a.ts, b.ts"), null);
  assert.equal(editedFile("Read a.ts"), null);
});

test("reads and searches in a row fold; edits of one file merge while only edits come between", () => {
  const rows = laneRows([you, tool("r1", "Read a.ts"), tool("s1", "Search src"), tool("r2", "Read b.ts"),
    tool("e1", "Edit a.ts"), tool("e2", "Edit b.ts"), tool("e3", "Write a.ts", "asked again"), tool("t1", "Run npm test"), tool("e4", "Edit a.ts")], true);
  // What an agent did in a row is one line of steps; a word between them starts another.
  assert.deepEqual(rows.map(rowKey), ["stepsr1"]);
  const steps = rows[0] as Steps;
  assert.deepEqual(steps.rows.map(rowKey), ["readsr1", "toole1", "toole2", "toolt1", "toole4"]);
  assert.deepEqual(steps.rows.flatMap((row) => row.kind === "tool" ? [rowTools(row).map((one) => one.id)] : []), [["e1", "e3"], ["e2"], ["t1"], ["e4"]]);
  // Every call still counts as a step, and find still reaches what a merged call said.
  assert.equal(workGroups(rows, false)[0]!.steps, 8);
  assert.deepEqual(findInLane(rows, "asked again").map((match) => [match.key, match.field]), [["stepsr1", "reason:e3"]]);
  assert.deepEqual(laneRows([you, tool("a", "Read a.ts"), { kind: "agent", id: "w", text: "Now b." }, tool("b", "Read b.ts")], true).map(rowKey), ["stepsa", "agentw", "stepsb"]);
});

const steps = (...lines: string[]) => laneRows([you, ...lines.map((line, index) => tool(String(index), line))], true)[0] as Steps;

test("a line of steps says what was done in plain words, never a command", () => {
  assert.equal(stepsWords(steps("Read a.ts", "Read src/b.ts", "Search src", "Edit src/b.ts", "Run npm test")), "Read 2 files, searched the code, edited b.ts, ran the tests");
  assert.equal(stepsWords(steps("Run ls -la", "Run cat x")), "Ran 2 commands");
  assert.equal(stepsWords(steps("Run npm run typecheck", "Run npm test")), "Checked its work");
  assert.equal(stepsWords(steps("Run git status", "Use mcp__supabase__query_logs", "Use mcp__supabase__list_tables")), "Ran a command, used Supabase 2 times");
  assert.equal(stepsWords(steps("Use WebSearch", "Use WebSearch", "Update its plan")), "Searched the web 2 times, updated its to-do list");
  assert.equal(stepNow(steps("Read a.ts", "Edit src/b.ts").rows.at(-1)!), "Editing b.ts");
  assert.equal(stepsWords(steps("Edit a.css", "Open a page in the browser")), "Edited a.css, opened a page in the browser");
  assert.equal(stepsWords(steps("Go to a page in the browser", "Look at the page", "Edit a.css", "Click on the page", "Click on the page", "Take a picture of the page")),
    "Tried it in the browser, edited a.css", "many steps in the browser are one thing it did");
  assert.equal(stepsWords(steps("Open a page in the browser", "Change the page’s width", "Take a picture of the page")), "Looked at it in the browser");
  assert.equal(stepNow(steps("Click on the page").rows.at(-1)!), "Clicking on the page");
});

test("a command is said by what it was for: the agent's own words first, then what the program does", () => {
  const said = (summary: string, purpose?: string) => callWords({ summary, ...(purpose ? { result: { purpose } } : {}) }, "Done");
  assert.equal(said("Run curl -s localhost:3000", "Check that the preview still answers"), "Check that the preview still answers");
  assert.equal(said("Run cd app && CI=1 npm test"), "Ran the tests");
  assert.equal(said("Run git diff --stat"), "Looked at what changed");
  assert.equal(said('Run echo "run the tests"'), "Ran a command", "words in quotes aren't what it does");
  assert.equal(said("Run ./deploy-things"), "Ran a command");
  assert.equal(callWords({ summary: "Run npm ci" }, "Running"), "Installing packages");
  assert.deepEqual(usedApp("mcp__claude_ai_Google_Drive__search_files"), { app: "Google Drive", what: "Search files" });
  assert.deepEqual(usedApp("mcp__8e47e964-2f6e-4cdc-9706-4ec27d88d99f__query_logs"), { app: "a connected app", what: "Query logs" });
  assert.equal(usedApp("WebSearch"), null);
});

test("a row that merges leaves the items it's made from alone", () => {
  const first = tool("e1", "Edit a.ts");
  laneRows([you, first, tool("e2", "Edit a.ts")], true);
  assert.equal("more" in first, false);
});

test("a folded row counts files once, and names the first ones", () => {
  const look = (...lines: string[]) => lookWords(lines.map((summary) => ({ summary })));
  assert.deepEqual(look("Read src/routes.ts", "Read src/VatTable.ts", "Read a.ts", "Read b.ts", "Read c.ts", "Read d.ts", "Read src/routes.ts"),
    { action: "Read", name: "6 files", detail: "routes.ts, VatTable.ts and 4 more" });
  assert.deepEqual(look("Read a/x.ts", "Read a/y.ts", "Read a/z.ts").detail, "x.ts, y.ts and z.ts");
  assert.deepEqual(look("Read a/x.ts", "Search src", "Search the project"), { action: "Read", name: "x.ts", detail: "a, 2 searches" });
  assert.deepEqual(look("Search src", "Search src"), { action: "Search", name: "src", detail: "2 searches" });
  assert.deepEqual(look("Search src", "Search the project").name, "2 places");
});

test("the verb says only what happened", () => {
  assert.equal(toolVerb("Edit", "Done"), "Edited");
  assert.equal(toolVerb("Edit", "Running"), "Editing");
  assert.equal(toolVerb("Edit", "Denied"), "Edit");
  assert.equal(toolVerb("Edit", "Failed"), "Edit");
  assert.equal(toolVerb("Run", "Failed"), "Ran");
  assert.equal(toolVerb("Run", "Denied"), "Run");
  assert.equal(toolVerb("Look at the page", "Done"), "Looked at the page");
  assert.equal(toolVerb("Look at the page", "Running"), "Looking at the page");
  assert.equal(toolVerb("Look at the page", "Denied"), "Look at the page");
  assert.equal(sharedOutcome(["Done", "Failed"]), "Done");
  assert.equal(sharedOutcome(["Denied", "Denied"]), "Denied");
  assert.equal(troubles(["Done", "Failed", "Denied"]), "1 failed, 1 denied");
  assert.equal(troubles(["Done"]), "");
});

test("only a check's own ending says it passed", () => {
  for (const command of ["pnpm typecheck", "npm test -w app", "cd app && npx vitest run", "cargo clippy", "go vet ./...", "tsc --noEmit"]) assert.ok(isCheck(command), command);
  for (const command of ["npm test | tail -5", "npm test || true", "npm test; echo done", "npm test &", "mkdir build", "cat tests/a.ts", "npm install", "npm install --save-dev vitest", "npm view vitest version", "yarn add jest", "python3 -m pip install pytest", "uv add ruff", "npm test && git status"]) assert.ok(!isCheck(command), command);
});

test("a turn's counts stand on the file's last row, and only for files the turn recorded", () => {
  const changes = rowChanges([{ key: "e1", summary: "Edit a.ts" }, { key: "t1", summary: "Run npm test" }, { key: "e2", summary: "Edit a.ts" }, { key: "e3", summary: "Edit gone.ts" }],
    turn([{ path: "a.ts", change: "modified", added: 42, removed: 6 }]));
  assert.deepEqual([...changes], [["e2", { turn: 2, file: { path: "a.ts", change: "modified", added: 42, removed: 6 } }]]);
  assert.equal(rowChanges([{ key: "e1", summary: "Edit a.ts" }], undefined).size, 0);
  assert.equal(turnFilesWords(turn([], 3)), "3 files");
  assert.equal(turnFilesWords(turn([])), "");
});

test("a call whose question waits for the person is named by its own line, and no longer once it is answered", () => {
  const question = { kind: "question", id: "q", summary: "Run `curl -sI https://example.com`", reason: "Makes a network request.", resolved: false } as ChatItem;
  assert.deepEqual([...askedAbout([question])], ["Run curl -sI https://example.com"]);
  assert.equal(askedAbout([{ ...question, resolved: true } as ChatItem]).size, 0);
});
