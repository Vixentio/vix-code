import assert from "node:assert/strict";
import { test } from "node:test";

import { closedWords, createCloudTerminals, keyboardWords, type CloudTerminalPort } from "../src/model/cloudTerminal.ts";

const RUN = "70000000-0000-4000-a000-00000000000a";
const ID = "70000000-0000-4000-a000-0000000000bb";

function stand(change: Partial<CloudTerminalPort> = {}) {
  const said: string[] = [];
  let tell: (event: unknown) => void = () => undefined;
  const terminals = createCloudTerminals({
    read: async () => ({ offered: true, state: "awake" }),
    open: async (_run, cols, rows) => { said.push(`open ${cols}x${rows}`); return { state: "open", id: ID }; },
    write: async (_id, data) => { said.push(`write ${data.length > 20 ? data.length : data}`); },
    resize: async (_id, cols, rows) => { said.push(`resize ${cols}x${rows}`); },
    ack: async (_id, count) => { said.push(`ack ${count}`); },
    take: async () => { said.push("take"); },
    close: async () => { said.push("close"); },
    onEvent: async (handler) => { tell = handler; },
    ...change,
  });
  return { terminals, said, tell: (event: object) => tell({ id: ID, ...event }) };
}
const state = (yours: boolean, keyboard: string | null, people: { name: string; you: boolean }[] = [{ name: "Ada", you: true }]) =>
  ({ kind: "state", yours, keyboard, people, cols: 100, rows: 30 });
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));

test("it's offered only when the server says so; an older core or server shows nothing", async () => {
  const { terminals } = stand();
  assert.equal(terminals.get(RUN).offered, false);
  await terminals.read(RUN);
  assert.deepEqual([terminals.get(RUN).offered, terminals.get(RUN).state], [true, null]);
  const publishing = stand({ read: async () => ({ offered: true, state: "publishing" }) }).terminals;
  await publishing.read(RUN);
  assert.equal(closedWords(publishing.get(RUN)), "This run is being published, so its terminal is closed for good.");
  const older = stand({ read: async () => { throw new Error("unknown command"); } }).terminals;
  await older.read(RUN);
  assert.equal(older.get(RUN).offered, false);
});

test("output is kept, drawn and acknowledged, what came before the answer included", async () => {
  let answer: (value: unknown) => void = () => undefined;
  const { terminals, said, tell } = stand({ open: () => new Promise((resolve) => { answer = resolve; }) });
  const drawn: string[] = [];
  terminals.onOutput(RUN, (data) => drawn.push(data));
  const opening = terminals.open(RUN, 80, 24);
  await settled();
  tell(state(true, "Ada"));
  tell({ kind: "output", data: "first " });
  answer({ state: "open", id: ID, origin: "https://machine.example", ticket: "vxt1.x" });
  await opening;
  tell({ kind: "output", data: "second" });
  assert.equal(terminals.printed(RUN), "first second");
  assert.deepEqual(drawn, ["first ", "second"]);
  assert.deepEqual(said, ["ack 1", "ack 1"]);
  assert.equal(terminals.get(RUN).yours, true);
  assert.doesNotMatch(JSON.stringify(terminals.get(RUN)), /machine\.example|vxt1/, "no address or ticket is kept");
  tell({ kind: "output", data: "x".repeat(400_000) });
  assert.ok(terminals.printed(RUN).length <= 256 * 1024);
});

test("only the keyboard's holder types and sizes it; taking it over is asked for", async () => {
  const { terminals, said, tell } = stand();
  await terminals.open(RUN, 80, 24);
  const two = [{ name: "Jun", you: false }, { name: "Ada", you: true }];
  tell(state(false, "Jun", two));
  terminals.write(RUN, "rm\r");
  terminals.resize(RUN, 50, 20);
  await settled();
  assert.deepEqual(said, ["open 80x24"], "a watcher's keys go nowhere");
  assert.equal(keyboardWords(terminals.get(RUN)), "Jun has the keyboard. You’re watching.");
  await Promise.all([terminals.take(RUN), terminals.take(RUN)]);
  tell(state(true, "Ada", two));
  assert.equal(keyboardWords(terminals.get(RUN)), "You have the keyboard. Jun is watching.");
  terminals.write(RUN, "ls\r");
  terminals.write(RUN, "y".repeat(40_000));
  terminals.resize(RUN, 50, 20);
  await settled();
  assert.deepEqual(said, ["open 80x24", "take", "resize 50x20", "write ls\r", "write 16384", "write 16384", "write 7232"]);
  tell(state(false, null, two));
  assert.equal(keyboardWords(terminals.get(RUN)), "Nobody has the keyboard.");
});

test("it says why it didn't open and how it ended, in plain words", async () => {
  const answers: unknown[] = [{ state: "asleep" }, { state: "ended" }, { state: "constructor" }];
  const { terminals, tell } = stand({ open: async () => { const next = answers.shift(); if (next) return next; throw { reason: "team_role_not_allowed", message: "x" }; } });
  const words = async () => { await terminals.open(RUN, 80, 24); return terminals.get(RUN).words; };
  assert.equal(await words(), "The run is asleep. Its terminal can open once it’s awake.");
  assert.equal(await words(), "The run ended, so its terminal closed.");
  assert.equal(await words(), "This run’s machine has no terminal.");
  assert.equal(await words(), "You can’t steer this run any more.");
  assert.equal(terminals.get(RUN).phase, "closed");
  void tell;
  for (const [reason, code, expected] of [
    ["exit", 7, "The shell ended. It answered 7."], ["exit", 0, "The shell ended."],
    ["access", null, "You can’t steer this run any more, so its terminal closed."],
    ["publishing", null, "This run is being published, so its terminal is closed for good."],
    ["__proto__", null, "The terminal ended."],
  ] as const) {
    const one = stand();
    await one.terminals.open(RUN, 80, 24);
    one.tell({ kind: "ended", reason, code });
    assert.deepEqual([one.terminals.get(RUN).phase, one.terminals.get(RUN).words], ["ended", expected]);
    one.terminals.write(RUN, "x");
    await settled();
    assert.deepEqual(one.said, ["open 80x24"]);
  }
});

test("closing it or changing account keeps nothing it printed", async () => {
  const { terminals, said, tell } = stand();
  await terminals.read(RUN);
  await terminals.open(RUN, 80, 24);
  tell({ kind: "output", data: "private" });
  await terminals.close(RUN);
  assert.deepEqual([terminals.printed(RUN), terminals.get(RUN).phase, terminals.get(RUN).offered, said.at(-1)], ["", "closed", true, "close"]);
  tell({ kind: "output", data: "late" });
  assert.equal(terminals.printed(RUN), "");
  await terminals.open(RUN, 80, 24);
  tell({ kind: "output", data: "private" });
  terminals.reset();
  assert.deepEqual([terminals.printed(RUN), terminals.get(RUN).offered], ["", false]);
});
