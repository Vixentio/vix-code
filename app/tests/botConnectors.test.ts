import assert from "node:assert/strict";
import { test } from "node:test";

import { createLocalBots, emptyLocalBots, type BotsPort, type LocalBots } from "../src/localBotStore.ts";
import {
  formOf, CONNECTOR_NOT_CONNECTED, CONNECTOR_WORDS, connectorDetail, connectorRows, connectorsEmptyLine, connectorsPhase, connectorWord, emptyConnectors, LIMITS,
  MOST_CONNECTORS, parseConnectors, readsNothing, readWords, sourceAdvice, toggleConnector, TOOL_SOURCES, toolWord, type BotSource,
} from "../src/model/localBots.ts";

const BOT = "6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7f";
const entry = (sources: unknown[]) => ({
  id: BOT, name: "Morning brief", sources, schedule: { cadence: "manual" }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true,
  face: { seed: BOT }, state: "idle", unread: 0, runsToday: 0,
});

test("the answer is bounded again: names only, one line, distinct, at most fifty", () => {
  const list = parseConnectors({
    state: "listed", listedAt: 1700, detail: "ignored when listed",
    connectors: [
      { name: "slack", agent: "claudeCode", kind: "slack", command: "npx --token xoxb-1" },
      { name: "claude.ai Gmail", agent: "claudeCode", kind: "mail" },
      { name: "odd", agent: "claudeCode", kind: "<b>" },
      { name: "slack", agent: "claudeCode", kind: "slack" },
      { name: "two\nlines", agent: "claudeCode" },
      { name: " padded", agent: "claudeCode" },
      { name: "x".repeat(LIMITS.name + 1), agent: "claudeCode" },
      { name: "codex one", agent: "codex" },
      "slack: npx --token xoxb-1",
    ],
  });
  assert.deepEqual(list, {
    state: "listed", listedAt: 1700, detail: null,
    connectors: [
      { name: "slack", agent: "claudeCode", kind: "slack" },
      { name: "claude.ai Gmail", agent: "claudeCode", kind: "mail" },
      { name: "odd", agent: "claudeCode", kind: "other" },
    ],
  });
  assert.ok(!JSON.stringify(list).includes("xoxb"));
  const many = Array.from({ length: 70 }, (_, i) => ({ name: `server-${i}`, agent: "claudeCode" }));
  assert.equal(parseConnectors({ state: "listed", listedAt: 1, connectors: many })!.connectors.length, MOST_CONNECTORS);
  assert.equal(parseConnectors({ state: "connected", listedAt: 1, connectors: [] }), null);
  assert.equal(parseConnectors({ state: "listed", connectors: [] }), null);
  const missing = parseConnectors({ state: "agentNotInstalled", listedAt: 1, detail: "Claude Code isn't installed.", connectors: [{ name: "x", agent: "claudeCode" }] });
  assert.deepEqual(missing, { state: "agentNotInstalled", listedAt: 1, detail: "Claude Code isn't installed.", connectors: [] });
});

test("the switch names a connector on the bot, up to the eight-source limit", () => {
  const git: BotSource = { kind: "git" };
  assert.deepEqual(toggleConnector([git], "slack", true), [git, { kind: "connector", name: "slack" }]);
  assert.deepEqual(toggleConnector([git, { kind: "connector", name: "slack" }], "slack", false), [git]);
  // Naming it twice keeps one.
  assert.deepEqual(toggleConnector([{ kind: "connector", name: "slack" }], "slack", true), [{ kind: "connector", name: "slack" }]);
  const eight: BotSource[] = Array.from({ length: 8 }, (_, i) => ({ kind: "connector", name: `c${i}` }));
  assert.deepEqual(toggleConnector(eight, "slack", true), eight);
  // Rows: the listed ones, then any the bot names that the list doesn't have.
  const list = parseConnectors({ state: "listed", listedAt: 1, connectors: [{ name: "slack", agent: "claudeCode", kind: "slack" }] });
  assert.deepEqual(connectorRows(list, [git, { kind: "connector", name: "Old" }]), [
    { name: "slack", kind: "slack", listed: true }, { name: "Old", kind: "other", listed: false },
  ]);
});

test("each phase has its own words, and nothing is listed until asked", () => {
  assert.equal(connectorsPhase(emptyConnectors), "unlisted");
  assert.equal(connectorsPhase({ loading: true, list: null, error: null }), "listing");
  const listed = (connectors: unknown[], state = "listed") => ({ loading: false, list: parseConnectors({ state, listedAt: 1, connectors }), error: null });
  assert.equal(connectorsPhase(listed([{ name: "slack", agent: "claudeCode" }])), "listed");
  assert.equal(connectorsPhase(listed([])), "none");
  assert.equal(connectorsPhase(listed([], "agentNotInstalled")), "missing");
  assert.equal(connectorsPhase(listed([], "unavailable")), "unavailable");
  assert.equal(connectorsPhase({ loading: false, list: null, error: { reason: "protocolMismatch", words: "x" } }), "olderEngine");
  assert.equal(connectorsPhase({ loading: false, list: null, error: { reason: "timeout", words: "x" } }), "failed");
  // No sign-in, token or address is ever asked for.
  for (const words of Object.values(CONNECTOR_WORDS)) assert.doesNotMatch(words, /sign in to (?!nothing)|token:|address|password|—|!/i);
});

test("a message's footer names one connector and counts several", () => {
  const notConnected = (name: string) => ({ kind: "connector" as const, name, state: "notConnected" as const });
  assert.deepEqual(readWords([{ kind: "git", state: "ready" }, notConnected("Slack")]), { read: "Read: git", missed: ["Slack: not connected yet"] });
  assert.deepEqual(readWords([{ kind: "git", state: "ready" }, { kind: "github", state: "notInstalled" }, notConnected("Slack"), notConnected("Gmail"), notConnected("Notion")]),
    { read: "Read: git", missed: ["GitHub: not installed", "3 connectors not connected yet"] });
  assert.match(sourceAdvice({ kind: "connector", name: "Slack", state: "notConnected" })!, /read-only/);
});

function setup(answers: Partial<Record<keyof BotsPort, (...args: unknown[]) => unknown>>) {
  let state: LocalBots = emptyLocalBots;
  const calls: [string, unknown[]][] = [];
  const port = new Proxy({} as BotsPort, {
    get: (_, name: string) => async (...args: unknown[]) => {
      calls.push([name, args]);
      const answer = answers[name as keyof BotsPort];
      if (!answer) throw { reason: "botNotFound" };
      return answer(...args);
    },
  });
  const controls = createLocalBots(
    { bots: port, newID: () => "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", now: () => 1000 },
    () => ({ localBots: state, available: true, viewing: null, projects: [] }),
    (change) => { state = { ...state, ...change }; },
  );
  return { controls, calls, get: () => state };
}

test("listing happens only when asked; Check again refreshes; the switch saves the bot's sources", async () => {
  let saved: Record<string, unknown> | null = null;
  const { controls, calls, get } = setup({
    list: () => ({ bots: [entry([{ kind: "git" }])] }),
    messages: () => ({ messages: [], more: false }),
    sources: () => ({ sources: [] }),
    connectors: () => ({ state: "listed", listedAt: 5, connectors: [{ name: "slack", agent: "claudeCode", kind: "slack" }] }),
    save: (bot) => { saved = bot as Record<string, unknown>; return { bot }; },
  });
  await controls.load();
  await controls.open(BOT);
  assert.ok(!calls.some(([name]) => name === "connectors"));
  await controls.connectors();
  await controls.connectors(true);
  assert.deepEqual(calls.filter(([name]) => name === "connectors").map(([, args]) => args), [[false], [true]]);
  assert.equal(get().connectors.list!.connectors[0]!.name, "slack");
  assert.equal(await controls.setConnector(BOT, "slack", true), true);
  assert.deepEqual(saved!.sources, [{ kind: "git" }, { kind: "connector", name: "slack" }]);
});

test("an older engine and a failure are told apart", async () => {
  const older = setup({ connectors: () => { throw { reason: "protocolMismatch", message: "Update the engine to list your connectors." }; } });
  await older.controls.connectors();
  assert.equal(connectorsPhase(older.get().connectors), "olderEngine");
  const broken = setup({ connectors: () => ({ state: "listed" }) });
  await broken.controls.connectors();
  assert.equal(connectorsPhase(broken.get().connectors), "failed");
});

test("the Connectors tab opens empty only for a bot that reads nothing and names no connector", () => {
  assert.equal(readsNothing({ sources: [] }), true);
  assert.equal(readsNothing({ sources: [{ kind: "git" }] }), false);
  // A named connector reads nothing yet, but the person chose it: the list shows, so it can be switched off.
  assert.equal(readsNothing({ sources: [{ kind: "connector", name: "Slack" }] }), false);
  assert.deepEqual(TOOL_SOURCES, ["git", "github", "vercel", "vixentio"]);
  const line = connectorsEmptyLine("Morning brief");
  assert.equal(line, "Morning brief reads nothing yet. Let it read git, GitHub, Vercel and your requests here, with your own tools.");
  assert.doesNotMatch(line + CONNECTOR_WORDS.choose, /—|!|Slack|Gmail|Linear/);
});

test("a tool's word: Off until the bot reads it, then Connected or the engine's own state", () => {
  const ready = { kind: "git" as const, state: "ready" as const };
  // Off whatever the engine found: the switch beside it says the rest, and a problem is told once it's on.
  assert.deepEqual(toolWord(false, ready, false), { word: "Off", tone: null });
  assert.deepEqual(toolWord(false, { kind: "github", state: "notSignedIn" }, false), { word: "Off", tone: null });
  assert.deepEqual(toolWord(true, ready, false), { word: "Connected", tone: "review" });
  assert.deepEqual(toolWord(true, { kind: "github", state: "notSignedIn" }, false), { word: "Not signed in", tone: "waiting" });
  assert.deepEqual(toolWord(true, { kind: "git", state: "noProject" }, false), { word: "Needs a project", tone: "waiting" });
  // Vercel's sign-in is never asked, so it reads as unknown, not as a fault.
  assert.deepEqual(toolWord(true, { kind: "vercel", state: "notSignedIn" }, false), { word: "Can’t tell if it’s signed in", tone: "draft" });
  // Before the engine's first answer: checking, never a guess; no answer at all: nothing.
  assert.deepEqual(toolWord(true, undefined, true), { word: "Checking…", tone: null });
  assert.equal(toolWord(true, undefined, false), null);
});

test("a connector is never Connected: named it is Not connected yet, otherwise Off", () => {
  assert.deepEqual(connectorWord(true), { word: "Not connected yet", tone: "draft" });
  assert.deepEqual(connectorWord(false), { word: "Off", tone: null });
  for (const named of [true, false]) assert.notEqual(connectorWord(named).word, "Connected");
  // The engine's usual sentence is said once under the list, not on every row; anything else it says shows on its row.
  assert.equal(connectorDetail(CONNECTOR_NOT_CONNECTED), null);
  assert.equal(connectorDetail(CONNECTOR_NOT_CONNECTED.replaceAll("’", "'")), null);
  assert.equal(connectorDetail(undefined), null);
  assert.equal(connectorDetail("Claude Code no longer lists it."), "Claude Code no longer lists it.");
});

test("words typed in a bot's Settings outlive a choice saved meanwhile, and go once they are saved", async () => {
  let stored: Record<string, unknown> = entry([]);
  const { controls, get } = setup({
    list: () => ({ bots: [stored] }),
    save: (bot) => { stored = { ...stored, ...(bot as Record<string, unknown>) }; return { bot }; },
  });
  await controls.load();
  const form = () => formOf(get().list[0]!);
  const typed = { name: "Evening brief", purpose: "", instructions: "Two lines." };
  controls.draft(BOT, typed);
  assert.equal(await controls.save({ ...form(), enabled: false }), true);
  assert.equal(get().list[0]!.enabled, false);
  assert.equal(get().list[0]!.name, "Morning brief", "a choice saves itself, not the words beside it");
  assert.deepEqual(get().drafts[BOT], typed);
  assert.equal(await controls.save({ ...form(), ...typed }), true);
  assert.equal(get().list[0]!.name, "Evening brief");
  assert.equal(get().drafts[BOT], undefined);
});
