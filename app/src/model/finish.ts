// What becomes of a request once its agents are done: their work is put together in one copy, checked there, and either
// ready or waiting for the person with a reason. An agent that stopped isn't a task that works, so each of these is said
// on its own. One agent may be added on the way (the final pass): it settles what several of them changed at the same
// place, fixes what the checks find, and tries what the plan says to try. finishedAppStore.ts moves it along; what is
// here only reads. Pure.

import type { Environment } from "./environment.ts";
import { lastWords } from "./oneChange.ts";
import { neverBegan, reviewable, writers } from "./publication.ts";
import { delivered } from "./pushOnly.ts";
import { contenders, racing } from "./race.ts";
import { isFinalPass, laneStage, setAside, upstreamThreads, type Lane, type Request } from "./request.ts";
import { requestTasks } from "./requestTasks.ts";
import type { ChatItem } from "./thread.ts";

export type FinishPhase =
  /** Their work is being put together. */
  | "joining"
  /** The final pass settles what they changed at the same place. */
  | "settling"
  /** The app starts, and the project's checks and its page are looked at. */
  | "checking"
  /** The final pass fixes what the checks found. */
  | "fixing"
  /** The final pass tries what the plan says should work across the tasks. */
  | "trying"
  | "ready" | "needsYou" | "failed" | "stopped";

export type CheckRole = "typecheck" | "test" | "build" | "lint";
export interface FinishCheck {
  name: string;
  role: CheckRole | null;
  state: "running" | "passed" | "failed" | "notRun";
  seconds?: number;
  /** Its last lines, cleaned by the engine. */
  lines?: string[];
}
/** What the app's page showed when Vix Code opened it: whether there is anything on it, and its console's errors. */
export interface FinishPage { opened: boolean; blank: boolean; errors: string[] }

export interface Finish {
  /** What the app's server goes by, where a lane has its thread's id. */
  app: string;
  phase: FinishPhase;
  /** The agents' work it was made of: another once one of them goes on, or something is taken back. */
  of: string;
  /** The same without the final pass's part, and how often the person wrote to that: tries are counted for each. */
  base: string;
  told: number;
  /** How often the final pass was sent for it. */
  rounds: number;
  /** The final pass that was sent for it. */
  by?: string;
  /** What the plan says to try was tried. */
  tried?: true;
  /** An agent just finished, so what the checks find is sent to the final pass without asking. */
  mend?: true;
  /** Whether there is an app to start; absent until that is known. */
  server?: boolean;
  /** Its server answered, or didn't. */
  started?: boolean;
  /** The project's checks; null when this engine or the request's mode leaves them out. */
  checks: FinishCheck[] | null;
  /** They all ended. */
  checked: boolean;
  /** Absent until it was looked at; null when it couldn't be. */
  page?: FinishPage | null;
  /** Files several agents changed at the same place, and those Vix Code put together by itself. */
  overlaps?: string[];
  kept?: string[];
  /** Why it waits for the person, or didn't work. */
  why?: string;
  lines?: string[];
}

/** How often the final pass is sent for one version of the person's request. */
export const ROUNDS = 2;
/** The engine puts at most this many copies together. */
export const LANES = 9;

type Making = "joining" | "checking";
type Passing = "settling" | "fixing" | "trying";
/** Vix Code itself is at it: no agent works. */
export const making = (finish: Finish | undefined): finish is Finish & { phase: Making } => finish?.phase === "joining" || finish?.phase === "checking";
/** The final pass is at it. */
export const passing = (finish: Finish | undefined): finish is Finish & { phase: Passing } =>
  finish?.phase === "settling" || finish?.phase === "fixing" || finish?.phase === "trying";

/** The request's own agents. */
export const builders = (request: Pick<Request, "lanes">): Lane[] => request.lanes.filter((lane) => !isFinalPass(lane));

const about = ({ threadId, thread }: Lane) =>
  [threadId, thread?.items.findLast((item) => item.kind === "you")?.id, thread?.task?.files, thread?.task?.added, thread?.task?.removed].join(":");
export const version = (request: Request): string => writers(request).map(about).join(" ");
export const base = (request: Request): string => writers(request).filter((lane) => !isFinalPass(lane)).map(about).join(" ");
/** The person's own messages to the final pass: its first is what it was sent for. */
export const told = (request: Request): number => request.lanes.filter(isFinalPass)
  .reduce((n, lane) => n + (lane.thread?.items.filter((item, index) => index > 0 && item.kind === "you" && !item.from).length ?? 0), 0);

/** The final pass that has the agents' work in its copy as it is now. */
export const passInHand = (request: Request): Lane | undefined =>
  request.lanes.findLast((lane) => isFinalPass(lane) && !setAside(lane) && lane.holds === base(request));

/** Finished work that is in no single copy: more than one agent changed something. */
export const together = (request: Request): boolean => reviewable(request) && !racing(request) && writers(request).length > 1;

/** The finish as it counts now: one of other work is history, except while the final pass changes that work. */
export function finishOf(request: Request): Finish | undefined {
  const { finish } = request;
  return finish && (passing(finish) || finish.of === version(request)) ? finish : undefined;
}

/** What was looked at on the app itself, in the order it is said: that it starts, the project's checks, its page. */
export interface Verdict { id: string; label: string; state: "waiting" | FinishCheck["state"]; detail?: string; seconds?: number; lines?: string[] }

const ROLE: Record<CheckRole, string> = { typecheck: "Type check", test: "Tests", build: "Build", lint: "Lint" };
/** What broken pages say is long; a person needs the first line of each. */
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export function verdicts(finish: Finish, env?: Pick<Environment, "state" | "lines" | "step">): Verdict[] {
  const list: Verdict[] = [];
  const ended = !making(finish);
  if (finish.server) {
    const state = finish.started === undefined ? (ended ? "notRun" : "running") : finish.started ? "passed" : "failed";
    list.push({ id: "app", label: "App starts", state, ...(state === "running" && env?.step ? { detail: "Installing packages" } : {}),
      ...(state === "failed" && finish.lines?.length ? { lines: finish.lines } : {}) });
  } else if (finish.started === false) {
    // With nothing to start, what failed is what comes before the checks: the project's setup, or its packages.
    const packages = finish.lines?.[0]?.includes("packages");
    list.push({ id: packages ? "packages" : "setup", label: packages ? "Packages install" : "Setup", state: "failed", ...(finish.lines?.length ? { lines: finish.lines } : {}) });
  }
  for (const [index, check] of (finish.checks ?? []).entries()) {
    list.push({ id: `check:${index}`, label: check.role ? ROLE[check.role] : check.name, state: ended && check.state === "running" ? "notRun" : check.state,
      ...(check.role ? { detail: check.name } : {}), ...(check.seconds !== undefined ? { seconds: check.seconds } : {}), ...(check.lines?.length ? { lines: check.lines } : {}) });
  }
  if (finish.server) {
    const { page } = finish;
    // An app may have no page at its address, such as one that only answers requests: that, and the icon every browser asks
    // for, isn't an error (src-tauri/src/browser_check.js has the words).
    const none = page?.errors.includes("/ was answered with 404");
    const errors = page?.errors.filter((line) => !none || !/^\/(favicon\.ico)? (was answered with 404|didn't load)$/.test(line)) ?? [];
    const blank = page?.blank && !none;
    const state = page === undefined ? (ended || finish.started === false ? "notRun" : finish.started ? "running" : "waiting")
      : !page || !page.opened ? "notRun" : blank || errors.length ? "failed" : none ? "notRun" : "passed";
    const detail = !page?.opened ? "" : blank ? "Nothing on it" : errors.length ? plural(errors.length, "error") : none ? "No page at /" : "";
    list.push({ id: "page", label: "Page opens", state, ...(detail ? { detail } : {}), ...(errors.length ? { lines: errors } : {}) });
  }
  return list;
}

/** Whether packages didn't install because of what the work asks for: one that doesn't exist, or versions that don't go
 *  together. An agent can put that right; no network, no room or no permission it can't. In npm's, pnpm's, Yarn's and
 *  Bun's words. */
export const wrongPackages = (lines: readonly string[] | undefined): boolean =>
  !!lines?.some((line) => /\b(E404|ETARGET|ERESOLVE|EJSONPARSE|EINVALIDPACKAGENAME|EINVALIDTAGNAME|EUNSUPPORTEDPROTOCOL|ERR_PNPM_(NO_MATCHING_VERSION|FETCH_404|OUTDATED_LOCKFILE)|YN00(35|82))\b|Couldn.t find (package|any versions)|failed to resolve$/.test(line));

const and = new Intl.ListFormat("en", { type: "conjunction" });
const the = ({ id, label }: Verdict) => (id === "app" ? "the app" : id === "page" ? "its page" : label === "Tests" ? "the tests" : `the ${label[0]!.toLowerCase()}${label.slice(1)}`);
const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** What went wrong, as a sentence without its end: "the tests failed and its page has 2 errors". */
export function failures(list: readonly Verdict[]): string {
  const failed = list.filter(({ state }) => state === "failed");
  const checks = failed.filter(({ id }) => id.startsWith("check:"));
  const parts = [
    ...failed.flatMap(({ id }) => (id === "app" ? ["the app didn’t start"] : id === "packages" ? ["the project’s packages didn’t install"] : id === "setup" ? ["the project’s setup failed"] : [])),
    ...(checks.length ? [`${and.format(checks.map(the))} failed`] : []),
    ...failed.flatMap(({ id, detail }) => (id !== "page" ? [] : detail === "Nothing on it" ? ["its page is blank"] : [`its page has ${detail}`])),
  ];
  return and.format(parts);
}

/** How many tasks the request was split into, with its verb, and which of them were stopped before they began: those aren't
 *  part of what was done. A task with several agents is done when they are. */
function said(request: Request): { all: string; left: string[] } {
  const tasks = requestTasks(request);
  const missing = request.race ? [] : tasks.filter((task) => task.lanes.some(neverBegan));
  const done = tasks.length - missing.length;
  const names = missing.flatMap((task) => (task.lanes.every(neverBegan) ? [task.title] : task.lanes.filter(neverBegan).map(({ name }) => name)));
  return {
    all: racing(request) || tasks.length === 1 ? "Everyone’s work is" : missing.length ? `${done} of ${tasks.length} tasks ${done === 1 ? "is" : "are"}`
      : tasks.length === 2 ? "Both tasks are" : `All ${tasks.length} tasks are`,
    left: names.length ? [`${and.format(names)} ${names.length === 1 ? "was stopped before it" : "were stopped before they"} began.`] : [],
  };
}

/** What the plan says to try once everyone's work is in one app. */
export const triesOf = ({ proposal }: Pick<Request, "proposal">): string[] => (proposal?.status === "planned" ? proposal.tries ?? [] : []);

const TRY = "Try the tasks together.";
/** What the final pass says of the things it tried; `words`: all it said. With none of the three, its words can't be read that way. */
interface Tried { works: string[]; broken: string[]; not: string[]; words: string }

/** Read from the last words of the turn it tried them in: a later turn, such as a fix, is about something else. Null when it
 *  didn't try or didn't finish, and once the person asked for more. */
export function tried(request: Request): Tried | null {
  const passes = request.lanes.filter((lane) => isFinalPass(lane) && !setAside(lane));
  const at = passes.findLastIndex(({ thread }) => thread?.items.some(isTry));
  const items = passes[at]?.thread?.items ?? [];
  const since = items.slice(items.findLastIndex(isTry) + 1);
  if (!request.finish?.tried || at < 0 || since.some((item) => item.kind === "you" && !item.from) || passes.slice(at + 1).some(({ asked }) => asked)) return null;
  const next = since.findIndex(({ kind }) => kind === "you");
  const last = (next < 0 ? since : since.slice(0, next)).findLast((item) => item.kind === "agent" && item.text.trim());
  if (last?.kind !== "agent") return null;
  const lines = last.text.split("\n").flatMap((line) => {
    const [, how, what] = /^(works|doesn['’]t work|not tried):\s*(.+)$/i.exec(line.replace(/\*\*|`/g, "").replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim()) ?? [];
    return how && what ? [{ how: how[0]!.toLowerCase(), what: what.length > 200 ? what.slice(0, 199).trimEnd() + "…" : what.replace(/\.$/, "") }] : [];
  });
  const of = (letter: string) => lines.filter(({ how }) => how === letter).map(({ what }) => what);
  const [works, broken, not] = [of("w"), of("d"), of("n")];
  // One it says nothing of isn't passed over: then all of its words are shown.
  const whole = broken.length > 0 || lines.length >= triesOf(request).length;
  return { works: whole ? works : [], broken, not: whole ? not : [], words: last.text.trim() };
}
const isTry = (item: ChatItem) => item.kind === "you" && item.text.startsWith(TRY);
const listed = (all: readonly string[]) => all.slice(0, 8).join("; ");

/** Why finished work isn't ready although every check passed. */
export function broken(request: Request): string | null {
  const list = tried(request)?.broken ?? [];
  return list.length ? `${list.length === 1 ? "This doesn’t" : "These don’t"} work yet: ${listed(list)}.` : null;
}

export interface Report {
  tone: "ready" | "needsYou" | "failed" | "done";
  /** The few words it starts with, and what is true of the work. */
  lead: string;
  words: string;
  /** The final pass's own words (`passSays`) say why it couldn't, or what it tried: they're shown, not folded away. */
  passWords?: true;
}

/** What it said when it tried the tasks, unless something failed since: then what it said last. */
export function passSays(request: Request): string {
  const words = request.finish && !verdicts(request.finish).some(({ state }) => state === "failed") ? tried(request)?.words : undefined;
  return words ?? lastWords(request, request.finish?.by);
}

/** Vix Code's last words on finished work, from what really ran. */
export function report(request: Request): Report {
  const finish = finishOf(request);
  const { all, left } = said(request);
  if (!finish) {
    const made = writers(request).length;
    const why = !made ? "No files were changed." : made === 1 ? "Only one agent changed files, so there was nothing to put together. Vix Code ran no checks."
      : isOver(request) ? "It wasn’t checked together."
      : request.mode === "alwaysAsk" ? "Nothing was checked together: this request asks before every command. Try it puts the work together and starts the app." : "It wasn’t checked together yet.";
    return { tone: "done", lead: `${all} done.`, words: [...left, why].join(" ") };
  }
  const list = verdicts(finish);
  if (finish.phase === "needsYou") return { tone: "needsYou", lead: "It needs you.", words: finish.why ?? "", ...(finish.by && (finish.rounds || broken(request)) ? { passWords: true as const } : {}) };
  if (finish.phase === "failed") return { tone: "failed", lead: "It couldn’t be checked.", words: finish.why ?? "" };
  if (finish.phase === "stopped") return { tone: "done", lead: "Stopped.", words: [`${all} done, but not checked together.`, ...left].join(" ") };
  const passed = list.filter(({ state, id }) => state === "passed" && id !== "app" && id !== "page");
  const skipped = list.filter(({ state, id }) => state === "notRun" && id !== "app" && id !== "page");
  const sentences = [`${all} in one ${finish.server ? "app" : "place"}.`, ...left];
  if (passed.length) sentences.push(`${cap(and.format(passed.map(the)))} passed.`);
  if (skipped.length) sentences.push(`${cap(and.format(skipped.map(the)))} ${skipped.length === 1 && skipped[0]!.label !== "Tests" ? "wasn’t" : "weren’t"} run.`);
  if (finish.checks === null) sentences.push("The project’s checks weren’t run.");
  else if (!finish.checks.length) sentences.push("Vix Code found no checks it can run here, so nothing was tested.");
  const page = list.find(({ id }) => id === "page");
  const none = page?.state === "notRun" && !!page.detail;
  if (page?.state === "notRun") sentences.push(none ? "It runs, but has no page at /." : "Its page wasn’t looked at.");
  // It was stopped while it tried the tasks.
  if (finish.why) sentences.push(finish.why);
  const tries = tried(request);
  if (tries?.works.length) sentences.push(tries.works.length === 1 ? "The final pass tried one thing, and it works." : `The final pass tried ${tries.works.length} things, and they work.`);
  if (tries?.not.length) sentences.push(`Not tried: ${listed(tries.not)}.`);
  const free = !!tries && !tries.works.length && !tries.not.length;
  if (free) sentences.push("The final pass tried the tasks together. This is what it says:");
  return { tone: "ready", lead: finish.server && !none ? "It’s ready to try." : "It’s ready.", words: sentences.join(" "), ...(free ? { passWords: true as const } : {}) };
}

// MARK: - What the final pass is told

const LINES = 40;
const ROOM = 6_000;

const PASS = "The agents of this request each worked in a copy of their own. Your copy has all of their work together.";
const END = "Change as little as you can, keep what every one of them made, and don’t start anything new. Say in a few lines what you did.";

/** `Settle …`: the engine adds the files, what is marked in them and whose it is. */
export function settleBrief(files: readonly string[], tries: readonly string[] = []): string {
  return [`Settle where the agents’ changes meet.`, PASS,
    `Several of them changed the same places in ${and.format(files.slice(0, 8))}${files.length > 8 ? " and others" : ""}. Each such place is marked. Make both sides work together: usually both belong there, one after the other or as one. When they define the same thing in two ways, keep one definition that serves every page that uses it, and check those pages.`,
    "If two of them want opposite things and the request doesn’t say which is right, don’t choose: leave that place marked, and end with the question for the person, with both options.",
    ...tryLines(tries), END].join("\n\n");
}

/** What the checks found, with their own last lines. */
export function fixBrief(list: readonly Verdict[]): string {
  const found = list.filter(({ state }) => state === "failed").map(({ label, detail, id, lines }) => {
    const head = id === "app" ? "The app doesn’t start." : id === "packages" ? "The project’s packages don’t install." : id === "setup" ? "The project’s setup fails." : id === "page" ? (detail === "Nothing on it" ? "The app’s page is blank." : "The app’s page has errors.") : `${label} failed${detail && detail !== label ? ` (${detail})` : ""}.`;
    return lines?.length ? `${head}\n\`\`\`\n${lines.slice(-LINES).join("\n")}\n\`\`\`` : head;
  });
  let words = found.join("\n\n");
  if (words.length > ROOM) words = words.slice(0, ROOM) + "\n```\n(shortened)";
  return ["Fix what the checks found.", PASS, `Vix Code checked it like that, and this is what it found:\n\n${words}`,
    "Find why, fix it here, and run what failed again before you finish. Something that already failed before this request isn’t yours to fix: say so and leave it.", END].join("\n\n");
}

const tryLines = (tries: readonly string[]) => (tries.length
  ? [`Then try these in the app, the way a person would, in Vix Code’s browser:\n${tries.map((each) => `- ${each}`).join("\n")}\nFix what doesn’t work.`] : []);

/** What the plan says should work once everyone's work is in one app. */
export function tryBrief(tries: readonly string[]): string {
  return [TRY, PASS, "Vix Code already checked it like that, and nothing failed.", ...tryLines(tries), END,
    "Then end with one line for each thing you were to try, as it is now, and nothing after them. Each line starts with exactly one of these:\nWorks: the thing\nDoesn’t work: the thing, and what happens instead\nNot tried: the thing, and why"].join("\n\n");
}

/** The person's reply to finished work, for one agent that goes on with all of it. */
export const goOnBrief = (words: string): string => [`The person read the finished work and says:\n\n${words}`, PASS,
  "Do what they ask, in this copy, and keep what the agents made unless they ask otherwise. If it’s a question, answer it and change nothing."].join("\n\n");

/** The final pass's agent, after everyone whose work it has. It runs on what the last of them ran on. */
export function finalPass(request: Request, brief: string, threadId: string, after = writers(request)): Lane {
  const like = after.at(-1);
  const before = request.lanes.filter(isFinalPass).length;
  return {
    ...(like?.agent ? { agent: like.agent } : {}), ...(like?.model ? { model: like.model } : {}), ...(like?.options ? { options: like.options } : {}),
    id: before ? `final-${before + 1}` : "final", threadId, name: before ? `Final pass ${before + 1}` : "Final pass", responsibility: "integrate", writes: true, brief,
    dependsOn: after.map(({ name }) => name), dependsOnLaneIds: after.map(({ id }) => id), areas: [], started: false, thread: null, holds: base({ ...request, lanes: after }),
  };
}

/** Its pull request is out, or on its way: no agent joins it any more. */
export const isOut = (request: Pick<Request, "publication">): boolean => !!delivered(request.publication) || request.publication?.status === "publishing";

/** Published, on its way there, or put away: nothing more is made of its work. */
export const isOver = (request: Pick<Request, "publication" | "archived">): boolean => !!request.archived || isOut(request);

/** Who a reply goes to by itself. While they work, every agent. Once everyone is done, one agent that has all of their
 *  work: the final pass, or a new one (null). Six agents that each change it in their own copy only make it overlap again. */
export function replyTo(request: Request, adds: boolean): Lane | null | "all" {
  if (isOut(request)) return "all";
  const pass = passInHand(request);
  if (pass && contenders(request).every((lane) => lane === pass || ["review", "done"].includes(laneStage(lane, request.lanes)))) return pass;
  return together(request) && adds && passFits(request) ? null : "all";
}

/** An agent that only reads can't start on work that overlaps, and can't settle it either: a final pass does, and it
 *  starts after that. Null when there is nothing to settle that way, or it was and what is left is the person's. */
export function settleFirst(request: Request, reader: Lane, files: readonly string[], newID: () => string): Request | null {
  const upstream = new Set(upstreamThreads(request, reader));
  const after = writers(request).filter(({ threadId }) => upstream.has(threadId));
  if (reader.writes || after.length < 2 || after.some(isFinalPass)) return null;
  const holds = base({ ...request, lanes: after });
  const there = request.lanes.find((lane) => isFinalPass(lane) && !setAside(lane) && lane.holds === holds);
  if (!there && !passFits(request)) return null;
  const pass = there ?? finalPass(request, settleBrief(files), newID(), after);
  const lanes = request.lanes.map((lane) => (lane.id === reader.id ? { ...lane, started: false, thread: null, dependsOn: [pass.name], dependsOnLaneIds: [pass.id] } : lane));
  return { ...request, lanes: there ? lanes : [...lanes, pass] };
}

/** Whether another agent still fits (`LANES`). */
export const passFits = (request: Request): boolean => contenders(request).length < LANES;

// MARK: - Kept with the request

const PHASES: ReadonlySet<string> = new Set<FinishPhase>(["joining", "settling", "checking", "fixing", "trying", "ready", "needsYou", "failed", "stopped"]);
const ROLES: ReadonlySet<string> = new Set(Object.keys(ROLE));
const STATES: ReadonlySet<string> = new Set(["running", "passed", "failed", "notRun"]);
const row = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);
const words = (value: unknown, most: number) => (typeof value === "string" ? value.slice(0, most) : "");
const strings = (value: unknown, count: number, most: number) => (Array.isArray(value) ? value.filter((each): each is string => typeof each === "string").slice(-count).map((each) => each.slice(0, most)) : []);

/** The engine's `request.checks`, checked. */
export function parseChecks(value: unknown): FinishCheck[] {
  return (Array.isArray(value) ? value : []).slice(0, 12).flatMap((each): FinishCheck[] => {
    const check = row(each);
    const name = words(check?.name, 200).trim();
    if (!check || !name || !STATES.has(String(check.state))) return [];
    const lines = strings(check.lines, LINES, 400);
    return [{ name, role: ROLES.has(String(check.role)) ? check.role as CheckRole : null, state: check.state as FinishCheck["state"],
      ...(typeof check.seconds === "number" && Number.isFinite(check.seconds) && check.seconds >= 0 ? { seconds: check.seconds } : {}), ...(lines.length ? { lines } : {}) }];
  });
}

export function parsePage(value: unknown): FinishPage | null {
  const page = row(value);
  return page && typeof page.opened === "boolean" ? { opened: page.opened, blank: page.blank === true, errors: strings(page.errors, 5, 300) } : null;
}

/** What Diagnostics keeps of a step (src-tauri/src/diagnostics.rs refuses anything else): no words, names or paths. */
export function finishStep(finish: Finish, port?: number) {
  const list = verdicts(finish);
  const of = (state: Verdict["state"]) => list.filter((each) => each.state === state).length;
  return {
    app: finish.app, phase: finish.phase, rounds: finish.rounds, overlaps: finish.overlaps?.length ?? 0, kept: finish.kept?.length ?? 0,
    passed: of("passed"), failed: of("failed"), notRun: of("notRun"), ...(finish.server && port ? { port } : {}), ...(finish.started === undefined ? {} : { answered: finish.started }),
  };
}
export type FinishStep = ReturnType<typeof finishStep>;

/** What didn't end when Vix Code or its engine closed won't: it stopped. The work itself is untouched. */
export const rested = (finish: Finish): Finish => (making(finish) || passing(finish) ? { ...finish, phase: "stopped", mend: undefined } : finish);

export function savedFinish(value: unknown): Finish | undefined {
  const raw = row(value);
  if (!raw || typeof raw.app !== "string" || !raw.app || typeof raw.of !== "string" || !PHASES.has(String(raw.phase))) return undefined;
  const why = words(raw.why, 1_000), by = words(raw.by, 64), lines = strings(raw.lines, LINES, 400), overlaps = strings(raw.overlaps, 50, 1_000), kept = strings(raw.kept, 50, 1_000);
  const count = (each: unknown) => (typeof each === "number" && Number.isInteger(each) && each >= 0 ? each : 0);
  return rested({
    app: raw.app.slice(0, 64), phase: raw.phase as FinishPhase, of: raw.of.slice(0, 4_000), base: words(raw.base, 4_000), told: count(raw.told), rounds: count(raw.rounds),
    checks: Array.isArray(raw.checks) ? parseChecks(raw.checks) : null, checked: raw.checked === true,
    ...(by ? { by } : {}), ...(raw.tried === true ? { tried: true } : {}), ...(typeof raw.server === "boolean" ? { server: raw.server } : {}),
    ...(typeof raw.started === "boolean" ? { started: raw.started } : {}), ...(raw.page === null ? { page: null } : raw.page ? { page: parsePage(raw.page) } : {}),
    ...(overlaps.length ? { overlaps } : {}), ...(kept.length ? { kept } : {}), ...(why ? { why } : {}), ...(lines.length ? { lines } : {}),
  });
}

