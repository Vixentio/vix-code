import assert from "node:assert/strict";
import { test } from "node:test";

import type { ChatItem } from "../src/model/thread.ts";
import { createStore, type Ports } from "../src/store.ts";
import { estimatedCell, fitGeometry, openingGeometry, SCROLLBAR_WIDTH, TERMINAL_CHROME_HEIGHT, TERMINAL_PADDING } from "../src/terminal/geometry.ts";
import { defaultTab, laneView } from "../src/terminal/laneView.ts";
import { rawLines } from "../src/terminal/raw.ts";
import { readFileSync } from "node:fs";

import { parseAgents } from "../src/model/agents.ts";
import { MAX_WORD, MAX_WORDS, splitCommand, TERMINAL_AGENTS, terminalPresets } from "../src/terminal/presets.ts";
import { addQuote, QUOTE_CHARS, QUOTE_LINES, quotedOutput, terminalQuote } from "../src/terminal/quote.ts";
import {
  cleanTitle, createTerminalSessions, PASTE_PIECE, pasteParts, programList, RECONNECTED, remoteEndedMessage, RESTARTED, SCROLLBACK, TITLE_LIMIT, trimScrollback, type CoreTab, type Launch, type TerminalPort,
} from "../src/terminal/sessions.ts";
import type { TerminalPage } from "../src/model/terminalTabs.ts";
import { SHORTCUTS, shortcutFor } from "../src/ui/shortcuts.ts";
import { commandSpecs, menuState } from "../src/ui/palette/items.ts";
import { runCommand, type CommandContext } from "../src/ui/palette/run.ts";

test("the raw view shows only what the events carry: words, commands and their outcomes", () => {
  const items: ChatItem[] = [
    { kind: "you", id: "0", text: "Fix the refund dialog" },
    { kind: "agent", id: "1", text: "I'll read the dialog first." },
    { kind: "tool", id: "t1", summary: "Read src/RefundDialog.tsx", allowed: true, succeeded: true },
    { kind: "tool", id: "t2", summary: "git commit -am 'wip'", allowed: false, reason: "Agents never write git outside Publish." },
    { kind: "tool", id: "t3", summary: "Run pnpm test", succeeded: false, reason: "2 tests failed" },
    { kind: "tool", id: "t4", summary: "Run pnpm build" },
    { kind: "question", id: "q1", summary: "Run `pnpm add -D vitest`", reason: "", offersAlwaysAllow: true, resolved: false },
    { kind: "notice", id: "n1", tone: "failed", text: "The agent stopped." },
  ];
  const lines = rawLines(items, true);
  assert.deepEqual(lines.map((line) => [line.mark, line.text, line.status ?? ""]), [
    ["›", "Fix the refund dialog", ""],
    ["", "I'll read the dialog first.", ""],
    ["$", "Read src/RefundDialog.tsx", "Done"],
    ["$", "git commit -am 'wip'", "Denied"],
    ["⊘", "Agents never write git outside Publish.", ""],
    ["$", "Run pnpm test", "Failed"],
    ["✕", "2 tests failed", ""],
    ["$", "Run pnpm build", "Running"],
    ["", "Asks: Run `pnpm add -D vitest`", ""],
    ["✕", "The agent stopped.", ""],
  ]);
  assert.equal(new Set(lines.map((line) => line.id)).size, lines.length);
  // A tool with no result when the lane has stopped says so; nothing is invented.
  assert.equal(rawLines([items[5]!], false)[0]!.status, "No result");
  assert.deepEqual(rawLines([], true), []);
});

test("⌘\\ toggles Raw and returns to the tab shown before; Terminal asks once", () => {
  laneView.reset();
  assert.equal(laneView.tab("a", defaultTab(false)), "Diff");
  assert.equal(defaultTab(true), "Activity");
  laneView.setTab("a", "Activity");
  laneView.toggleRaw("a", "Diff");
  assert.equal(laneView.tab("a", "Diff"), "Raw");
  laneView.toggleRaw("a", "Diff");
  assert.equal(laneView.tab("a", "Diff"), "Activity");
  laneView.setRawScroll("a", 120);
  assert.equal(laneView.rawScroll("a"), 120);
  assert.equal(laneView.tab("b", "Diff"), "Diff", "lanes are independent");
  let changes = 0;
  const stop = laneView.subscribe(() => changes++);
  laneView.takeTheWheel("a");
  assert.equal(laneView.tab("a", "Diff"), "Terminal");
  assert.equal(laneView.consumeWheel("a"), true);
  assert.equal(laneView.consumeWheel("a"), false);
  stop();
  assert.equal(changes, 1);
});

function fakePort() {
  const calls: string[] = [];
  let output: (event: { id: string; data: string }) => void = () => undefined;
  let exit: (event: { id: string; code: number | null }) => void = () => undefined;
  let next = 0;
  let listed: CoreTab[] = [];
  let kept: TerminalPage[] = [];
  const busy = new Map<string, string>();
  let answer: (lane: string, launch: Launch | null, resume: string | null) => Promise<{ id: string; title: string }> =
    async (_lane, launch) => ({ id: `x${++next}`, title: launch?.kind === "agent" ? "Claude Code" : "Shell" });
  const port: TerminalPort = {
    tabs: async (lane) => { calls.push(`tabs ${lane}`); return listed; },
    open: async (lane, cols, rows) => { calls.push(`open ${lane} ${cols}x${rows}`); return answer(lane, null, null); },
    create: async (lane, cols, rows, launch, resume) => {
      calls.push(`create ${lane} ${cols}x${rows} ${JSON.stringify(launch)}${resume ? ` resume ${resume}` : ""}`);
      return answer(lane, launch, resume);
    },
    rename: async (id, title) => { calls.push(`rename ${id} ${title}`); return title; },
    write: async (id, data) => { calls.push(`write ${id} ${JSON.stringify(data)}`); },
    resize: async (id, cols, rows) => { calls.push(`resize ${id} ${cols}x${rows}`); },
    ack: async (id, count) => { calls.push(`ack ${id} ${count}`); },
    close: async (id) => { calls.push(`close ${id}`); },
    running: async (id) => { calls.push(`running ${id}`); return busy.get(id) ?? null; },
    pages: async () => kept,
    openPage: async (project, cols, rows) => {
      calls.push(`openPage ${project} ${cols}x${rows}`);
      const { id, title } = await answer(project, null, null);
      return { page: `page-${id}`, id, title };
    },
    openMachine: async (machine, agent, cols, rows) => {
      calls.push(`openMachine ${machine} ${agent} ${cols}x${rows}`);
      const { id, title } = await answer(machine, null, null);
      return { page: `page-${id}`, id, title };
    },
    continueSession: async (agent, session, cols, rows) => {
      calls.push(`continueSession ${agent} ${session} ${cols}x${rows}`);
      const { id, title } = await answer("p1", null, null);
      return { page: `page-${id}`, id, title, project: "p1" };
    },
    signIn: async (agent, profile, cols, rows) => {
      calls.push(`signIn ${agent} ${profile} ${cols}x${rows}`);
      const { id, title } = await answer(agent, null, null);
      return { page: `page-${id}`, id, title };
    },
    openLink: async (id, url) => { calls.push(`openLink ${id} ${url}`); },
    onOutput: async (handler) => { output = handler; return () => undefined; },
    onExit: async (handler) => { exit = handler; return () => undefined; },
  };
  return {
    port, calls, busy,
    keep: (pages: TerminalPage[]) => { kept = pages; },
    emit: (id: string, data: string) => output({ id, data }),
    exit: (id: string, code: number | null = 0) => exit({ id, code }),
    answerWith: (next: typeof answer) => { answer = next; },
    list: (tabs: CoreTab[]) => { listed = tabs; },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("Terminal opens the lane's shell through the core, keeps its scrollback and acknowledges every output event", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  assert.deepEqual(sessions.lane("lane").tabs, []);
  // Writes to a tab the core never opened go nowhere.
  sessions.write("x1", "ls\r");
  assert.equal(fake.calls.length, 0);
  // Output that beats `open`'s answer is kept for it.
  fake.answerWith(async () => { fake.emit("x1", "prompt$ "); return { id: "x1", title: "Shell" }; });
  await sessions.wheel("lane", 80, 24);
  const lane = sessions.lane("lane");
  assert.equal(lane.active, "x1");
  assert.deepEqual(lane.tabs.map((tab) => [tab.title, tab.state, tab.scrollback]), [["Shell", "open", "prompt$ "]]);
  const seen: string[] = [];
  const stop = sessions.onOutput("x1", (data) => seen.push(data));
  fake.emit("x1", "hello\r\n");
  fake.emit("other", "not ours");
  assert.deepEqual(seen, ["hello\r\n"]);
  assert.equal(sessions.tab("x1")?.scrollback, "prompt$ hello\r\n");
  stop();
  sessions.write("x1", "e");
  sessions.write("x1", "cho\r");
  sessions.resize("x1", 120, 40);
  await settle();
  assert.deepEqual(fake.calls.filter((call) => !call.startsWith("ack")), [
    "tabs lane", "open lane 80x24", "resize x1 120x40", 'write x1 "e"', 'write x1 "cho\\r"',
  ]);
  assert.equal(fake.calls.filter((call) => call.startsWith("ack")).length, 3);
  // Terminal again shows what's there rather than opening another.
  await sessions.wheel("lane", 80, 24);
  assert.equal(fake.calls.filter((call) => call.startsWith("open")).length, 1);
  fake.exit("x1");
  assert.deepEqual([sessions.tab("x1")?.state, sessions.tab("x1")?.message], ["ended", "The shell ended."]);
  sessions.write("x1", "ls\r");
  assert.ok(!fake.calls.includes('write x1 "ls\\r"'), "nothing is written after it ends");
});

test("a refusal is shown as the core's sentence, and a closed tab is gone", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  fake.answerWith(async () => { throw { reason: "tooManyTerminals", message: "Close one of the open terminals to open another." }; });
  await sessions.wheel("lane", 80, 24);
  assert.deepEqual([sessions.lane("lane").tabs.length, sessions.lane("lane").message], [0, "Close one of the open terminals to open another."]);
  fake.answerWith(async () => { throw new Error("raw"); });
  await sessions.create("lane", 80, 24, { kind: "shell" });
  assert.equal(sessions.lane("lane").message, "The terminal couldn't start.");
  fake.answerWith(async () => ({ id: "x2", title: "Shell" }));
  await sessions.create("lane", 80, 24, { kind: "shell" });
  assert.equal(sessions.lane("lane").message, null);
  await sessions.close("x2");
  assert.deepEqual([sessions.lane("lane").tabs.length, sessions.lane("lane").active], [0, null]);
  assert.ok(fake.calls.includes("close x2"));
});

test("input a program isn't reading is refused by the core and the tab stays open", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  await sessions.wheel("lane", 80, 24);
  fake.port.write = async () => { throw { reason: "terminalBusy", message: "The terminal isn't reading input right now, so that wasn't sent." }; };
  sessions.write("x1", "x".repeat(1000));
  await settle();
  assert.deepEqual([sessions.tab("x1")?.state, sessions.tab("x1")?.message], ["open", "The terminal isn't reading input right now, so that wasn't sent."]);
  fake.port.write = async () => { throw { reason: "terminalFailed", message: "raw" }; };
  sessions.write("x1", "y");
  await settle();
  assert.equal(sessions.tab("x1")?.message, "The terminal stopped taking input.");
});

test("a removed project's terminals leave the window, those under its conversations too, and are read again when it's back", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  const web = { id: "kept", project: "web", title: "acme-web" }, api = { id: "other", project: "api", title: "acme-api" };
  fake.keep([web, api]);
  await sessions.loadPages();
  await sessions.wheel("lane", 80, 24);
  await sessions.wheel("elsewhere", 80, 24);
  assert.equal(sessions.lane("lane").tabs.length, 1);
  fake.keep([api]);
  sessions.dropProject("web", ["lane"]);
  assert.deepEqual([sessions.pages(), sessions.lane("lane").tabs.length, sessions.lane("elsewhere").tabs.length], [[api], 0, 1]);
  await sessions.readPages();
  assert.deepEqual(sessions.pages(), [api]);
  fake.keep([web, api]);
  await sessions.readPages();
  assert.deepEqual(sessions.pages(), [web, api]);
  fake.port.tabs = async () => [{ id: "back", title: "Shell", state: "waiting", scrollback: "$ ls" }];
  await sessions.load("lane");
  assert.deepEqual(sessions.lane("lane").tabs.map(({ id, state }) => [id, state]), [["back", "waiting"]]);
});

test("a project's terminal is a tab of its own: named by its first shell, split inside, gone with its last", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  fake.keep([{ id: "kept", project: "web", title: "acme-web" }]);
  await sessions.loadPages();
  await sessions.loadPages();
  assert.deepEqual(sessions.pages(), [{ id: "kept", project: "web", title: "acme-web" }], "back after a quit");
  fake.answerWith(async (_lane, launch) => (launch ? { id: "b", title: "Shell" } : { id: "a", title: "acme-api" }));
  assert.deepEqual(await sessions.newPage("api", 120, 40), { page: "page-a" });
  assert.deepEqual(sessions.pages().map((page) => [page.project, page.title]), [["web", "acme-web"], ["api", "acme-api"]]);
  assert.equal(sessions.lane("page-a").active, "a");
  await sessions.create("page-a", 60, 40, { kind: "shell" }, "split");
  assert.equal(sessions.lane("page-a").split, "b");
  await sessions.renamePage("page-a", " api server ");
  assert.equal(sessions.pages()[1]!.title, "api server");
  await sessions.closePage("page-a");
  assert.deepEqual(sessions.pages().map((page) => page.id), ["kept"]);
  assert.deepEqual(fake.calls.filter((call) => call.startsWith("close")).sort(), ["close a", "close b"]);
  // A refusal is the core's own sentence, and adds no tab.
  fake.answerWith(async () => { throw { reason: "folderMissing", message: "The project folder isn't there." }; });
  assert.deepEqual(await sessions.newPage("web", 80, 24), { error: "The project folder isn't there." });
  assert.equal(sessions.pages().length, 1);
});

test("a command is put at a new terminal's prompt once the shell is quiet, without Return, and never into the person's typing", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  await sessions.newPage("web", 80, 24);
  const wrote = () => fake.calls.filter((call) => call.startsWith("write"));
  const typing = sessions.typeAtPrompt("x1", "npm install -g @openai/codex", false, 20, 2_000);
  fake.emit("x1", "Last login\r\n");
  // The shell asks the terminal what it is; xterm's answer isn't the person typing.
  sessions.write("x1", "\x1b[?1;2c");
  setTimeout(() => fake.emit("x1", "web $ "), 25);
  await typing;
  await settle();
  assert.deepEqual(wrote(), ['write x1 "\\u001b[?1;2c"', 'write x1 "npm install -g @openai/codex"']);
  await sessions.newPage("web", 80, 24);
  const late = sessions.typeAtPrompt("x2", "npm install", true, 20, 40);
  sessions.write("x2", "l");
  await late;
  await settle();
  assert.deepEqual(wrote().slice(2), ['write x2 "l"']);
});

test("a terminal on another machine says when its connection was lost, and Reconnect opens a shell there in its place", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  fake.answerWith(async () => ({ id: "a", title: "build-box" }));
  assert.deepEqual(await sessions.newMachinePage("box", null, 120, 40), { page: "page-a" });
  assert.deepEqual(sessions.pages(), [{ id: "page-a", machine: "box", title: "build-box" }]);
  assert.ok(fake.calls.includes("openMachine box null 120x40"));
  fake.emit("a", "npm run dev\r\n");
  fake.exit("a", 255);
  assert.deepEqual([sessions.tab("a")?.state, sessions.tab("a")?.message], ["ended", "The connection was lost or couldn’t be made. ssh says why above."]);
  // Reconnect that fails says why and stays; the next one takes the tab's place, with what it printed and a line over the new shell.
  fake.answerWith(async () => { throw { reason: "machineNotFound", message: "That machine isn’t in Vix Code any more." }; });
  await sessions.resume("a", 80, 24);
  assert.deepEqual([sessions.tab("a")?.state, sessions.tab("a")?.message], ["ended", "That machine isn’t in Vix Code any more."]);
  fake.answerWith(async () => ({ id: "b", title: "build-box" }));
  await sessions.resume("a", 80, 24);
  assert.equal(sessions.lane("page-a").active, "b");
  assert.equal(sessions.tab("b")?.scrollback, `npm run dev\r\n${RECONNECTED}`);
  assert.ok(!RECONNECTED.includes("Vix Code quit"));
  // Taken off the list, its terminals leave the window; the core has closed them already.
  const before = fake.calls.length;
  sessions.dropMachine("box");
  assert.deepEqual([sessions.pages(), sessions.tab("b")], [[], undefined]);
  assert.equal(fake.calls.length, before);
});

test("a sign-in opens with no lane or project: in no strip, ended with what runs in it, and why it can't is told", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  fake.answerWith(async () => ({ id: "a", title: "Sign in · OpenCode" }));
  assert.deepEqual(await sessions.newSignIn("opencode", "p1", 80, 15), { page: "page-a" });
  assert.ok(fake.calls.includes("signIn opencode p1 80x15"));
  assert.deepEqual(sessions.pages(), []);
  assert.deepEqual([sessions.tab("a")?.kind, sessions.tab("a")?.state], ["signIn", "open"]);
  sessions.write("a", "2");
  fake.exit("a");
  assert.equal(sessions.lane("page-a").tabs[0]?.state, "ended", "its row reads that it ended");
  await sessions.endSignIn("page-a");
  assert.ok(fake.calls.includes("close a"));
  assert.deepEqual([sessions.tab("a"), sessions.lane("page-a").tabs], [undefined, []]);
  fake.answerWith(async () => { throw { reason: "agentNotInstalled", message: "OpenCode isn't installed on this computer." }; });
  assert.deepEqual(await sessions.newSignIn("opencode", "p1", 80, 15), { error: "OpenCode isn't installed on this computer." });
});

test("an outside session goes on in a page of its project, and why it can't is told", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  fake.answerWith(async () => ({ id: "a", title: "Claude Code" }));
  assert.deepEqual(await sessions.newSessionPage("claudeCode", "s1", 100, 30), { page: "page-a" });
  assert.deepEqual(sessions.pages(), [{ id: "page-a", project: "p1", title: "Claude Code" }]);
  assert.equal(sessions.tab("a")?.kind, "agent");
  assert.ok(fake.calls.includes("continueSession claudeCode s1 100x30"));
  fake.answerWith(async () => { throw { reason: "folderMissing", message: "The folder this session worked in isn't there any more." }; });
  assert.deepEqual(await sessions.newSessionPage("claudeCode", "s1", 100, 30), { reason: "folderMissing", error: "The folder this session worked in isn't there any more." });
  assert.equal(sessions.pages().length, 1);
});

test("a machine's terminal keeps the address it started with after the machine is changed, and takes the new one when it reconnects", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  fake.answerWith(async () => ({ id: "a", title: "build-box" }));
  await sessions.newMachinePage("box", null, 120, 40);
  let listed: TerminalPage[] = [{ id: "page-a", machine: "box", address: { host: "build-box" }, title: "build-box" }];
  fake.port.pages = async () => listed;
  await sessions.refreshAddresses();
  assert.deepEqual(sessions.pages(), listed);
  fake.exit("a", 255);
  assert.deepEqual(sessions.pages()[0]!.address, { host: "build-box" }, "an ended one keeps it too");
  listed = [{ id: "page-a", machine: "box", title: "studio.local" }];
  fake.answerWith(async () => ({ id: "b", title: "studio.local" }));
  await sessions.resume("a", 80, 24);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual([sessions.pages()[0]!.address, sessions.pages()[0]!.title], [undefined, "studio.local"]);
  // A read that fails changes nothing.
  fake.port.pages = async () => { throw new Error("raw"); };
  await sessions.refreshAddresses();
  assert.equal(sessions.pages().length, 1);
});

test("how a program on another machine ended is told from the connection ending", () => {
  const shell = { kind: "shell", title: "build-box" } as const;
  const agent = { kind: "agent", title: "Goose · build-box" } as const;
  assert.equal(remoteEndedMessage(shell, 0), "The shell ended.");
  assert.equal(remoteEndedMessage(shell, 127), "The shell ended.", "a shell ends with its last command's code");
  assert.equal(remoteEndedMessage(agent, 0), "Goose · build-box ended.");
  assert.match(remoteEndedMessage(agent, 127), /wasn’t found on the machine/);
  assert.match(remoteEndedMessage(agent, 255), /connection was lost/);
  assert.equal(remoteEndedMessage(shell, null), "The connection ended.");
});

test("closing a tab with a program running asks first; at a prompt it closes at once", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  await sessions.create("lane", 80, 24, { kind: "shell" });
  await sessions.create("lane", 80, 24, { kind: "shell" });
  fake.busy.set("x1", "npm");
  assert.equal(sessions.lane("lane").active, "x2");
  await sessions.askClose(["x1"]);
  assert.deepEqual(sessions.lane("lane").closing, { ids: ["x1"], programs: ["npm"] });
  assert.equal(sessions.lane("lane").active, "x1", "the question shows over the tab it's about");
  await sessions.answerClose("lane", false);
  assert.equal(sessions.lane("lane").closing, null);
  assert.equal(sessions.lane("lane").tabs.length, 2, "kept");
  // It ends on its own while the question stands: nothing is left to ask, and its output stays.
  await sessions.askClose(["x1"]);
  fake.exit("x1");
  assert.equal(sessions.lane("lane").closing, null);
  assert.equal(sessions.tab("x1")!.state, "ended");
  await sessions.askClose(["x1"]);
  await sessions.askClose(["x2"]);
  assert.deepEqual(sessions.lane("lane").tabs, []);
  await sessions.create("lane", 80, 24, { kind: "shell" });
  fake.busy.set("x3", "vim");
  await sessions.askClose(["x3"]);
  await sessions.answerClose("lane", true);
  assert.deepEqual(sessions.lane("lane").tabs, []);
  assert.equal(programList(["npm", "vim", "npm"]), "“npm” and “vim”");
  assert.equal(programList(["npm", "vim", "node"]), "“npm”, “vim” and “node”");
});

test("while a pane is dragged the program hears one size at a time, the last one last", async () => {
  const fake = fakePort();
  const answers: (() => void)[] = [];
  const told: string[] = [];
  const sessions = createTerminalSessions({
    ...fake.port, resize: (_id, cols, rows) => new Promise<void>((done) => { told.push(`${cols}x${rows}`); answers.push(done); }),
  });
  await sessions.create("lane", 80, 24, { kind: "shell" });
  for (const cols of [79, 78, 77, 60]) sessions.resize("x1", cols, 24);
  assert.deepEqual(told, ["79x24"], "sent side by side they could arrive out of order");
  answers.shift()!();
  await settle();
  assert.deepEqual(told, ["79x24", "60x24"], "what it was in between doesn't matter any more");
  answers.shift()!();
  await settle();
  sessions.resize("x1", 90, 30);
  assert.deepEqual(told.at(-1), "90x30");
});

test("a long paste goes in pieces the core takes, in order, and waits for a program that is still reading", async () => {
  assert.deepEqual(pasteParts("abcdef", 4), ["abcd", "ef"]);
  assert.deepEqual(pasteParts("abc😀d", 4), ["abc", "😀d"], "a pair is never cut");
  assert.ok(PASTE_PIECE * 3 <= 64 * 1024, "within the core's bytes for one write, whatever the letters");
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  await sessions.create("lane", 80, 24, { kind: "shell" });
  const written: string[] = [];
  let busy = 3;
  fake.port.write = async (_id, data) => {
    if (written.length === 1 && busy-- > 0) throw { reason: "terminalBusy", message: "The terminal isn't reading." };
    written.push(data);
  };
  const paste = "é".repeat(PASTE_PIECE * 2 + 5);
  sessions.write("x1", paste);
  sessions.write("x1", "\r");
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(written.slice(0, -1).join(""), paste);
  assert.equal(written.at(-1), "\r", "what is typed after it comes after it");
  assert.equal(sessions.tab("x1")!.message, null);
});

test("a lane has several tabs: new ones from presets, one beside another, renamed and closed", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  await sessions.wheel("lane", 80, 24);
  await sessions.create("lane", 100, 30, { kind: "agent", agent: "claudeCode" });
  await sessions.create("lane", 50, 30, { kind: "command", argv: ["npm", "run", "dev"] }, "split");
  let lane = sessions.lane("lane");
  assert.deepEqual(lane.tabs.map((tab) => [tab.id, tab.kind, tab.agent]), [["x1", "shell", null], ["x2", "agent", "claudeCode"], ["x3", "command", null]]);
  assert.deepEqual([lane.active, lane.split], ["x2", "x3"], "the new agent tab is shown, the command beside it");
  assert.ok(fake.calls.includes('create lane 100x30 {"kind":"agent","agent":"claudeCode"}'));
  assert.ok(fake.calls.includes('create lane 50x30 {"kind":"command","argv":["npm","run","dev"]}'));
  // Choosing the tab beside swaps the two; the split ends on request.
  sessions.activate("lane", "x3");
  assert.deepEqual([sessions.lane("lane").active, sessions.lane("lane").split], ["x3", "x2"]);
  sessions.split("lane", "x3");
  assert.equal(sessions.lane("lane").split, "x2", "the shown tab can't be beside itself");
  sessions.split("lane", null);
  assert.equal(sessions.lane("lane").split, null);
  sessions.split("lane", "x1");
  // A name is one bounded line; the core's answer is kept, a refusal puts the old one back with its sentence.
  await sessions.rename("x1", "  dev\nserver  ");
  assert.equal(sessions.tab("x1")?.title, "dev server");
  assert.ok(fake.calls.includes("rename x1 dev server"));
  await sessions.rename("x1", "   ");
  assert.equal(sessions.tab("x1")?.title, "dev server");
  fake.port.rename = async () => { throw { reason: "invalidInput", message: "A tab needs a name." }; };
  await sessions.rename("x1", "x".repeat(80));
  assert.deepEqual([sessions.tab("x1")?.title, sessions.tab("x1")?.message], ["dev server", "A tab needs a name."]);
  assert.equal(cleanTitle("é".repeat(80)).length, TITLE_LIMIT);
  // Closing the shown tab shows the one beside it, alone.
  await sessions.close("x3");
  lane = sessions.lane("lane");
  assert.deepEqual([lane.active, lane.split, lane.tabs.length], ["x1", null, 2]);
  await sessions.close("x1");
  assert.equal(sessions.lane("lane").active, "x2");
});

test("tabs kept from the last run come back waiting and get a fresh shell under the restart line", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  fake.list([
    { id: "old1", title: "dev server", state: "waiting", scrollback: "$ npm run dev\r\nready\r\n" },
    { id: "old2", title: "Codex", state: "ended", scrollback: "codex\r\n" },
  ]);
  await Promise.all([sessions.load("lane"), sessions.load("lane")]);
  assert.equal(fake.calls.filter((call) => call === "tabs lane").length, 1, "read once");
  let lane = sessions.lane("lane");
  assert.deepEqual(lane.tabs.map((tab) => [tab.id, tab.state, tab.message]), [["old1", "waiting", null], ["old2", "ended", "It had ended before Vix Code quit."]]);
  assert.equal(lane.active, "old1");
  // Terminal shows them; it opens nothing new.
  await sessions.wheel("lane", 80, 24);
  assert.ok(!fake.calls.some((call) => call.startsWith("open")));
  fake.answerWith(async (_lane, _launch, resume) => {
    fake.emit("new1", "$ ");
    return { id: resume === "old1" ? "new1" : "new2", title: resume === "old1" ? "dev server" : "Codex" };
  });
  const resuming = sessions.resume("old1", 90, 20);
  assert.equal(sessions.tab("old1")?.state, "starting");
  await resuming;
  assert.ok(fake.calls.includes('create lane 90x20 {"kind":"shell"} resume old1'), "always a shell, never the old program");
  lane = sessions.lane("lane");
  assert.deepEqual(lane.tabs.map((tab) => tab.id), ["new1", "old2"], "it keeps its place under its new id");
  assert.equal(lane.active, "new1");
  assert.equal(sessions.tab("new1")?.scrollback, `$ npm run dev\r\nready\r\n${RESTARTED}$ `);
  assert.ok(RESTARTED.includes("Restarted after Vix Code quit"));
  // A late exit of the old id changes nothing.
  fake.exit("old1");
  assert.equal(sessions.tab("new1")?.state, "open");
  // An ended tab starts again without the line; a refusal keeps it as it was, with the core's sentence.
  fake.answerWith(async () => { throw { reason: "copyUnavailable", message: "This lane's copy isn't available." }; });
  await sessions.resume("old2", 80, 24);
  assert.deepEqual([sessions.tab("old2")?.state, sessions.tab("old2")?.message], ["ended", "This lane's copy isn't available."]);
  fake.answerWith(async () => ({ id: "new2", title: "Codex" }));
  await sessions.resume("old2", 80, 24);
  assert.equal(sessions.tab("new2")?.scrollback, "codex\r\n\r\n");
});

test("Setup run again replaces its tab: a tab the core closed for the run leaves the window too", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  await sessions.load("lane");
  await sessions.create("lane", 80, 24, { kind: "shell" });
  // The first Setup run: the core opened a tab and lists it with the shell.
  fake.list([{ id: "x1", title: "Shell", state: "open", scrollback: "" }, { id: "s1", title: "Setup", state: "open", scrollback: "" }]);
  await sessions.adopt("lane", { id: "s1", title: "Setup" });
  assert.deepEqual(sessions.lane("lane").tabs.map((tab) => tab.id), ["x1", "s1"]);
  // Run again: the core closed s1 (an exclusive run keeps one tab) and lists s2 in its place.
  fake.list([{ id: "x1", title: "Shell", state: "open", scrollback: "" }, { id: "s2", title: "Setup", state: "open", scrollback: "" }]);
  await sessions.adopt("lane", { id: "s2", title: "Setup" });
  let lane = sessions.lane("lane");
  assert.deepEqual(lane.tabs.map((tab) => [tab.id, tab.title]), [["x1", "Shell"], ["s2", "Setup"]]);
  assert.equal(lane.active, "s2");
  assert.equal(sessions.tab("s1"), undefined);
  // The window doesn't close it again: the core already did.
  assert.ok(!fake.calls.includes("close s1"));
  // Output of the closed tab goes nowhere.
  fake.emit("s1", "late");
  assert.equal(sessions.tab("s2")?.scrollback, "");
  // A split onto a tab the core closed ends, and a tab starting again under a new id is left alone.
  sessions.split("lane", "x1");
  fake.list([{ id: "s3", title: "Setup", state: "open", scrollback: "" }]);
  await sessions.adopt("lane", { id: "s3", title: "Setup" });
  lane = sessions.lane("lane");
  assert.deepEqual(lane.tabs.map((tab) => tab.id), ["s3"]);
  assert.deepEqual([lane.active, lane.split], ["s3", null]);
  // When the core's list can't be read, nothing is dropped.
  const failing = fakePort();
  const kept = createTerminalSessions({ ...failing.port, tabs: async () => { throw { reason: "internal" }; } });
  await kept.create("lane", 80, 24, { kind: "shell" });
  await kept.adopt("lane", { id: "s9", title: "Setup" });
  assert.deepEqual(kept.lane("lane").tabs.map((tab) => tab.id), ["x1", "s9"]);
});

test("a lane whose copy has gone says so, and one the core doesn't know yet is read again", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  fake.port.tabs = async () => { throw { reason: "laneNotFound", message: "x" }; };
  await sessions.load("lane");
  assert.deepEqual([sessions.lane("lane").loaded, sessions.lane("lane").message], [false, null]);
  fake.port.tabs = async () => { throw { reason: "copyUnavailable", message: "This lane's copy isn't available." }; };
  await sessions.load("lane");
  assert.equal(sessions.lane("lane").message, "This lane's copy isn't available.");
  fake.port.tabs = async () => [];
  await sessions.load("lane");
  assert.equal(sessions.lane("lane").loaded, true);
});

test("the restart line is the core's own", () => {
  const source = readFileSync(new URL("../../src-tauri/src/terminal.rs", import.meta.url), "utf8");
  const literal = /pub\(crate\) const RESTARTED: &str = "([^"]+)";/.exec(source)?.[1];
  assert.ok(literal, "terminal.rs's RESTARTED was read");
  const unescaped = literal!.replace(/\\r/g, "\r").replace(/\\n/g, "\n").replace(/\\x1b/g, "\x1b")
    .replace(/\\u\{([0-9a-f]+)\}/gi, (_, hex: string) => String.fromCodePoint(parseInt(hex, 16)));
  assert.equal(unescaped, RESTARTED);
});

test("scrollback is bounded and cut at a line break", () => {
  const long = "a".repeat(100) + "\nline\n" + "b".repeat(SCROLLBACK - 10);
  const trimmed = trimScrollback(long);
  assert.ok(trimmed.length <= SCROLLBACK);
  assert.ok(trimmed.startsWith("line\n"));
  assert.equal(trimScrollback("short"), "short");
});

test("the agents offered as tabs are the ones the core can start, and only those installed here", () => {
  const source = readFileSync(new URL("../../src-tauri/src/terminal_launch.rs", import.meta.url), "utf8");
  const table = source.slice(source.indexOf("pub(crate) const AGENT_PROGRAMS"), source.indexOf("];", source.indexOf("pub(crate) const AGENT_PROGRAMS")));
  const ids = [...table.matchAll(/\(\s*"([a-zA-Z0-9]+)",/g)].map((match) => match[1]);
  assert.deepEqual(ids, [...TERMINAL_AGENTS]);
  const agents = parseAgents({ agents: [
    { kind: "claudeCode", installed: true }, { kind: "codex", installed: false }, { kind: "gemini", installed: true },
    { kind: "cursor", name: "Cursor CLI", installed: true, status: "found" }, { kind: "exampleAgent", name: "Example", installed: true },
  ] });
  const presets = terminalPresets(agents);
  assert.deepEqual(presets.map((preset) => preset.label), ["Shell", "Claude Code", "Gemini CLI", "Cursor CLI"]);
  assert.deepEqual(presets[1]!.launch, { kind: "agent", agent: "claudeCode" });
  assert.deepEqual(terminalPresets(null).map((preset) => preset.id), ["shell"], "nothing is offered before the engine says what's here");
});

test("a custom command is split into words; nothing is expanded, and pipes are refused with a sentence", () => {
  assert.deepEqual(splitCommand("npm run dev"), { argv: ["npm", "run", "dev"] });
  assert.deepEqual(splitCommand(`  git log --format="%h %s"  -n 3 `), { argv: ["git", "log", "--format=%h %s", "-n", "3"] });
  assert.deepEqual(splitCommand(`echo '$HOME' "a \\"b\\"" c\\ d`), { argv: ["echo", "$HOME", 'a "b"', "c d"] });
  assert.deepEqual(splitCommand(`grep "|" file`), { argv: ["grep", "|", "file"], }, "a quoted pipe is a word");
  assert.deepEqual(splitCommand("npm run dev | tee log"), { error: "Pipes, redirects and lists run in a shell tab." });
  assert.deepEqual(splitCommand("make && make test"), { error: "Pipes, redirects and lists run in a shell tab." });
  assert.deepEqual(splitCommand("echo 'open"), { error: "A quote isn't closed." });
  assert.deepEqual(splitCommand("   "), { error: "Write the command to run." });
  assert.deepEqual(splitCommand("--version"), { error: "Start with the program to run." });
  assert.deepEqual(splitCommand("ls\nrm"), { error: "A command is one line of plain text." });
  assert.deepEqual(splitCommand(`echo ${"x".repeat(MAX_WORD + 1)}`), { error: "That command is too long." });
  assert.deepEqual(splitCommand(Array(MAX_WORDS + 1).fill("a").join(" ")), { error: "That command is too long." });
});

test("selected output is quoted into the composer, bounded, after what's written", () => {
  const output = quotedOutput("\x1b[32m✓\x1b[0m 14 tests   \r\n\r\n ✗ 1 failed\r\n\r\n");
  assert.deepEqual(output, { text: "✓ 14 tests\n\n ✗ 1 failed", cut: false });
  assert.equal(quotedOutput(" \r\n \r\n"), null);
  const quote = terminalQuote(output!, "Shell");
  assert.equal(quote, "Output from the terminal “Shell”:\n```text\n✓ 14 tests\n\n ✗ 1 failed\n```");
  // A fence inside the output can't close the quote.
  assert.ok(terminalQuote({ text: "```js\nx\n```", cut: false }, "Shell").includes("````text"));
  // Long output keeps its last lines and says so.
  const long = Array.from({ length: QUOTE_LINES + 20 }, (_, n) => `line ${n}`).join("\n");
  const kept = quotedOutput(long)!;
  assert.equal(kept.cut, true);
  assert.ok(kept.text.startsWith("line 20\n") && kept.text.endsWith(`line ${QUOTE_LINES + 19}`));
  assert.ok(quotedOutput("y".repeat(QUOTE_CHARS * 2))!.text.length <= QUOTE_CHARS);
  // Into the composer: after the person's words, within its limit, cut further when it must.
  const added = addQuote("Why does this fail?  ", "✗ 1 failed", "Shell", 4000);
  assert.deepEqual(added, { text: "Why does this fail?\n\nOutput from the terminal “Shell”:\n```text\n✗ 1 failed\n```\n" });
  const tight = addQuote("w".repeat(3000), long.repeat(5), "Shell", 4000);
  assert.ok("text" in tight && tight.text.length <= 4000 && tight.text.includes("(its last lines)"));
  assert.deepEqual(addQuote("w".repeat(3990), "x", "Shell", 4000), { error: "The message is too long to add more. Send it or make it shorter first." });
  assert.deepEqual(addQuote("", "   ", "Shell", 4000), { error: "Select some output first." });
});

test("big terminal fills the work area on the lane's terminal and opens it; again leaves", () => {
  laneView.reset();
  let asked = 0;
  const stop = laneView.onAsk(() => asked++);
  laneView.toggleBig("a");
  assert.equal(laneView.bigLane(), "a");
  assert.equal(laneView.tab("a", "Diff"), "Terminal");
  assert.equal(laneView.consumeWheel("a"), true, "it opens the terminal as Terminal does");
  assert.equal(asked, 1, "the right panel is asked to show");
  laneView.toggleBig("b");
  assert.equal(laneView.bigLane(), "b", "another agent takes it");
  laneView.toggleBig("b");
  assert.equal(laneView.bigLane(), null);
  laneView.toggleBig("a");
  laneView.leaveBig();
  assert.equal(laneView.bigLane(), null);
  stop();
  assert.equal(SHORTCUTS.bigTerminal.keys.join(""), "⇧⌘↩");
  assert.equal(shortcutFor({ key: "Enter", metaKey: true, shiftKey: true }, ["bigTerminal", "rawView"], true), "bigTerminal",
    "it works while the terminal has the keys");
});

function ports(): Ports {
  let id = 0;
  return {
    accountState: async () => ({ signedIn: true, userId: "u1", email: "ada@example.test" }),
    signOut: async () => undefined,
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [{ id: "p1", name: "acme", root: "/work/acme" }],
    workList: async () => ({ work: [] }),
    planRequest: async () => ({ interactionId: "i", model: null, promptVersion: null, redactedSecrets: 0, proposal: null }),
    start: async () => ({}),
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async () => ({}),
    stop: async () => ({}),
    newID: () => `t${++id}`,
    now: () => 1000,
  };
}

test("Raw view and Big terminal act on the followed lane; Terminal is the lane's with one in front, else the project's", async () => {
  laneView.reset();
  const opened: unknown[] = [];
  const terminals: unknown[] = [];
  const web = { id: "p1", name: "acme", root: "/work/acme" };
  const store = createStore({ ...ports(), listProjects: async () => [web], openCopy: async (...args) => { opened.push(args); return null; } });
  await store.load();
  const context = (): CommandContext => ({
    state: store.get(), store, sidebarHidden: false,
    ui: {
      toggleSidebar: () => undefined, openPalette: () => undefined, pressApprove: () => false,
      terminals: {
        toggleLane: (thread) => { terminals.push(["lane", thread]); },
        open: (project) => { terminals.push(["project", project]); },
        close: (page) => { terminals.push(["close", page]); },
      },
    },
  });
  assert.equal(commandSpecs(context())["raw-view"].disabled, "Open a request first");
  assert.equal(commandSpecs(context())["big-terminal"].disabled, "Open a request first");
  // No lane in front: the project's own folder.
  assert.deepEqual([commandSpecs(context()).terminal.disabled, commandSpecs(context()).terminal.detail], [undefined, "acme"]);
  assert.equal(runCommand("terminal", context()), true);
  const thread = await store.startThread(web, "Fix the dialog", "auto");
  assert.equal(commandSpecs(context())["big-terminal"].disabled, "The agent's copy isn't ready");
  assert.equal(commandSpecs(context())["open-editor"].disabled, "The agent's copy isn't ready");
  assert.equal(commandSpecs(context()).terminal.detail, "acme", "a lane without its copy yet has no terminal of its own");
  store.notification("thread.task", { thread, status: "applying" });
  for (const action of ["open-editor", "open-terminal", "reveal-copy"] as const) {
    assert.equal(runCommand(action, context()), true);
  }
  assert.deepEqual(opened, [[thread, "editor"], [thread, "terminal"], [thread, "finder"]]);
  const specs = commandSpecs(context());
  assert.equal(specs["raw-view"].disabled, undefined);
  assert.match(specs.terminal.detail!, /’s copy$/, "which folder is said before it opens");
  assert.match(specs.terminal.keywords!, /take the wheel/, "its old name still finds it");
  assert.ok(menuState({ state: store.get(), sidebarHidden: false }).enabled.includes("terminal"));
  assert.equal(runCommand("raw-view", context()), true);
  assert.equal(laneView.tab(thread, "Diff"), "Raw");
  assert.equal(runCommand("raw-view", context()), true);
  assert.equal(laneView.tab(thread, "Diff"), "Diff");
  assert.equal(runCommand("terminal", context()), true);
  // New terminal is the project's folder even with a lane in front.
  assert.equal(runCommand("new-terminal", context()), true);
  assert.deepEqual(terminals, [["project", "p1"], ["lane", thread], ["project", "p1"]]);
  // Big terminal: the same lane, the same rule; the palette and ⇧⌘↩ run it, again to leave.
  assert.equal(specs["big-terminal"].disabled, undefined);
  assert.equal(specs["big-terminal"].shortcut, "bigTerminal");
  assert.equal(runCommand("big-terminal", context()), true);
  assert.equal(laneView.bigLane(), thread);
  assert.equal(runCommand("big-terminal", context()), true);
  assert.equal(laneView.bigLane(), null);
});

test("a terminal tab: the same keys as any tab, back to the page beside it, and closing goes to the next", async () => {
  const web = { id: "p1", name: "acme", root: "/work/acme" };
  const store = createStore({ ...ports(), listProjects: async () => [web] });
  await store.load();
  const asked: unknown[] = [];
  const run = (id: Parameters<typeof runCommand>[0]) => runCommand(id, {
    state: store.get(), store, sidebarHidden: false,
    ui: {
      toggleSidebar: () => undefined, openPalette: () => undefined, pressApprove: () => false,
      terminals: { toggleLane: () => undefined, open: (project) => { asked.push(project); }, close: (page) => { asked.push(`close ${page}`); } },
    },
  });
  const pages = [{ id: "t1", project: "p1", title: "acme" }, { id: "t2", project: "p1", title: "acme 2" }];
  assert.equal(run("next-tab"), false, "one tab: the key is left alone");
  assert.equal(run("close-terminal"), false, "⌘W is the window's anywhere else");
  store.setTerminalPages(pages);
  assert.equal(run("next-tab"), true);
  assert.deepEqual(store.get().view, { kind: "terminal", id: "t1" });
  run("next-tab");
  assert.deepEqual(store.get().view, { kind: "terminal", id: "t2" });
  // Terminal again goes back to the page; from there it comes back to the terminal used last.
  run("terminal");
  assert.deepEqual(store.get().view, { kind: "new" });
  run("terminal");
  assert.deepEqual(store.get().view, { kind: "terminal", id: "t2" });
  assert.deepEqual(asked, [], "none is opened while one is there");
  run("close-terminal");
  assert.deepEqual(asked, ["close t2"]);
  store.setTerminalPages(pages.slice(0, 1));
  assert.deepEqual(store.get().view, { kind: "terminal", id: "t1" });
  store.setTerminalPages([]);
  assert.deepEqual(store.get().view, { kind: "new" });
  // Back never reaches a closed one.
  assert.equal(store.canGoBack(), false);
  assert.equal(store.canGoForward(), false);
});

test("Terminal shows a lane's terminal and goes back to what was there: the tab, an agent's conversation, a closed panel", () => {
  laneView.reset();
  laneView.setTab("a", "Activity");
  laneView.takeTheWheel("a", { fallback: "Diff", hidden: false });
  assert.equal(laneView.tab("a", "Diff"), "Terminal");
  assert.equal(laneView.leaveTerminal("a", "Diff"), false);
  assert.equal(laneView.tab("a", "Diff"), "Activity");
  // The panel was away: it goes away again.
  laneView.takeTheWheel("a", { fallback: "Diff", hidden: true });
  assert.equal(laneView.leaveTerminal("a", "Diff"), true);
  // The panel showed the agent's conversation: that comes back.
  laneView.takeTheWheel("b", { fallback: "Diff", hidden: false });
  assert.equal(laneView.talking("b"), false);
  laneView.leaveTerminal("b", "Diff");
  assert.deepEqual([laneView.tab("b", "Diff"), laneView.talking("b")], ["Diff", true]);
  // Shown some other way (its tab, Big terminal): away to the lane's first view.
  laneView.toggleBig("c");
  assert.equal(laneView.leaveTerminal("c", "Diff"), false);
  assert.deepEqual([laneView.bigLane(), laneView.tab("c", "Diff")], [null, "Diff"]);
});

test("output from the person's own folder says so in the message", () => {
  const added = addQuote("Look at this", "npm ERR!", "acme-web", 4000, "in my project folder");
  assert.ok("text" in added);
  assert.match(added.text, /Output from the terminal “acme-web” in my project folder:/);
});

test("the terminal's size leaves out the padding and the scrollbar, as xterm's fit addon does", () => {
  const cell = { width: 7.2, height: 20 };
  // 800 px wide: 800 - 24 padding - 14 scrollbar = 762 px, 105 whole cells; 400 px high: 396 px, 19 rows.
  assert.deepEqual(fitGeometry({ width: 800, height: 400 }, cell), { cols: 105, rows: 19 });
  assert.equal(TERMINAL_PADDING.left + SCROLLBAR_WIDTH, 38);
  // The last column never reaches under the scrollbar.
  const { cols } = fitGeometry({ width: 1037.5, height: 400 }, cell)!;
  assert.ok(TERMINAL_PADDING.left + cols * cell.width <= 1037 - SCROLLBAR_WIDTH);
  // A cell xterm hasn't measured yet gives no size, rather than a guess the shell would be told.
  assert.equal(fitGeometry({ width: 800, height: 400 }, { width: 0, height: 20 }), null);
  // Tiny and huge boxes stay within what xterm and the core accept.
  assert.deepEqual(fitGeometry({ width: 10, height: 2 }, cell), { cols: 2, rows: 1 });
  assert.deepEqual(fitGeometry({ width: 100000, height: 100000 }, cell), { cols: 500, rows: 300 });
});

test("the terminal measures its letters without the window's own letter spacing, and a row keeps its last letter whole", () => {
  // The window's text is set 0.1 px tighter (split.css). Inherited, xterm made every cell up for it and cut each row that
  // much short: the last letter or two were gone. scripts/check-terminal-fit-webkit.swift measures it in real WebKit.
  const css = readFileSync(new URL("../src/ui/terminal.css", import.meta.url), "utf8");
  const box = /\.vix-terminal \{([^}]*)\}/.exec(css)?.[1] ?? "";
  assert.match(box, /letter-spacing: normal;/);
  assert.match(box, /font-feature-settings: normal;/);
  assert.match(css, /\.vix-terminal \.xterm-rows > div \{[^}]*box-sizing: content-box;[^}]*padding-right: 4px;/);
});

test("the size the shell opens with is the box below the header, with Geist Mono's cells", () => {
  const cell = estimatedCell(12, 1.4);
  assert.ok(Math.abs(cell.width - 7.2) < 1e-9);
  assert.equal(cell.height, 20);
  const pane = { width: 800, height: 400 + TERMINAL_CHROME_HEIGHT };
  assert.deepEqual(openingGeometry(pane, 12, 1.4), fitGeometry({ width: 800, height: 400 }, estimatedCell(12, 1.4)));
  // Before the pane is laid out the shell still gets a sane size.
  assert.deepEqual(openingGeometry({ width: 0, height: 0 }, 12, 1.4), { cols: 2, rows: 1 });
});

test("a sign-in not signed in yet is a new tab for an installed agent, made by the core from its id", async () => {
  const { signInPresets, SIGN_IN_AGENTS } = await import("../src/terminal/presets.ts");
  const { parseAgents } = await import("../src/model/agents.ts");
  const agents = parseAgents({ agents: [
    { kind: "codex", installed: true, supported: true }, { kind: "gemini", installed: false, supported: false }, { kind: "claudeCode", installed: true, supported: true },
  ] });
  const work = "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f", home = "1b2c3d4e-5f60-4a1b-9c2d-3e4f5a6b7c8d";
  const presets = signInPresets([
    { agent: "codex", profiles: [{ id: "default", name: null, signedIn: false }, { id: work, name: "Work", signedIn: false }, { id: home, name: "Home", signedIn: true }] },
    { agent: "gemini", profiles: [{ id: work, name: "Work", signedIn: false }] },
  ], agents);
  // Only the unsigned one the person added, of an installed agent: never "default", never one already signed in.
  assert.deepEqual(presets.map((preset) => [preset.label, preset.launch]), [["Sign in to Codex · Work", { kind: "signIn", agent: "codex", profile: work }]]);
  assert.deepEqual(signInPresets(null, agents), []);
  // OpenCode's holds a sign-in per provider, so another can be added to it.
  const openCode = parseAgents({ agents: [{ kind: "opencode", installed: true, supported: true }] });
  assert.deepEqual(signInPresets([{ agent: "opencode", profiles: [{ id: "default", name: null, signedIn: true }, { id: home, name: "Home", signedIn: true }] }], openCode).map((preset) => preset.label),
    ["Sign in to OpenCode · Home"]);
  // The two lists match, and an agent the person added signs in too (the core reads its program from the engine's file).
  const source = readFileSync(new URL("../../src-tauri/src/terminal_launch.rs", import.meta.url), "utf8");
  const from = source.indexOf("pub(crate) const SIGN_INS");
  assert.deepEqual([...source.slice(from, source.indexOf("];", from)).matchAll(/\(\s*"([a-zA-Z0-9]+)",/g)].map((match) => match[1]), [...SIGN_IN_AGENTS]);
  const own = parseAgents({ agents: [{ kind: "custom0123456789ab", name: "Mine", installed: true, supported: true, status: "runs", command: "my-agent acp" }] });
  assert.equal(signInPresets([{ agent: "custom0123456789ab", profiles: [{ id: work, name: "Work", signedIn: false }] }], own)[0]?.label, "Sign in to Mine · Work");
});

test("a Claude Code sign-in the person added is signed out by its own command, never their usual one", async () => {
  const { signInPresets, signOutPresets, SIGN_OUT_AGENTS } = await import("../src/terminal/presets.ts");
  const agents = parseAgents({ agents: [{ kind: "claudeCode", installed: true, supported: true }, { kind: "codex", installed: true, supported: true }] });
  const work = "8a4f7e2c-1d3b-4c5a-9e8f-0a1b2c3d4e5f", home = "1b2c3d4e-5f60-4a1b-9c2d-3e4f5a6b7c8d";
  const lists = [
    { agent: "claudeCode", profiles: [{ id: "default", name: null, signedIn: true }, { id: work, name: "Work", signedIn: true }, { id: home, name: "Home", signedIn: false }] },
    { agent: "codex", profiles: [{ id: work, name: "Work", signedIn: true }] },
  ];
  assert.deepEqual(signOutPresets(lists, agents).map((preset) => [preset.label, preset.launch]),
    [["Sign out of Claude Code · Work", { kind: "signOut", agent: "claudeCode", profile: work }]]);
  assert.deepEqual(signInPresets(lists, agents).map((preset) => preset.label), ["Sign in to Claude Code · Home"]);
  // The core has the same one in its own table.
  const source = readFileSync(new URL("../../src-tauri/src/terminal_launch.rs", import.meta.url), "utf8");
  const from = source.indexOf("pub(crate) const SIGN_OUTS");
  assert.deepEqual([...source.slice(from, source.indexOf("];", from)).matchAll(/\(\s*"([a-zA-Z0-9]+)",/g)].map((match) => match[1]), [...SIGN_OUT_AGENTS]);
  // A company's cloud is signed in with the person's own aws or gcloud, so the terminal offers neither for it.
  const provider = { kind: "bedrock" as const, region: "us-east-1", name: "acme", signIn: "aws sso login --profile acme" };
  const cloud = (signedIn: boolean) => [{ agent: "claudeCode", profiles: [{ id: work, name: "Acme", signedIn, provider }] }];
  assert.deepEqual([...signInPresets(cloud(false), agents), ...signOutPresets(cloud(true), agents)], []);
});

test("Run types a message's command into the lane's own terminal, and goes on in the same tab while nothing runs there", async () => {
  const fake = fakePort();
  const sessions = createTerminalSessions(fake.port);
  const runs = () => fake.calls.filter((call) => /^(create|write)/.test(call));
  fake.answerWith(async () => { const id = `r${runs().length}`; fake.emit(id, "prompt$ "); return { id, title: "Shell" }; });
  await sessions.runCommand("lane", 80, 24, "npm install\nnpm run dev");
  await settle();
  assert.deepEqual(runs(), ['create lane 80x24 {"kind":"shell"}', 'write r1 "npm install\\rnpm run dev\\r"']);
  await sessions.runCommand("lane", 80, 24, "ls");
  await settle();
  assert.equal(runs().at(-1), 'write r1 "ls\\r"', "the same shell, so a cd still counts");
  fake.busy.set("r1", "node");
  await sessions.runCommand("lane", 80, 24, "npm test");
  await settle();
  assert.deepEqual(runs().slice(-2), ['create lane 80x24 {"kind":"shell"}', 'write r4 "npm test\\r"'], "never typed into a running program");
  assert.equal(sessions.lane("lane").active, "r4");
});
