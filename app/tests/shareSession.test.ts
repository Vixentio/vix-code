import assert from "node:assert/strict";
import { test } from "node:test";

import { newRequest, type Lane, type Request } from "../src/model/request.ts";
import {
  fileNameOf, homeNames, markdownOf, MAX_PARTS, messagesOf, otherWords, PART_LIMIT, removalWords, shareProblem, shareText, type Scan, type ShareFile, type ShareSource,
} from "../src/model/shareSession.ts";
import { apply, newThread, type ChatItem } from "../src/model/thread.ts";

const ROOT = "/Users/adapark/My Work/acme web";
const none: Scan = async () => [];
/** The engine's scanner as these tests need it: a line with "npm_" is an npm token. */
const scanner: Scan = async (text) => text.split("\n").flatMap((line, index) => (line.includes("npm_") ? [{ kind: "npm_token", line: index + 1 }] : []));

function lane(id: string, items: ChatItem[], status = "needsReview", files = 2): Lane {
  const thread = apply(newThread(id, "p1", "acme-web", "x", 0), "thread.task", { status, state: status === "applying" ? "running" : "readyForReview", files, added: 9, removed: 1 }, 3);
  return { id, threadId: id, name: id, responsibility: "implement", writes: true, brief: "", dependsOn: [], dependsOnLaneIds: [], areas: [], started: true,
    thread: { ...thread, items } };
}
const you = (text: string, id = "y"): ChatItem => ({ kind: "you", id, text });
const says = (text: string, id = "a"): ChatItem => ({ kind: "agent", id, text });
const tool = (summary: string, succeeded = true): ChatItem => ({ kind: "tool", id: `t${summary}`, summary, allowed: true, succeeded });

function request(items: ChatItem[], words = "Fix the invoice totals"): Request {
  return { ...newRequest("r1", "p1", "acme-web", words, 0), phase: "active", title: "Fix the invoice totals", lanes: [lane("t1", items)] };
}
const source = (items: ChatItem[], files: ShareFile[] = [], words?: string): ShareSource => ({ request: request(items, words), root: ROOT, files });
const STORY = [you("Fix the invoice totals"), says("I’ll look at the totals first."), tool("Read src/totals.ts"), tool("npm test", false), you("Keep the cents", "y2"), says("The totals add up now.", "a2")];
const all = async (from: ShareSource, options = { whole: true, code: true }, scan: Scan = none) => markdownOf((await shareText(from, options, scan)).parts);

test("the summary is the request’s words and the result, never the steps or the code", async () => {
  const { parts, left } = await shareText(source(STORY, [{ path: "src/totals.ts", diff: "+secretSauce()" }]), { whole: false, code: false }, none);
  assert.equal(parts.length, 1);
  assert.match(parts[0]!, /^\*\*Shared session: Fix the invoice totals\*\*\nacme-web · Claude · 2 changed files\n/u);
  assert.match(parts[0]!, /\*\*The result\*\*\nThe totals add up now\./u);
  for (const absent of ["look at the totals", "npm test", "Keep the cents", "secretSauce", "src/totals.ts"]) assert.ok(!parts[0]!.includes(absent), absent);
  assert.deepEqual(left, { items: 0, files: 0 });
});

test("the whole history has every message and step once, in order, with what failed", async () => {
  const text = await all(source(STORY), { whole: true, code: false });
  const at = ["I’ll look at the totals first.", "- Read src/totals.ts", "- npm test (failed)", "**Follow-up:** Keep the cents", "**The result**\nThe totals add up now."].map((words) => text.indexOf(words));
  assert.ok(at.every((index) => index > 0), String(at));
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  assert.equal(text.split("The totals add up now.").length, 2);
  assert.equal(text.split("Fix the invoice totals").length, 3, "the title and the words");
});

test("code goes only when it’s asked for, inside a fence its own backticks can’t close", async () => {
  const diff = "@@ -1 +1 @@\n-old\n+```js\n+x";
  assert.ok(!(await all(source(STORY, [{ path: "README.md", diff }]), { whole: true, code: false })).includes("+x"));
  const text = await all(source(STORY, [{ path: "README.md", diff }]), { whole: false, code: true });
  assert.match(text, /````diff\nREADME\.md\n@@ -1 \+1 @@\n-old\n\+```js\n\+x\n````/u);
});

test("files of values never go with their code, and a file that can’t be read is named", async () => {
  const text = await all(source(STORY, [{ path: ".env.local", diff: "+A=1" }, { path: "deploy/prod.pem", diff: "+zzz" }, { path: "logo.png", diff: null }]), { whole: false, code: true });
  assert.ok(!text.includes("A=1") && !text.includes("zzz"));
  assert.match(text, /\*\*Changed, without their code\*\*\n- \.env\.local\n- deploy\/prod\.pem\n- logo\.png/u);
});

test("paths in the project are written from its folder; every other path on this computer goes", async () => {
  const words = [
    `Read ${ROOT}/src/a.ts and '${ROOT}' and ${ROOT.replace(/ /gu, "\\ ")}/b.ts.`,
    "Copied /Users/adapark/Secret Client/notes.md over.",
    "See ~/Documents/plan.txt, /private/tmp/x/y.log, file:///etc/hosts and C:\\Users\\adapark\\x.txt.",
    "Looked in ../other-app/config.ts too.",
    `And ${ROOT}-old/file.ts and ${ROOT}/../neighbour/z.ts.`,
    "Ran PATH=x:/Users/adapark/bin cc -I/usr/include/zed '\\n/Users/adapark/q'.",
    "The route /api/users/42 and https://example.com/home/page stay, and so do src/home/index.ts and 3/4.",
  ].join("\n");
  const text = await all(source([you("x"), says(words)]), { whole: false, code: false });
  assert.match(text, /Read src\/a\.ts and 'the project folder' and b\.ts\./u);
  for (const gone of ["adapark", "Secret Client", "notes.md", "Documents", "plan.txt", "y.log", "etc", "other-app", "neighbour", "z.ts", "My Work", "zed"]) assert.ok(!text.includes(gone), `${gone}\n${text}`);
  for (const kept of ["/api/users/42", "https://example.com/home/page", "src/home/index.ts", "3/4"]) assert.ok(text.includes(kept), `${kept}\n${text}`);
});

test("the home folder’s name goes wherever it stands as a word", async () => {
  assert.deepEqual(homeNames(["/Users/adapark/x", "/home/bo/y", "/Users/Shared/z"]), ["adapark", "bo"]);
  const text = await all(source([you("x"), says("Signed in as adapark on Adapark-mac. The adaparker file stays.")]), { whole: false, code: false });
  assert.ok(!/adapark(?!er)/iu.test(text), text);
  assert.ok(text.includes("adaparker"));
});

test("environment values go and their names stay, in words, steps and code", async () => {
  const result = await shareText(source([you("x"), tool("DATABASE_URL=postgres://localhost/acme npm test"), says("Set `NODE_ENV=production` and API_HOST=\"a b\" first.")],
    [{ path: "run.sh", diff: "+export STRIPE_MODE=live_mode\n+const LIMIT = 4;\n+if (A === B) {}" }]), { whole: true, code: true }, none);
  const text = markdownOf(result.parts);
  for (const gone of ["postgres://", "production", "a b", "live_mode"]) assert.ok(!text.includes(gone), `${gone}\n${text}`);
  for (const kept of ["DATABASE_URL=[value removed] npm test", "NODE_ENV=[value removed]", "+export STRIPE_MODE=[value removed]", "+const LIMIT = 4;", "A === B"]) assert.ok(text.includes(kept), `${kept}\n${text}`);
  assert.equal(result.replaced.values, 4);
});

test("a line the scanner stops at is taken out, counted and placed; the rest goes", async () => {
  const items = [you("x"), says("one\ntoken npm_0123456789\ntwo"), says("done", "z")];
  const result = await shareText(source(items, [{ path: "a.ts", diff: "+ok\n+npm_9876543210" }]), { whole: true, code: true }, scanner);
  const text = markdownOf(result.parts);
  assert.ok(!text.includes("npm_"), text);
  assert.ok(text.includes("two") && text.includes("+ok"));
  assert.deepEqual(result.removals, [
    { section: "Messages and steps", line: 3, what: "an npm token" }, { section: "Code", line: 3, what: "an npm token" },
  ]);
  assert.deepEqual(removalWords(result.removals), {
    count: "2 lines taken out as possible secrets", where: ["An npm token: Messages and steps, line 3", "An npm token: Code, line 3"],
  });
  assert.equal(removalWords([]), null);
});

test("a secret the scanner misses but this window knows goes too, and a private key goes whole", async () => {
  const key = "-----BEGIN PRIVATE KEY-----\nMIIabc\nMIIdef\n-----END PRIVATE KEY-----";
  const result = await shareText(source([you("x"), says(`before\n${key}\nafter\npassword: hunter2hunter`)]), { whole: false, code: false }, none);
  const text = markdownOf(result.parts);
  for (const gone of ["MIIabc", "MIIdef", "hunter2"]) assert.ok(!text.includes(gone), text);
  assert.ok(text.includes("after"));
  assert.equal(removalWords(result.removals)!.where[0], "A private key: The result, lines 3 to 6");
});

test("a key whose end is missing takes the rest of its section with it", async () => {
  const text = await all(source([you("x"), says("-----BEGIN RSA PRIVATE KEY-----\nMIIabc\nMIIdef")]), { whole: false, code: false });
  assert.ok(!text.includes("MII"), text);
});

test("nothing is made when the scanner can’t answer, or answers about lines that aren’t there", async () => {
  await assert.rejects(shareText(source(STORY), { whole: false, code: false }, async () => { throw { reason: "engineUnavailable" }; }), { reason: "engineUnavailable" });
  await assert.rejects(shareText(source(STORY), { whole: false, code: false }, async () => [{ kind: "x", line: 900 }]), { reason: "scanFailed" });
  await assert.rejects(shareText(source(STORY), { whole: false, code: false }, async () => [{ kind: "x", line: 1 }]), { reason: "scanFailed" }, "a line it never lets go");
});

test("what is scanned last is exactly what the messages hold", async () => {
  let read = "";
  const result = await shareText(source([you("x"), says("one\nnpm_1\ntwo", "b"), says("end", "c")]), { whole: true, code: false }, async (text) => { read = text; return scanner(text); });
  assert.equal(result.parts.join("\n\n").replace(/\n+/gu, "\n"), read.replace(/\n+/gu, "\n"));
});

test("long text is cut into messages that fit, at lines, with nothing lost", () => {
  const long = Array.from({ length: 900 }, (_, i) => `line ${i} ${"x".repeat(20)}`).join("\n");
  const parts = messagesOf([{ section: "The request", text: "short" }, { section: "The result", text: long }]);
  assert.ok(parts.length > 2 && parts.every((part) => part.length <= PART_LIMIT));
  assert.ok(parts.join("\n") === `short\n\n${long}`, "every line, in order");
  const wide = `${"a".repeat(PART_LIMIT - 1)}😀${"b".repeat(50)}`;
  const cut = messagesOf([{ section: "The result", text: wide }]);
  assert.ok(cut.join("") === wide);
  assert.ok(cut.every((part) => !/[\ud800-\udbff]$/u.test(part)));
  const code = messagesOf([{ section: "Code", text: `a.ts\n${long}`, fence: true }]);
  assert.ok(code.length > 1 && code.every((part) => part.startsWith("```diff\n") && part.endsWith("\n```") && part.length <= PART_LIMIT));
});

test("a history longer than a share keeps the newest and says how much stayed behind", async () => {
  const items = [you("x"), ...Array.from({ length: 400 }, (_, i) => says(`${i}: ${"y".repeat(1_000)}`, `m${i}`)), says("the end", "end")];
  const result = await shareText(source(items, [{ path: "big.ts", diff: "+".repeat(200_000) }, { path: "small.ts", diff: "+1" }]), { whole: true, code: true }, none);
  assert.ok(result.parts.length <= MAX_PARTS);
  const text = markdownOf(result.parts);
  assert.ok(result.left.items > 200 && text.includes(`(${result.left.items} earlier messages and steps left out: too long to send)`));
  assert.ok(text.includes("399: ") && !text.includes("\n**Claude:** 0: ") && text.includes("the end") && text.includes("small.ts"));
  assert.equal(result.left.files, 1);
  assert.deepEqual(otherWords(result), [`${result.left.items} earlier messages and steps left out: too long`, "1 file without its code: too long"]);
});

test("hidden characters are taken out, so the preview hides nothing", async () => {
  const text = await all(source([you("x"), says("safe\u202etxt\u200b\u{e0041}!")]), { whole: false, code: false });
  assert.ok(text.includes("safetxt!"), JSON.stringify(text));
});

test("only finished work that ran here is shared", () => {
  assert.equal(shareProblem(request(STORY)), null);
  assert.equal(shareProblem({ ...request(STORY), cloud: { share: "s", teamTitle: "Acme", plan: false } }), "This request is the team’s already.");
  assert.equal(shareProblem({ ...request(STORY), lanes: [] }), "Nothing ran on this computer yet.");
  assert.equal(shareProblem({ ...request(STORY), lanes: [lane("t1", STORY, "applying")] }), "Share it once its agents finish.");
});

test("a saved file is named by the title", () => {
  assert.equal(fileNameOf("Fix the invoice totals!"), "fix-the-invoice-totals.md");
  assert.equal(fileNameOf("../../etc"), "etc.md");
  assert.equal(fileNameOf("日本"), "session.md");
});
