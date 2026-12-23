import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parseAgents } from "../src/model/agents.ts";
import type { AgentWindow } from "../src/model/usage.ts";
import { THIS_HOST } from "../src/model/words.ts";
import { agentSections } from "../src/ui/agentSettings.ts";
import { accountRows, cloudRow, monthNote, nextSignInName, refusedWords, signInWords, usualNote, withArticle } from "../src/ui/aiAccounts.ts";

const runs = (kind: string, extra: Record<string, unknown> = {}) => ({
  kind, installed: true, version: "1.0.0", supported: true, minimumVersion: null, commands: true, vixentioTools: true, claudeModels: kind === "claudeCode",
  status: "runs", ...extra,
});
const listed = (kind: string, name: string, status: string, extra: Record<string, unknown> = {}) => ({
  kind, name, installed: status === "found", version: null, supported: false, minimumVersion: null, commands: false, vixentioTools: false,
  claudeModels: false, adapter: null, capabilities: { edit: false, shell: false, publish: false, vixentioTools: false }, models: [],
  note: `${name}: what Vix Code needs.`, status, install: null, ...extra,
});

// Claude Code and Gemini CLI installed, Codex not; OpenCode found here, Cursor's CLI installed but not offered; two
// listed agents not here.
const agents = parseAgents({
  agents: [
    runs("claudeCode"), runs("codex", { installed: false, version: null, supported: false }), runs("gemini"),
    listed("opencode", "OpenCode", "found", { version: "1.20.0" }),
    listed("hermes", "Hermes", "notInstalled"),
    listed("cursor", "Cursor CLI", "notOffered", { installed: true }),
    listed("deepseek", "DeepSeek", "notOffered"),
  ],
});

const kinds = (entries: readonly { row: { kind: string }; runs: boolean }[]) => entries.map((entry) => [entry.row.kind, entry.runs]);

test("Agents: installed lists what the engine found here, the ones Vix Code runs first", () => {
  const sections = agentSections(agents);
  assert.deepEqual(kinds(sections.installed), [["claudeCode", true], ["gemini", true], ["opencode", false], ["cursor", false]]);
  assert.equal(sections.found, 4);
  assert.deepEqual(kinds(sections.missing), [["codex", true]], "an agent Vix Code runs that isn't here keeps its install line in view");
  assert.equal(sections.missing[0]?.row.installHint, "npm install -g @openai/codex");
  assert.deepEqual(kinds(sections.more), [["hermes", false], ["deepseek", false]], "the rest fold away");
});

test("Agents: before the engine answers, nothing is said to be installed or found", () => {
  const sections = agentSections(null);
  assert.equal(sections.found, null);
  assert.deepEqual(sections.installed.map((entry) => entry.row.word), ["Checking", "Checking", "Checking", "Checking"]);
  assert.deepEqual(sections.missing, []);
});

test("Agents: an agent Vix Code runs that this engine didn't report is missing, never installed", () => {
  const sections = agentSections(parseAgents({ agents: [runs("claudeCode")] }));
  assert.deepEqual(kinds(sections.installed), [["claudeCode", true]]);
  assert.deepEqual(sections.missing.map((entry) => [entry.row.kind, entry.row.word]), [["codex", "Not available"], ["gemini", "Not available"], ["opencode", "Not available"]]);
});

const window = (agent: string, activeMs: number | null, costUSD: number | null): AgentWindow =>
  ({ agent, lanes: 1, activeMs, timed: activeMs === null ? 0 : 1, files: null, costUSD, reported: costUSD === null ? 0 : 1, planningUSD: null, coordinatorUSD: null, reviewUSD: null });

test("AI accounts: one row per agent Vix Code runs, with only what it reported this month", () => {
  const rows = accountRows(agents, { loaded: true, engine: "reports", windows: [window("claudeCode", 64 * 60_000, 6.43), window("gemini", 3 * 60_000, null)] });
  assert.deepEqual(rows.map((row) => [row.kind, row.signIn, row.quiet, row.month, row.reported]), [
    ["claudeCode", "Its own sign-in", false, "1 h 4 min · $6.43 reported", true],
    ["codex", `Not installed on ${THIS_HOST.inSentence}`, true, "Nothing reported", false],
    ["gemini", "Its own sign-in", false, "3 min", true],
  ]);
  // Never a plan, a limit or a share: no row has words for them.
  assert.ok(rows.every((row) => !/%|limit|plan|weekly/i.test(`${row.signIn} ${row.month}`)));
});

test("AI accounts: nothing shows before the read, and an engine without usage says so instead of a figure", () => {
  assert.ok(accountRows(agents, { loaded: false, engine: "unknown", windows: [] }).every((row) => row.month === null));
  assert.ok(accountRows(agents, { loaded: true, engine: "older", windows: [] }).every((row) => row.month === "Needs a newer engine" && !row.reported));
  assert.ok(accountRows(agents, { loaded: true, engine: "unavailable", windows: [] }).every((row) => row.month === "The engine didn’t answer"));
  const checking = accountRows(null, { loaded: false, engine: "unknown", windows: [] });
  assert.deepEqual(checking.map((row) => [row.signIn, row.quiet]), Array(4).fill([`Checking ${THIS_HOST.inSentence}…`, false]));
});

test("a company cloud sign-in says how its last check went and what to do", () => {
  const profile = { id: "a", name: "Acme", signedIn: false, provider: { kind: "vertex" as const, region: "global", name: "acme-dev", signIn: "gcloud auth application-default login" } };
  assert.deepEqual(cloudRow(profile), { cloud: "Google Vertex AI", word: "Not checked", tone: "draft", detail: "Sign in with gcloud auth application-default login in a terminal, then check." });
  assert.deepEqual(cloudRow({ ...profile, signedIn: true, check: { state: "ready", message: "Claude answered through Google Vertex AI." } }), { cloud: "Google Vertex AI", word: "Ready", tone: "done", detail: null });
  assert.deepEqual(cloudRow({ ...profile, check: { state: "refused", message: "Google Vertex AI refused this account." } }), { cloud: "Google Vertex AI", word: "Refused", tone: "failed", detail: "Google Vertex AI refused this account." });
  assert.equal(cloudRow({ id: "default", name: null, signedIn: true }), null);
});

test("a gateway's row says whether its token was taken, and when it's needed again", () => {
  const provider = { kind: "gateway" as const, address: "https://openrouter.ai/api", small: "a", middle: "b", large: "c", hasToken: true };
  const profile = { id: "a", name: "Side", signedIn: false, provider };
  assert.deepEqual(cloudRow(profile), { cloud: "OpenRouter", word: "Not checked", tone: "draft", detail: null });
  assert.deepEqual(cloudRow({ ...profile, signedIn: true, check: { state: "ready", message: "OpenRouter took your token." } }), { cloud: "OpenRouter", word: "Token accepted", tone: "done", detail: "OpenRouter took your token." });
  assert.equal(cloudRow({ ...profile, check: { state: "refused", message: "No." } })!.word, "Refused");
  assert.deepEqual(cloudRow({ ...profile, provider: { ...provider, hasToken: false }, check: { state: "ready", message: "" } }),
    { cloud: "OpenRouter", word: "Token needed", tone: "waiting", detail: "This Mac doesn’t have its token any more. Choose Replace token." });
});

test("AI accounts: an agent's row counts its sign-ins, and never counts one that wasn't checked as signed in", () => {
  const row = { signIn: "Its own sign-in", added: false, quiet: false };
  const usual = { id: "default", name: null, signedIn: true }, work = { id: "w", name: "Work", signedIn: false };
  const cloud = { id: "c", name: "Acme", signedIn: true, provider: { kind: "vertex" as const, region: "global", name: "acme-dev", signIn: "gcloud auth application-default login" } };
  const gateway = { id: "g", name: "Side", signedIn: true, check: { state: "ready" as const, message: "" }, provider: { kind: "gateway" as const, address: "https://openrouter.ai/api", small: "a", middle: "b", large: "c", hasToken: true } };
  assert.equal(signInWords(row, []), "Its own sign-in");
  assert.equal(signInWords(row, [usual]), "Signed in");
  assert.equal(signInWords(row, [{ ...usual, signedIn: false }]), "Not signed in");
  assert.equal(signInWords(row, [{ ...usual, signedIn: false, refused: "accountUnsupported" }]), "Sign-in refused", "the sign-in is there, and the agent's company refused it");
  assert.equal(refusedWords("accountUnsupported", "Gemini CLI"), "Google no longer lets personal accounts use Gemini CLI. Choose another agent.");
  assert.match(refusedWords("notSignedIn", "Codex"), /^Codex didn’t accept this sign-in/);
  assert.equal(signInWords(row, [usual, work]), "1 of 2 signed in");
  assert.equal(signInWords(row, [usual, cloud, gateway]), "2 of 3 signed in · 1 not checked");
  assert.equal(signInWords(row, [{ ...cloud, check: { state: "refused", message: "" } }, { ...gateway, provider: { ...gateway.provider, hasToken: false } }]), "0 of 2 signed in", "a check that failed, and a token that's gone");
  assert.equal(signInWords({ ...row, quiet: true, signIn: "Not installed on this Mac" }, [usual]), "Not installed on this Mac");
  assert.equal(signInWords({ ...row, added: true }, [usual]), "Needs a sign-in added here", "its usual one can't be lent to the sandbox");
});

test("AI accounts: why no agent reported a month is said once, and never over a figure", () => {
  const rows = (engine: "older" | "unavailable" | "reports", windows: ReturnType<typeof window>[] = []) => accountRows(agents, { loaded: true, engine, windows });
  assert.equal(monthNote(rows("older")), "This month: needs a newer engine");
  assert.equal(monthNote(rows("reports")), "Nothing reported this month");
  assert.equal(monthNote(rows("reports", [window("claudeCode", 60_000, null)])), undefined);
  assert.equal(monthNote(accountRows(agents, { loaded: false, engine: "unknown", windows: [] })), undefined);
  assert.equal(monthNote([]), undefined);
});

test("AI accounts draws the limits with the usage panel's own parts, and says what Vix Code never does without opening anything", () => {
  const page = readFileSync(new URL("../src/ui/AiAccounts.tsx", import.meta.url), "utf8");
  assert.match(page, /import \{ SignInGroup \} from "\.\/UsagePanel\.tsx"/);
  assert.doesNotMatch(page, /<LimitBar|<meter|usedPercent/, "no share drawn or worded here");
  assert.match(page, /footer=\{<>[\s\S]{0,200}Vix Code never reads or keeps a sign-in\./);
});

test("a sign-in's words: an article that fits, a name nobody is asked for, and a usual one that isn't counted", () => {
  assert.deepEqual(["OpenCode", "Amp", "Codex", "Claude Code"].map(withArticle), ["an OpenCode", "an Amp", "a Codex", "a Claude Code"]);
  assert.equal(nextSignInName([{ name: null }]), "Vix Code");
  assert.equal(nextSignInName([{ name: null }, { name: "Vix Code" }, { name: "Vix Code 2" }, { name: "For Vix Code" }]), "Vix Code 3");
  const row = { signIn: "A sign-in added here", quiet: false, added: true };
  const usual = { id: "default", name: null, signedIn: false }, mine = { id: "a", name: "Vix Code", signedIn: true };
  assert.equal(signInWords(row, [usual, mine]), "Signed in");
  assert.equal(signInWords(row, [usual, { ...mine, signedIn: false }]), "Not signed in");
  assert.equal(accountRows(parseAgents({ agents: [{ kind: "opencode", installed: true, supported: true, version: "2.6.7" }] }), { loaded: true, engine: "reports", windows: [] })
    .find((each) => each.kind === "opencode")?.added, true);
});

test("an added sign-in is signed in where it's listed, and no page sends the person to a lane's terminal for it", () => {
  const page = readFileSync(new URL("../src/ui/AiAccounts.tsx", import.meta.url), "utf8");
  assert.match(page, /signIn && !profile\.signedIn && <Button[^>]*>Sign in<\/Button>/);
  assert.match(page, /oneButton && !empty && [\s\S]{0,120}\(signedIn\s+\? <Button size="sm" variant="plain"[\s\S]{0,140}Add another sign-in<\/Button>\s+: <Button size="sm" variant="primary"[\s\S]{0,100}Sign in to \{agent\}<\/Button>/);
  assert.match(page, /change\(\{ add: nextSignInName\(list\.profiles\) \}\)/, "its name is never asked");
  assert.match(page, /setInterval\(\(\) => void store\.refreshProfiles\(\), 2_000\)/, "the row turns to Signed in by itself");
  assert.doesNotMatch(page, /choose \+ and “Sign in/);
});

test("only OpenCode 2's usual sign-in says why it isn't used", () => {
  for (const version of ["2.0.0", "2.6.7", "v2.6.7", "10.1.0"]) assert.match(usualNote({ kind: "opencode", version }) ?? "", /^Vix Code doesn’t open this one: OpenCode keeps it with your history\.$/, version);
  for (const version of ["1.20.1", null]) assert.equal(usualNote({ kind: "opencode", version }), null);
  assert.equal(usualNote({ kind: "codex", version: "2.0.0" }), null);
  assert.equal(usualNote(undefined), null);
});
