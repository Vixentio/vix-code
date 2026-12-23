import assert from "node:assert/strict";
import { test } from "node:test";

import { readFileSync } from "node:fs";

import {
  added, adding, admit, approved, ATTACHMENT_LIMITS, attachmentLabel, attachOff, EMPTY_ATTACHMENTS, formatSize, found, isScanned, kindOf,
  pastedName, refsOf, refusal, removed, savedAttachments, secretName, secretRows, textOff, toCheck, waiting, WORDS, type Attachment,
  type AttachmentsState, type SecretFinding,
} from "../src/model/attachments.ts";
import { parseSaved } from "../src/model/restore.ts";
import { createStore, type Ports } from "../src/store.ts";

const DRAFT = "0b6f2c1e-1111-4222-8333-0123456789ab";
const shot = (id = "screenshot-1-1a2b3c4d.png", size = 1200): Attachment => ({ draft: DRAFT, id, name: "Screenshot 1.png", size, kind: "image" });
const notes: Attachment = { draft: DRAFT, id: "notes-0f0f0f0f.md", name: "notes.md", size: 80, kind: "file" };
const MB = 1024 * 1024;

test("images, PDFs and text files attach; anything else is refused in one plain sentence", () => {
  assert.equal(kindOf("Screenshot 1.PNG"), "image");
  assert.equal(kindOf("photo.jpeg"), "image");
  assert.equal(kindOf("spec.pdf"), "file");
  assert.equal(kindOf("App.tsx"), "file");
  for (const name of ["app.exe", "archive.zip", "noextension", ".png", "movie.mov", "script.ps1"]) assert.equal(kindOf(name), null, name);
  assert.equal(refusal([], { name: "archive.zip", size: 10 }), WORDS.type);
  assert.equal(refusal([], { name: "notes.md", size: 0 }), WORDS.empty);
  // A dropped folder: no type, no size, no extension.
  assert.equal(refusal([], { name: "src", size: 0, type: "" }), WORDS.folder);
  assert.equal(refusal([], { name: "notes.md", size: 10 }), null);
});

test("ten attachments of up to 20 MB each and 50 MB together; the limits live in one place", () => {
  assert.deepEqual(ATTACHMENT_LIMITS, { count: 10, bytes: 20 * MB, total: 50 * MB });
  assert.equal(refusal([], { name: "big.png", size: 20 * MB }), null);
  assert.equal(refusal([], { name: "big.png", size: 20 * MB + 1 }), WORDS.tooLarge);
  const ten = Array.from({ length: 10 }, () => ({ size: 1 }));
  assert.equal(refusal(ten, { name: "x.txt", size: 1 }), WORDS.tooMany);
  assert.equal(refusal(ten.slice(1), { name: "x.txt", size: 1 }), null);
  assert.equal(refusal([{ size: 20 * MB }, { size: 20 * MB }], { name: "x.png", size: 10 * MB + 1 }), WORDS.total);
  assert.equal(refusal([{ size: 20 * MB }, { size: 20 * MB }], { name: "x.png", size: 10 * MB }), null);
});

test("pasted pictures get a name of their own; sizes and labels read plainly", () => {
  assert.equal(pastedName("image/png", 1), "Screenshot 1.png");
  assert.equal(pastedName("image/jpeg", 3), "Screenshot 3.jpg");
  assert.equal(pastedName("image/tiff", 1), null);
  assert.equal(formatSize(1), "1 byte");
  assert.equal(formatSize(980), "980 bytes");
  assert.equal(formatSize(12 * 1024 + 300), "12 KB");
  assert.equal(formatSize(3.44 * MB), "3.4 MB");
  assert.equal(formatSize(18 * MB), "18 MB");
  assert.equal(attachmentLabel(shot()), "Screenshot 1.png, image, 1 KB");
  assert.equal(attachmentLabel(notes), "notes.md, file, 80 bytes");
});

test("a composer counts the files still on their way, keeps what Rust kept and says what it refused", () => {
  let state = EMPTY_ATTACHMENTS;
  for (let n = 0; n < 9; n += 1) state = added(adding(state, `k${n}`, { name: "x.txt", size: 1 }), `k${n}`, { item: { ...notes, id: `n-${n}0000000.txt` } });
  state = adding(state, "k9", { name: "last.txt", size: 1 });
  // Nine kept and one on its way: an eleventh is refused before it crosses to Rust.
  assert.equal(admit(state, { name: "more.txt", size: 1 }), WORDS.tooMany);
  state = added(state, "k9", { problem: "That file isn't the kind its name says." });
  assert.equal(state.pending.length, 0);
  assert.equal(state.items.length, 9);
  assert.equal(state.problem, "That file isn't the kind its name says.");
  assert.equal(admit(state, { name: "more.txt", size: 1 }), null);
  state = removed(state, "n-00000000.txt");
  assert.equal(state.items.length, 8);
  assert.equal(state.problem, null);
  assert.deepEqual(refsOf([shot(), notes]), [{ draft: DRAFT, id: "screenshot-1-1a2b3c4d.png" }, { draft: DRAFT, id: "notes-0f0f0f0f.md" }]);
});

test("attachments are off for cloud runs, older engines and Resume, with the reason", () => {
  assert.equal(attachOff({ cloud: false, engine: "available" }), null);
  // An engine that hasn't said yet: Rust still refuses an older one when the message goes.
  assert.equal(attachOff({ cloud: false, engine: undefined }), null);
  assert.equal(attachOff({ cloud: true, engine: "available" }), WORDS.cloud);
  assert.equal(attachOff({ cloud: false, engine: "engine" }), WORDS.older);
  assert.equal(attachOff({ cloud: false, engine: "available", resumable: true }), WORDS.resume);
});

test("only well-formed attachments come back from a saved request or message", () => {
  assert.equal(savedAttachments(undefined), undefined);
  assert.equal(savedAttachments([]), undefined);
  assert.deepEqual(savedAttachments([shot(), notes]), [shot(), notes]);
  const bad = [
    { ...shot(), id: "../escape.png" }, { ...shot(), id: "Shot-1.png" }, { ...shot(), id: "run-1.exe" }, { ...shot(), draft: "not-a-uuid" },
    { ...shot(), size: 0 }, { ...shot(), size: 21 * MB }, { ...shot(), kind: "folder" }, { ...shot(), name: "two\nlines.png" }, { ...shot(), name: "" },
    "x", null,
  ];
  assert.equal(savedAttachments(bad), undefined);
  assert.equal(savedAttachments(Array.from({ length: 12 }, (_, n) => shot(`s-${n}0000000.png`)))?.length, 10);
  const request = parseSaved({
    id: "4f1c1b7e-7f4b-4a51-9a59-0c0a9d0b1c2d", projectId: "p1", instruction: "Match it", lanes: [], attachments: [shot(), { ...notes, id: "../x.md" }],
  }, 0);
  assert.deepEqual(request?.attachments, [shot()]);
});

const project = { id: "p1", name: "acme", root: "/work/acme" };

function ports(calls: unknown[][]): Ports {
  let id = 0;
  return {
    accountState: async () => ({ signedIn: false, userId: null, email: null }),
    signOut: async () => {},
    engineStatus: async () => ({ state: "ready", message: null }),
    listProjects: async () => [project],
    workList: async () => ({ work: [] }),
    planRequest: async () => { throw new Error("no planner"); },
    start: async (...args) => { calls.push(["start", args[0], args[9]]); return {}; },
    answer: async () => ({}),
    approvePlan: async () => ({}),
    steer: async (...args) => { calls.push(["steer", ...args]); return {}; },
    stop: async () => ({}),
    newID: () => `0000000${++id}-aaaa-4bbb-8ccc-0123456789ab`,
    now: () => 1000,
  };
}

test("a new request's attachments go to its lane's start and show on its first message", async () => {
  const calls: unknown[][] = [];
  const store = createStore(ports(calls));
  store.useLocally();
  const id = await store.startRequest(project, "Make the header match the screenshot", "auto", true, undefined, [shot()]);
  const thread = store.get().requests[id]!.lanes[0]!.threadId;
  assert.deepEqual(calls, [["start", thread, [{ draft: DRAFT, id: "screenshot-1-1a2b3c4d.png" }]]]);
  assert.deepEqual(store.get().requests[id]?.attachments, [shot()]);
  const first = store.get().threads[thread]?.items[0];
  assert.ok(first?.kind === "you" && first.attachments?.[0]?.id === "screenshot-1-1a2b3c4d.png");
});

test("a steering message carries its attachments to the engine and into the conversation", async () => {
  const calls: unknown[][] = [];
  const store = createStore(ports(calls));
  const id = await store.startThread(project, "Do it", "auto");
  assert.equal(await store.steer(id, "Read my notes too", [notes]), true);
  assert.deepEqual(calls.at(-1), ["steer", id, "Read my notes too", [{ draft: DRAFT, id: "notes-0f0f0f0f.md" }]]);
  const last = store.get().threads[id]?.items.at(-1);
  assert.ok(last?.kind === "you" && last.text === "Read my notes too" && last.attachments?.[0]?.name === "notes.md");
  // Words alone go as before, with nothing attached.
  await store.steer(id, "And keep it short");
  assert.deepEqual(calls.at(-1), ["steer", id, "And keep it short", undefined]);
  const plain = store.get().threads[id]?.items.at(-1);
  assert.ok(plain?.kind === "you" && !("attachments" in plain));
});

// Secrets in attachments (the owner's decision of 2026-12-19): the engine's SecretScanner reads text files first.

const config: Attachment = { draft: DRAFT, id: "config-1a2b3c4d.yaml", name: "config.yaml", size: 64, kind: "file" };
const aws: SecretFinding = { file: config.id, kind: "aws_access_key", confidence: "high", line: 2 };
const password: SecretFinding = { file: notes.id, kind: "credential_assignment", confidence: "medium", line: 1204 };

test("only text and code files are read for passwords and keys, and an older engine takes no text files", () => {
  for (const name of ["notes.md", "App.tsx", "config.yaml", "icon.svg", "dump.sql"]) assert.equal(isScanned(name), true, name);
  for (const name of ["shot.png", "spec.pdf", "photo.jpeg", "noext"]) assert.equal(isScanned(name), false, name);
  assert.equal(textOff("engine"), WORDS.unscanned);
  assert.equal(textOff("available"), null);
  assert.equal(textOff(undefined), null);
  // An engine that doesn't read them: a text file is refused with why; pictures and PDFs still attach.
  assert.equal(refusal([], { name: "notes.md", size: 10 }, WORDS.unscanned), WORDS.unscanned);
  assert.equal(refusal([], { name: "shot.png", size: 10 }, WORDS.unscanned), null);
  assert.equal(refusal([], { name: "spec.pdf", size: 10 }, WORDS.unscanned), null);
  assert.equal(admit(EMPTY_ATTACHMENTS, { name: "notes.md", size: 10 }, WORDS.unscanned), WORDS.unscanned);
});

test("the scanner's findings wait by file until the person removes the file or sends it anyway", () => {
  const box: AttachmentsState = { items: [shot(), config, notes], pending: [], problem: null };
  assert.deepEqual(toCheck(box).map((item) => item.id), [config.id, notes.id]);
  // A finding for a file no longer in the box is dropped; none at all clears the wait.
  const held = found(box, [aws, password, { ...aws, file: "gone-1a2b3c4d.md" }]);
  assert.equal(waiting(held), true);
  assert.deepEqual(Object.keys(held.secrets ?? {}), [config.id, notes.id]);
  assert.equal(waiting(found(held, [])), false);

  // Send anyway: that file only. It isn't read again and goes marked; the other still waits.
  const one = approved(held, config.id);
  assert.deepEqual(Object.keys(one.secrets ?? {}), [notes.id]);
  assert.deepEqual(toCheck(one).map((item) => item.id), [notes.id]);
  assert.deepEqual(refsOf(one.items), [{ draft: DRAFT, id: shot().id }, { draft: DRAFT, id: config.id, approved: true }, { draft: DRAFT, id: notes.id }]);
  // Remove: the file and its findings go.
  const done = removed(one, notes.id);
  assert.equal(waiting(done), false);
  assert.deepEqual(done.items.map((item) => item.id), [shot().id, config.id]);
});

test("a finding is said as its kind and line, high ones as findings and medium ones as a maybe, never the value", () => {
  const box = found({ items: [config, notes], pending: [], problem: null }, [aws, { ...aws, kind: "private_key", line: 9 }, password]);
  assert.deepEqual(secretRows(box), [
    { id: config.id, name: "config.yaml", high: true, sentence: "Looks like it holds an AWS key on line 2 and a private key on line 9." },
    { id: notes.id, name: "notes.md", high: false, sentence: "May hold a password or key on line 1,204." },
  ]);
  assert.equal(secretName("github_token"), "a GitHub token");
  assert.equal(secretName("something_new"), "a password or key");
  assert.deepEqual(secretRows(EMPTY_ATTACHMENTS), []);
});

test("sent anyway survives a saved request, so a later lane's start sends it the same way", () => {
  assert.deepEqual(savedAttachments([{ ...config, approved: true }, notes, { ...shot(), approved: "yes" }]), [{ ...config, approved: true }, notes, shot()]);
});

test("a file sent anyway goes to the engine marked, on a start and on a steer", async () => {
  const calls: unknown[][] = [];
  const store = createStore(ports(calls));
  store.useLocally();
  const id = await store.startRequest(project, "Use the config", "auto", true, undefined, [{ ...config, approved: true }]);
  const thread = store.get().requests[id]!.lanes[0]!.threadId;
  assert.deepEqual(calls.at(-1), ["start", thread, [{ draft: DRAFT, id: config.id, approved: true }]]);
  assert.equal(await store.steer(thread, "And these notes", [{ ...notes, approved: true }]), true);
  assert.deepEqual(calls.at(-1), ["steer", thread, "And these notes", [{ draft: DRAFT, id: notes.id, approved: true }]]);
});

test("the composer reads text files before sending and offers Remove and Send anyway for each file found", () => {
  const composer = readFileSync(new URL("../src/ui/Composer.tsx", import.meta.url), "utf8");
  assert.match(composer, /await attachments\.check\(\)/u);
  assert.match(composer, /<SecretFindings /u);
  const view = readFileSync(new URL("../src/ui/Attachments.tsx", import.meta.url), "utf8");
  assert.match(view, /secretRows\(state\)/u);
  assert.match(view, />Remove</u);
  assert.match(view, />Send anyway</u);
  // Both composers say why text files can't go to an engine that doesn't read them.
  for (const file of ["NewRequest.tsx", "ThreadView.tsx"]) {
    assert.match(readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8"), /text: textOff\(/u, file);
  }
});
