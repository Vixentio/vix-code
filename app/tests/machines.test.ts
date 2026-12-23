import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { addressOf, createMachines, formOf, machineAddress, movedWords, portOf, type Machine, type MachinePort } from "../src/terminal/machines.ts";
import { RECONNECTED } from "../src/terminal/sessions.ts";
import { terminalProject } from "../src/model/terminalTabs.ts";

const box: Machine = { id: "box", address: { host: "build-box", folder: "~/code" } };

function fakePort(change: Partial<MachinePort> = {}) {
  const calls: string[] = [];
  let open: number[] = [];
  const port: MachinePort = {
    list: async () => { calls.push("list"); return [box]; },
    add: async (address) => { calls.push(`add ${JSON.stringify(address)}`); return [box, { id: "new", address }]; },
    edit: async (id, address) => { calls.push(`edit ${id} ${JSON.stringify(address)}`); return [{ id, address }]; },
    remove: async (id) => { calls.push(`remove ${id}`); return []; },
    ports: async () => open.map((number) => ({ port: number })),
    openPort: async (page, number) => { calls.push(`open ${page} ${number}`); open = [...new Set([...open, number])]; return open.map((item) => ({ port: item })); },
    closePort: async (page, number) => { calls.push(`close ${page} ${number}`); open = open.filter((item) => item !== number); return open.map((item) => ({ port: item })); },
    ...change,
  };
  return { port, calls };
}

test("a machine's form asks the core for just what was typed, and leaves the rest to the person's ssh settings", async () => {
  const form = { host: " build-box ", user: "", port: "", folder: "" };
  assert.deepEqual(addressOf(form), { host: "build-box" });
  assert.deepEqual(addressOf({ host: "10.0.0.4", user: "sam", port: "2222", folder: "~/code/acme" }), { host: "10.0.0.4", user: "sam", port: 2222, folder: "~/code/acme" });
  assert.deepEqual(addressOf({ ...form, host: " " }), { error: "Enter the name you use after ssh." });
  for (const port of ["0", "65536", "22; ls", "-1", "2.5", "1e3"]) assert.ok("error" in addressOf({ ...form, port }), port);
  assert.deepEqual([portOf(" 5173 "), portOf("65535"), portOf("99999"), portOf("")], [5173, 65535, null, null]);
});

test("an address reads as people write it", () => {
  assert.equal(machineAddress({ host: "build-box" }), "build-box");
  assert.equal(machineAddress({ host: "studio.local", user: "sam", port: 2222 }), "sam@studio.local:2222");
  assert.equal(machineAddress({ host: "fe80::1", port: 22 }), "[fe80::1]:22");
});

test("the list is read once, and a refusal is the core's own sentence in the sheet", async () => {
  const fake = fakePort();
  const machines = createMachines(fake.port);
  await Promise.all([machines.load(), machines.load()]);
  assert.deepEqual([machines.list(), fake.calls], [[box], ["list"]]);
  machines.show(true);
  assert.equal(await machines.add({ host: "", user: "", port: "", folder: "" }), false);
  assert.deepEqual(machines.sheet(), { open: true, busy: false, error: "Enter the name you use after ssh." });
  fake.port.add = async () => { throw { reason: "invalid", message: "That machine is already in the list." }; };
  assert.equal(await machines.add({ host: "build-box", user: "", port: "", folder: "" }), false);
  assert.equal(machines.sheet().error, "That machine is already in the list.");
  // Raw text from anywhere else is never shown.
  fake.port.add = async () => { throw new Error("raw"); };
  await machines.add({ host: "build-box", user: "", port: "", folder: "" });
  assert.equal(machines.sheet().error, "That didn’t work. Try again.");
  assert.equal(await machines.remove("box"), true);
  assert.deepEqual([machines.list(), machines.sheet().error], [[], null]);
});

test("a saved machine opens in the form as it is, and is changed with the same checks as a new one", async () => {
  const full = { host: "studio.local", user: "sam", port: 2222, folder: "~/code" };
  assert.deepEqual(formOf(full), { host: "studio.local", user: "sam", port: "2222", folder: "~/code" });
  assert.deepEqual(addressOf(formOf(full)), full);
  assert.deepEqual(addressOf(formOf({ host: "build-box", user: null, port: null, folder: null })), { host: "build-box" }, "what was left out stays left out");

  const fake = fakePort();
  const machines = createMachines(fake.port);
  await machines.load();
  for (const wrong of [{ host: " " }, { port: "70000" }]) assert.equal(await machines.edit("box", { ...formOf(full), ...wrong }), false);
  assert.match(machines.sheet().error!, /number from 1 to 65535/);
  assert.deepEqual([machines.list(), fake.calls], [[box], ["list"]], "nothing was asked for");
  assert.equal(await machines.edit("box", { ...formOf(box.address), host: "studio.local", user: "sam" }), true);
  assert.equal(fake.calls.at(-1), 'edit box {"host":"studio.local","user":"sam","folder":"~/code"}');
  assert.deepEqual([machines.machine("box")?.address.host, machines.sheet().error], ["studio.local", null]);
  fake.port.edit = async () => { throw { reason: "invalidInput", message: "That machine is already in the list." }; };
  assert.equal(await machines.edit("box", formOf(full)), false);
  assert.deepEqual([machines.sheet().error, machines.machine("box")?.address.host], ["That machine is already in the list.", "studio.local"]);
});

test("a terminal says it is still on the address its machine had, until it reconnects", () => {
  const now = { host: "studio.local", user: "sam", port: 2222 };
  assert.equal(movedWords({ host: "build-box" }, now), "The machine is now sam@studio.local:2222. This terminal and its ports stay on build-box until Reconnect.");
  assert.equal(movedWords(undefined, now), null, "it's on the address the machine has");
  assert.equal(movedWords({ host: "build-box", folder: "~/a" }, { host: "build-box", folder: "~/b" }), null, "another folder is the same connection");
});

test("a port opens once at a time per terminal, and a refusal leaves the list as it was", async () => {
  const fake = fakePort();
  const machines = createMachines(fake.port);
  assert.match((await machines.openPort("page", "http"))!, /number from 1 to 65535/);
  assert.deepEqual(fake.calls, []);
  const first = machines.openPort("page", "5173");
  assert.equal(machines.opening("page"), 5173);
  assert.equal(await machines.openPort("page", "5174"), null);
  assert.equal(await first, null);
  assert.deepEqual([machines.ports("page"), machines.opening("page"), fake.calls], [[5173], null, ["open page 5173"]]);
  fake.port.openPort = async () => { throw { reason: "machineAway", message: "build-box didn’t answer." }; };
  assert.equal(await machines.openPort("page", "3000"), "build-box didn’t answer.");
  assert.deepEqual([machines.ports("page"), machines.ports("other")], [[5173], []]);
  assert.equal(await machines.closePort("page", 5173), null);
  assert.deepEqual(machines.ports("page"), []);
});

test("a machine's terminal has no project: a new terminal beside it opens in the last one used", () => {
  const page = { id: "t", machine: "box", title: "build-box" };
  const choice = { projects: [{ id: "web" }, { id: "api" }], requests: {}, terminalPages: [page], composing: "api" };
  assert.equal(terminalProject({ kind: "terminal", id: "t" }, { kind: "new" }, choice), "api");
});

test("the core draws the same line over a reconnected shell", () => {
  const source = readFileSync(new URL("../../src-tauri/src/terminal.rs", import.meta.url), "utf8");
  const line = /RECONNECTED: &str = "([^"]+)"/.exec(source)![1]!
    .replace(/\\u\{([0-9a-f]+)\}/g, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replaceAll("\\x1b", "\x1b").replaceAll("\\r", "\r").replaceAll("\\n", "\n");
  assert.equal(line, RECONNECTED);
});
