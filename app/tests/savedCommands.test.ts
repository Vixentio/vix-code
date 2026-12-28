import assert from "node:assert/strict";
import { test } from "node:test";

import { commandProblem, commandsFor, COMMAND_LIMITS, createSavedCommands, parseCommands } from "../src/terminal/savedCommands.ts";

function storage() {
  const kept = new Map<string, string>();
  return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value) };
}

test("a saved command is one plain line, kept on this computer, changed and removed", () => {
  const disk = storage();
  let next = 0;
  const commands = createSavedCommands(disk, () => `c${++next}`);
  assert.equal(commands.save({ name: " Reset ", command: " npm run db:reset ", project: "web" }), true);
  assert.equal(commands.save({ name: "Logs", command: "tail -f 'çıktı.log' | grep \"$USER\"", project: null }), true);
  assert.deepEqual(createSavedCommands(disk).list().map((one) => [one.id, one.name, one.command, one.project]),
    [["c1", "Reset", "npm run db:reset", "web"], ["c2", "Logs", "tail -f 'çıktı.log' | grep \"$USER\"", null]]);
  assert.equal(commands.save({ id: "c1", name: "Reset", command: "npm run db:reset -- --yes", project: null }), true);
  assert.deepEqual(commands.list().map((one) => one.command.length), [25, 34]);
  commands.remove("c2");
  assert.equal(createSavedCommands(disk).list().length, 1);
});

test("a break or a character nobody sees is refused, typed or read from disk", () => {
  for (const [command, why] of [["", /Write/], ["ls\nrm x", /one line/], ["ls\u202e", /don’t show/], ["a\u0007", /don’t show/], ["x".repeat(COMMAND_LIMITS.command + 1), /too long/]] as const) {
    assert.match(commandProblem("A", command) ?? "", why, JSON.stringify(command));
  }
  assert.match(commandProblem(" ", "ls") ?? "", /name/);
  assert.equal(commandProblem("A", "ls -la"), null);
  const good = { id: "a", name: "A", command: "ls", project: null };
  assert.deepEqual(parseCommands(JSON.stringify([good, { ...good, name: "Twice" }, { ...good, id: "b", command: "ls\nrm" }, null, 3])), [good]);
  for (const bad of [null, "{", "{}", "3"]) assert.deepEqual(parseCommands(bad), []);
});

test("a project's own commands come first, and another project's aren't offered", () => {
  const one = (id: string, project: string | null) => ({ id, name: id, command: "ls", project });
  const list = [one("all", null), one("api", "api"), one("web", "web")];
  assert.deepEqual(commandsFor(list, "web").map((each) => each.id), ["web", "all"]);
  assert.deepEqual(commandsFor(list, null), []);
});

test("the commands of a project whose data was deleted go, and the others stay", () => {
  const storage = new Map<string, string>();
  const commands = createSavedCommands({ getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => void storage.set(key, value) });
  for (const project of ["web", "api", null]) commands.save({ name: "Test", command: "npm test", project });
  commands.forgetProject("web");
  assert.deepEqual(commands.list().map(({ project }) => project), ["api", null]);
  assert.ok(![...storage.values()].join().includes("web"));
});
