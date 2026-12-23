import assert from "node:assert/strict";
import { test } from "node:test";

import { createLocalBots, emptyLocalBots, type BotsPort, type ConnectedAccountsPort, type LocalBots } from "../src/localBotStore.ts";
import { accountProblem, accountsPhase, appCards, appsFull, emptyAccounts, withApp, type ConnectedAccount } from "../src/model/connectedAccounts.ts";
import { figmaFile, FILE_WORDS, parseFiles, withFile, type BotFile } from "../src/model/figmaFiles.ts";
import { draftOf, formFromTemplate, formOf, LIMITS, parseLocalBot, templateOf, type BotForm, type BotSource } from "../src/model/localBots.ts";
import { FREE_LIMITS, fullLine, LIMITS_KEY, parseLimits, readLimits, storedLimits, type PlanLimits } from "../src/model/planLimits.ts";

const KEY = "AbCdEf0123456789XyZw";
const BRANCH = "ZyXwVu9876543210AbCd";
const id = (n: number) => `6f1c2e9a-2b47-4c8e-9c1d-0a3b4c5d6e7${n}`;

test("a pasted Figma link keeps the file's key and a short name; anything else is refused", () => {
  assert.deepEqual(figmaFile(`https://www.figma.com/design/${KEY}/Checkout-v3?node-id=1-2&t=abc`), { key: KEY, name: "Checkout v3" });
  assert.deepEqual(figmaFile(` figma.com/file/${KEY} `), { key: KEY, name: "Figma file" });
  assert.deepEqual(figmaFile(`https://figma.com/board/${KEY}/M%C3%BC%C5%9Fteri-notlar%C4%B1`), { key: KEY, name: "Müşteri notları" });
  assert.deepEqual(figmaFile(`https://www.figma.com/design/${KEY}/branch/${BRANCH}/Checkout-v3`), { key: BRANCH, name: "Checkout v3" });
  assert.equal(figmaFile(`https://figma.com/design/${KEY}/a%0Ab%E2%80%AEc`)!.name, "a b c", "one line, nothing invisible");
  assert.equal([...figmaFile(`https://figma.com/design/${KEY}/${"x".repeat(200)}`)!.name].length, 60);
  assert.equal(figmaFile(`https://figma.com/design/${KEY}/%E0%A4%A`)!.name, "Figma file");
  for (const link of ["", KEY, "hello", `http://figma.com/design/${KEY}`, `https://figma.com.evil.test/design/${KEY}`, `https://evil.test/design/${KEY}`, `https://figma.com@evil.test/design/${KEY}`,
    `https://x:y@figma.com/design/${KEY}`, `https://figma.com:8443/design/${KEY}`, `https://figma.com/proto/${KEY}/x`, `https://figma.com/slides/${KEY}`, "https://figma.com/design/short", `https://figma.com/design/${"a".repeat(41)}`,
    `https://figma.com/design/${KEY}/branch/no`, "https://figma.com/files/team/123", `javascript:figma.com/design/${KEY}`, `https://figma.com/design/${KEY} and more`]) {
    assert.equal(figmaFile(link), null, link);
  }
});

test("up to three different files, each refusal in words; a record's files are read back the same", () => {
  let files: BotFile[] = [];
  for (const n of [1, 2, 3]) files = withFile(files, `figma.com/design/${KEY}${n}/File-${n}`) as BotFile[];
  assert.deepEqual(files.map((f) => f.name), ["File 1", "File 2", "File 3"]);
  assert.equal(withFile(files, `figma.com/design/${KEY}4`), FILE_WORDS.full);
  assert.equal(withFile(files, `figma.com/file/${KEY}1/Renamed`), FILE_WORDS.again);
  assert.equal(withFile([], "https://example.test/x"), FILE_WORDS.notAFile);
  assert.deepEqual(parseFiles([...files, files[0], { key: "../x", name: "a" }, null, { key: KEY }]), files);
  const bot = (source: unknown) => parseLocalBot({ id: id(1), name: "Design", sources: [source], schedule: { cadence: "manual" }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true, face: { seed: "x" }, state: "idle" })!;
  const figma = { kind: "account", toolkit: "figma", account: "ca_f", files };
  assert.deepEqual(draftOf(formOf(bot(figma))).sources, [figma], "saved as it was read");
  assert.deepEqual(draftOf(formOf(bot({ ...figma, toolkit: "notion" }))).sources, [{ kind: "account", toolkit: "notion", account: "ca_f" }], "no other app has files");
});

test("signing in to Figma again keeps the files the person chose", () => {
  const files = [{ key: KEY, name: "Checkout" }];
  const list: ConnectedAccount[] = [{ id: "ca_new", toolkit: "figma", label: null, state: "active" }];
  const [card] = appCards(list, ["figma"]);
  const sources: BotSource[] = [{ kind: "git" }, { kind: "account", toolkit: "figma", account: "ca_old", files }];
  assert.deepEqual(withApp(sources, card!, true, LIMITS.sources, list), [{ kind: "git" }, { kind: "account", toolkit: "figma", account: "ca_new", files }]);
});

test("limits are read only as two whole numbers or null, and remembered for the account they were said to", () => {
  assert.deepEqual(parseLimits({ limits: { apps: 3, bots: null } }), { apps: 3, bots: null });
  for (const odd of [null, {}, { limits: null }, { limits: { apps: 3 } }, { limits: { apps: "3", bots: 3 } }, { limits: { apps: -1, bots: 3 } }, { limits: { apps: 1.5, bots: 3 } }]) {
    assert.equal(parseLimits(odd), null, JSON.stringify(odd));
  }
  const kept = storedLimits("u1", { apps: null, bots: null });
  assert.deepEqual(readLimits(kept, "u1"), { apps: null, bots: null });
  for (const [stored, user] of [[kept, "u2"], [kept, null], ["{", "u1"], [null, "u1"]] as const) assert.equal(readLimits(stored, user), null);
});

test("the line says what is in use, only once there is no room; more than the plan holds keeps working", () => {
  assert.equal(fullLine(2, 3, "apps"), null);
  assert.equal(fullLine(50, null, "apps"), null);
  assert.equal(fullLine(3, 3, "apps"), "3 of 3 apps connected on Free.");
  assert.equal(fullLine(5, 3, "bots"), "5 bots. Free holds 3; yours keep working.");
  // An app counts once, however many sign-ins of it are listed.
  const list: ConnectedAccount[] = ["gmail", "gmail", "slack"].map((toolkit, i) => ({ id: `ca_${i}`, toolkit: toolkit as "gmail", label: null, state: "needsAttention" }));
  assert.equal(appsFull(list, FREE_LIMITS), null);
  assert.ok(appsFull([...list, { id: "ca_9", toolkit: "figma", label: null, state: "active" }], FREE_LIMITS));
});

const row = (n: number) => ({ id: id(n), name: `Bot ${n}`, sources: [{ kind: "git" }], schedule: { cadence: "manual" }, quiet: { from: "22:00", to: "08:00" }, dailyCap: 2, enabled: true, face: { seed: id(n) }, state: "idle", unread: 0, runsToday: 0 });

function setup({ bots: count = 3, signedIn = true, user = "u1", limits, stored = {}, connect, accounts = [{ id: "ca_f", toolkit: "figma", state: "active" }] }:
  { bots?: number; signedIn?: boolean; user?: string | null | "unknown"; limits?: PlanLimits; stored?: Record<string, string>; connect?: () => unknown; accounts?: unknown[] } = {}) {
  let state: LocalBots = emptyLocalBots;
  const rows: Record<string, unknown>[] = Array.from({ length: count }, (_, n) => row(n));
  const calls: string[] = [];
  const answers = { limits };
  const controls = createLocalBots({
    bots: {
      list: async () => ({ bots: rows }),
      save: async (bot: Record<string, unknown>) => { calls.push("save"); const at = rows.findIndex((r) => r.id === bot.id); if (at < 0) rows.push({ ...row(9), ...bot }); else rows[at] = { ...rows[at], ...bot }; },
      run: async () => { calls.push("run"); },
    } as unknown as BotsPort,
    connectedAccounts: {
      list: async () => { calls.push("list"); if (!signedIn) throw { reason: "offline" }; return { accounts, toolkits: ["figma", "gmail"], ...(answers.limits && { limits: answers.limits }) }; },
      connect: async () => connect?.(),
    } as unknown as ConnectedAccountsPort,
    newID: () => id(8), now: () => 1000, timers: { set: () => 0, clear: () => undefined },
    preferences: { getItem: (key) => stored[key] ?? null, setItem: (key, value) => { stored[key] = value; } },
  }, () => ({ localBots: state, available: true, viewing: null, projects: [], signedIn, user: user === "unknown" ? undefined : user, accountsAvailable: true }), (change) => { state = { ...state, ...change }; });
  return { controls, calls, answers, stored, get: () => state };
}

test("a fourth bot on Free is refused before anything is saved; the three there are still edited and run", async () => {
  const { controls, calls, get } = setup({ limits: { apps: 3, bots: 3 } });
  await controls.load();
  await controls.accounts();
  assert.equal(controls.botsFull(), "3 of 3 bots on Free.");
  controls.openSheet("blank");
  controls.editSheet({ name: "Fourth" });
  assert.equal(await controls.saveSheet(), null);
  assert.equal(get().sheet!.problem, "3 of 3 bots on Free.");
  assert.ok(!calls.includes("save"));
  assert.equal(await controls.save({ ...formOf(get().list[0]!), name: "Renamed" }), true);
  await controls.run(id(1));
  assert.deepEqual(calls.filter((c) => c !== "list"), ["save", "run"]);
});

test("signed out counts as Free; before Vix Code knows who is signed in, and with a server that says nothing, there's no limit", async () => {
  const out = setup({ signedIn: false, user: null });
  await out.controls.load();
  assert.equal(out.controls.botsFull(), "3 of 3 bots on Free.");
  const unknown = setup({ signedIn: false, user: "unknown" });
  await unknown.controls.load();
  assert.equal(unknown.controls.botsFull(), null);
  const older = setup({ bots: 12 });
  await older.controls.load();
  await older.controls.accounts();
  assert.equal(older.controls.botsFull(), null);
  older.controls.openSheet("blank");
  older.controls.editSheet({ name: "Another" });
  assert.equal(await older.controls.saveSheet(), id(8));
});

test("the last answer is kept: a paid person offline keeps their right, another account doesn't inherit it", async () => {
  const stored: Record<string, string> = {};
  const paid = setup({ bots: 5, limits: { apps: null, bots: null }, stored });
  await paid.controls.accounts();
  assert.ok(stored[LIMITS_KEY]);
  const later = setup({ bots: 5, stored });
  await later.controls.load();
  assert.deepEqual(later.controls.limits(), { apps: null, bots: null });
  assert.equal(setup({ stored, user: "u2" }).controls.limits(), null);
  // An answer without limits (a plan the server couldn't read just now) doesn't take away what was said.
  paid.answers.limits = undefined;
  await paid.controls.accounts();
  assert.deepEqual(paid.controls.limits(), { apps: null, bots: null });
  // A plan that ended is said by the next answer.
  paid.answers.limits = { apps: 3, bots: 3 };
  await paid.controls.accounts();
  await paid.controls.load();
  assert.equal(paid.controls.botsFull(), "5 bots. Free holds 3; yours keep working.");
});

test("a Connect the server refuses for the plan: the list is read again and says it, or the refusal stays in Rust's words", async () => {
  const refuse = () => { throw { reason: "planLimit", message: "Your plan connects up to 1 apps." }; };
  const full = setup({ limits: { apps: 1, bots: 3 }, connect: refuse });
  await full.controls.connectAccount("gmail");
  assert.equal(full.get().accounts.error, null);
  assert.equal(appsFull(full.get().accounts.list, full.controls.limits()), "1 of 1 apps connected on Free.");
  const quiet = setup({ connect: refuse });
  await quiet.controls.connectAccount("gmail");
  const entry = quiet.get().accounts;
  assert.equal(accountProblem(entry, accountsPhase(entry, true, true)), "Your plan connects up to 1 apps.");
});

test("Design feedback reads Figma, and isn't made without a file", async () => {
  const { controls, get, calls } = setup({ bots: 0 });
  await controls.accounts();
  controls.openSheet("design");
  const form = get().sheet!.form as BotForm;
  assert.deepEqual(form.sources, [{ kind: "account", toolkit: "figma", account: "ca_f" }]);
  assert.equal(await controls.saveSheet(), null);
  assert.equal(get().sheet!.problem, FILE_WORDS.none);
  const files = [{ key: KEY, name: "Checkout" }];
  controls.editSheet({ sources: form.sources.map((s) => ({ ...s, files })) });
  assert.equal(await controls.saveSheet(), id(8));
  assert.equal(await controls.setFiles(id(8), []), true);
  assert.deepEqual(get().list[0]!.sources, [{ kind: "account", toolkit: "figma", account: "ca_f", files: [] }]);
  assert.equal(calls.filter((c) => c === "save").length, 2);
  assert.equal(formFromTemplate(templateOf("design")!, id(2), null, null).sources.length, 0);
  assert.equal(emptyAccounts.limits, null);
});
