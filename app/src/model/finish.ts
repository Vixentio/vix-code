// What becomes of a request once its agents are done: their work is put together in one copy, checked there, and either
// ready or waiting for the person with a reason. An agent that stopped isn't a task that works, so each of these is said
// on its own. One agent may be added on the way (the final pass): it settles what several of them changed at the same
// place, fixes what the checks find, and tries what the plan says to try. finishedAppStore.ts moves it along; what is
// here only reads. Pure.

import { coordinatorActive } from "./coordinator.ts";
import { aloneAt, askedAt, exchangeNow, lanesNow } from "./exchange.ts";
import { failKind, type Environment, type FailKind } from "./environment.ts";
import { lastWords } from "./oneChange.ts";
import { heldBy, reviewWords } from "./findings.ts";
import { neverBegan, reviewable, writers } from "./publication.ts";
import { delivered } from "./pushOnly.ts";
import { contenders, raced, racing } from "./race.ts";
import { cutShort, isFailedOrStopped, isFinalPass, laneStage, setAside, summariseRequest, upstreamThreads, type Lane, type Request } from "./request.ts";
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
  /** Why it failed or didn't run, when the engine says. */
  kind?: FailKind;
  seconds?: number;
  /** Its last lines, cleaned by the engine. */
  lines?: string[];
}
/** What the app's page showed when Vix Code opened it: whether there is anything on it, its console's errors, and how its
 *  pages fit a phone, when that was measured. */
export interface FinishPage { opened: boolean; blank: boolean; errors: string[]; phone?: PhoneFit }
/** `wide`: the pages that scroll sideways at a phone's width, by how many points, and the element that reaches out furthest. */
export interface PhoneFit { pages: number; wide: { page: string; by: number; widest: string }[] }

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
  /** Why it didn't, when the engine says. */
  kind?: FailKind;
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
  /** The app was made again for a look at it, and the person's newest message had changed nothing: it is the work of an
   *  earlier one, so nothing is said of it under the newest (model/exchange.ts). */
  quiet?: true;
}

/** How often the final pass is sent for one version of the person's request. */
export const ROUNDS = 2;
/** The engine puts at most this many copies together. */
export const LANES = 32;

type Making = "joining" | "checking";
type Passing = "settling" | "fixing" | "trying";
/** Vix Code itself is at it: no agent works. */
export const making = (finish: Finish | undefined): finish is Finish & { phase: Making } => finish?.phase === "joining" || finish?.phase === "checking";
/** Whether Stop all has something to stop: an agent at work or still to begin, or the app that is made of their work. */
export function stoppable(request: Request): boolean {
  if (request.phase !== "active") return false;
  const { running, needsYou, waiting, ready } = summariseRequest(request).counts;
  return running + needsYou + waiting + ready > 0 || making(request.finish);
}
/** The final pass is at it. */
export const passing = (finish: Finish | undefined): finish is Finish & { phase: Passing } =>
  finish?.phase === "settling" || finish?.phase === "fixing" || finish?.phase === "trying";

/** How long the name of a version gets with `LANES` agents in it, with room to spare. */
export const VERSION_ROOM = 12_000;
/** The request's own agents. */
export const builders = (request: Pick<Request, "lanes">): Lane[] => request.lanes.filter((lane) => !isFinalPass(lane) && !lane.rechecks);

const about = ({ threadId, thread }: Lane) =>
  [threadId, thread?.items.findLast((item) => item.kind === "you")?.id, thread?.task?.files, thread?.task?.added, thread?.task?.removed].join(":");
export const version = (request: Request): string => writers(request).map(about).join(" ");
export function base(request: Request): string {
  const alone = aloneAt(request);
  return writers(request).filter((lane) => !isFinalPass(lane) && lane !== alone).map(about).join(" ");
}
/** The person's own messages to the final pass, or to the one agent that takes its place: its first is what it was sent for. */
export function told(request: Request): number {
  const alone = aloneAt(request), from = askedAt(request);
  return lanesNow(request).filter((lane) => isFinalPass(lane) || lane === alone).reduce((n, lane) => {
    const mine = (lane.thread?.items ?? []).filter((item) => item.kind === "you" && !item.from && (lane !== alone || (item.at ?? from) >= from));
    return n + Math.max(0, mine.length - 1);
  }, 0);
}

/** The agent that has everyone's work in its copy as it is now, and puts right what is found in it: this message's own
 *  final pass, or the one agent that works on it by itself. One that was sent for an earlier message is done. */
export const passInHand = (request: Request): Lane | undefined => aloneAt(request) ??
  request.lanes.findLast((lane) => isFinalPass(lane) && (lane.exchange ?? 0) === exchangeNow(request) && !setAside(lane) && lane.holds === base(request));

/** Finished work that is in no single copy: more than one agent changed something. */
export const together = (request: Request): boolean => reviewable(request) && !racing(request) && writers(request).length > 1;

/** The finish as it counts now: one of other work is history, except while the final pass changes that work. */
export function finishOf(request: Request): Finish | undefined {
  const { finish } = request;
  return finish && (passing(finish) || finish.of === version(request)) ? finish : undefined;
}

/** What was looked at on the app itself, in the order it is said: that it starts, the project's checks, its page. */
export interface Verdict { id: string; label: string; state: "waiting" | FinishCheck["state"] | "tooWide"; kind?: FailKind; detail?: string; seconds?: number; lines?: string[] }

const ROLE: Record<CheckRole, string> = { typecheck: "Type check", test: "Tests", build: "Build", lint: "Lint" };
/** What broken pages say is long; a person needs the first line of each. */
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

export function verdicts(finish: Finish, env?: Pick<Environment, "state" | "lines" | "step">): Verdict[] {
  const list: Verdict[] = [];
  const ended = !making(finish);
  const kind = finish.kind ? { kind: finish.kind } : {};
  if (finish.server) {
    const state = finish.started === undefined ? (ended ? "notRun" : "running") : finish.started ? "passed" : "failed";
    list.push({ id: "app", label: "App starts", state, ...(state === "running" && env?.step ? { detail: "Installing packages" } : {}),
      ...(state === "failed" ? kind : {}), ...(state === "failed" && finish.lines?.length ? { lines: finish.lines } : {}) });
  } else if (finish.started === false) {
    // With nothing to start, what failed is what comes before the checks: the project's setup, or its packages.
    const packages = finish.lines?.[0]?.includes("packages");
    list.push({ id: packages ? "packages" : "setup", label: packages ? "Packages install" : "Setup", state: "failed", ...kind, ...(finish.lines?.length ? { lines: finish.lines } : {}) });
  }
  for (const [index, check] of (finish.checks ?? []).entries()) {
    // The engine says "not run" both of a check whose turn hasn't come and of one that never ran: only the end tells.
    const state = ended ? (check.state === "running" ? "notRun" : check.state) : check.state === "notRun" && !check.lines?.length ? "waiting" : check.state;
    list.push({ id: `check:${index}`, label: check.role ? ROLE[check.role] : check.name, state,
      ...(check.kind ? { kind: check.kind } : {}), ...(check.role ? { detail: check.name } : {}), ...(check.seconds !== undefined ? { seconds: check.seconds } : {}), ...(check.lines?.length ? { lines: check.lines } : {}) });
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
    // Said, and given to a final pass that runs anyway; it holds nothing up. The page may have been like that before.
    if (page?.phone) list.push({ id: "phone", label: "Fits a phone", state: page.phone.wide.length ? "tooWide" : "passed", detail: page.phone.wide.map(({ page: at }) => at).join(", ") || plural(page.phone.pages, "page") });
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
export const cap = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The pages that scroll sideways: "/budget scrolls sideways by 193 points". */
const tooWide = ({ wide }: PhoneFit) => and.format(wide.slice(0, 4).map(({ page, by }) => `${page} scrolls sideways by ${plural(by, "point")}`)) + (wide.length > 4 ? `, like ${wide.length - 4} more` : "");

/** One of the project's own checks. That the app starts and its page opens is said in words of its own. */
export const isCheck = ({ id }: Verdict): boolean => id.startsWith("check:");

/** It didn't fail over the code, so no agent can put it right: the person does, or tries again. One that got no answer or took
 *  too long may be the code's: a port written into it, tests that wait for a key. */
export const outside = ({ kind }: Verdict): boolean => kind === "refused" || kind === "notStarted" || kind === "portTaken";
/** It ran, and was stopped before it said how it went, so nobody knows. One the others left no time for never began. */
export const cutOff = ({ state, kind, seconds }: Verdict): boolean => state === "notRun" && kind === "timedOut" && seconds !== undefined;
/** Why, in a sentence. */
function reason(verdict: Verdict): string {
  const what = cap(the(verdict)), its = verdict.label === "Tests" ? "their" : "its";
  switch (verdict.kind) {
    case "refused": return `${what} didn’t run, because ${its} command was refused.`;
    case "notStarted": return `${what} couldn’t start: ${its} program is missing, or can’t run on this computer.`;
    default: return `${what} couldn’t start, because another program uses ${its} port.`;
  }
}

/** What waits for the person after everything ended: what no agent can put right, then what still fails. `after`: how often
 *  one tried. */
export function unsolved(list: readonly Verdict[], after: string): string {
  const failed = list.filter(({ state }) => state === "failed");
  const code = failures(failed.filter((each) => !outside(each)));
  return [...failed.filter(outside).map(reason), ...(code ? [`${cap(code)}${after}.`] : [])].join(" ");
}

/** What went wrong, as a sentence without its end: "the tests failed and its page has 2 errors". */
export function failures(list: readonly Verdict[]): string {
  const failed = list.filter(({ state }) => state === "failed");
  const checks = failed.filter(isCheck);
  const parts = [
    ...failed.flatMap(({ id, kind }) => (id === "app" ? [kind === "noAnswer" ? "the app started but didn’t answer" : "the app didn’t start"] : id === "packages" ? ["the project’s packages didn’t install"] : id === "setup" ? ["the project’s setup failed"] : [])),
    ...(checks.length ? [`${and.format(checks.map(the))} failed`] : []),
    ...failed.flatMap(({ id, detail }) => (id !== "page" ? [] : detail === "Nothing on it" ? ["its page is blank"] : [`its page has ${detail}`])),
  ];
  return and.format(parts);
}

/** How many tasks the request was split into, with its verb, and which of them were stopped before they began or left out by
 *  the person: those aren't part of what was done. A task with several agents is done when they are. */
function said(request: Request): { all: string; left: string[]; halted: boolean } {
  const tasks = requestTasks(request);
  const out = (lane: Lane) => lane.leftOut === true, never = (lane: Lane) => !out(lane) && neverBegan(lane);
  // The person went on without waiting for these.
  const broke = (lane: Lane) => !out(lane) && !neverBegan(lane) && !cutShort(lane) && isFailedOrStopped(lane), failed = (lane: Lane) => broke(lane) && laneStage(lane, request.lanes) === "failed";
  const missing = request.race ? [] : tasks.filter((task) => task.lanes.some((lane) => lane.leftOut || neverBegan(lane) || broke(lane)));
  const done = tasks.length - missing.length;
  const names = missing.flatMap((task) => (task.lanes.every(never) ? [task.title] : task.lanes.filter(never).map(({ name }) => name)));
  const without = missing.flatMap((task) => task.lanes.filter(out).map(({ name }) => name));
  const failures = missing.flatMap((task) => task.lanes.filter(failed).map(({ name }) => name)), stops = missing.flatMap((task) => task.lanes.filter((lane) => broke(lane) && !failed(lane)).map(({ name }) => name));
  return {
    all: racing(request) || tasks.length === 1 ? "Everyone’s work is" : missing.length ? `${done} of ${tasks.length} tasks ${done === 1 ? "is" : "are"}`
      : tasks.length === 2 ? "Both tasks are" : `All ${tasks.length} tasks are`,
    left: [...(names.length ? [`${and.format(names)} ${names.length === 1 ? "was stopped before it" : "were stopped before they"} began.`] : []),
      ...(failures.length ? [`${and.format(failures)} failed.`] : []), ...(stops.length ? [`${and.format(stops)} ${stops.length === 1 ? "was stopped before it was" : "were stopped before they were"} done.`] : []),
      ...(without.length ? [`${and.format(without)} ${without.length === 1 ? "was" : "were"} left out.`] : [])],
    halted: !done && !failures.length && !without.length,
  };
}

/** What the person asked to have tried of everyone's work together: while the work went on (model/asides.ts), and with
 *  each message that had the open check go on. */
function askedToTry(request: Request): string[] {
  const from = Math.min(askedAt(request), ...(request.goesOn?.flatMap((on) => on.since ?? []) ?? []));
  const messages = [...(request.exchanges ?? []).filter((_, index) => askedAt(request, index) >= from), request];
  return [...(request.asides ?? []).filter(({ at }) => at >= from).flatMap(({ together }) => together ?? []),
    ...messages.flatMap(({ proposal }) => (proposal?.status === "one_agent" ? proposal.tries ?? [] : []))];
}

/** What to try once everyone's work is in one app: what the person asked for meanwhile, and what the plan says. When the
 *  person had its unfinished work go on, that plan. */
export function triesOf(request: Request): string[] {
  const since = new Set(request.goesOn?.flatMap((on) => on.since ?? []));
  const { proposal } = request.exchanges?.findLast((past, index) => since.has(askedAt(request, index)) && past.proposal?.status === "planned") ?? request;
  return [...new Set([...askedToTry(request), ...(proposal?.status === "planned" ? proposal.tries ?? [] : [])])];
}

const TRY = "Try the tasks together.";
/** What the final pass says of the things it tried; `words`: all it said. With none of the three, its words can't be read that way. */
interface Tried { works: string[]; broken: string[]; not: string[]; words: string }

/** Read from the last words of the turn it tried them in: a later turn, such as a fix, is about something else. Null when it
 *  didn't try or didn't finish, and once the person asked for more. */
export function tried(request: Request): Tried | null {
  const passes = lanesNow(request).filter((lane) => isFinalPass(lane) && !setAside(lane) && !cutShort(lane));
  const at = passes.findLastIndex(({ thread }) => thread?.items.some(isTry));
  const items = passes[at]?.thread?.items ?? [];
  const since = items.slice(items.findLastIndex(isTry) + 1);
  if (!request.finish?.tried || at < 0 || since.some((item) => item.kind === "you" && !item.from) || passes.slice(at + 1).some(({ asked }) => asked)) return null;
  const next = since.findIndex(({ kind }) => kind === "you");
  const last = (next < 0 ? since : since.slice(0, next)).findLast((item) => item.kind === "agent" && item.text.trim());
  if (last?.kind !== "agent") return null;
  const lines = last.text.split("\n").flatMap((line) => {
    const [, how, what] = /^(works|doesn['’]t work|not tried):\s*(.+)$/i.exec(line.replace(/\*\*|`/g, "").replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim()) ?? [];
    return how && what ? [{ how: untried(what) ? "n" : how[0]!.toLowerCase(), what: what.replace(/\.$/, "") }] : [];
  });
  const of = (letter: string) => lines.filter(({ how }) => how === letter).map(({ what }) => what);
  const [works, broken, not] = [of("w"), of("d"), of("n").map(short)];
  // One it says nothing of isn't passed over: then all of its words are shown.
  const whole = broken.length > 0 || lines.length >= triesOf(request).length;
  return { works: whole ? works : [], broken, not: whole ? not : [], words: last.text.trim() };
}
/** It says itself that it didn't look, and nothing else: that's no failure, and no success either. Anything it saw go wrong
 *  stays a failure, whatever else it left untried because of it. */
const untried = (what: string): boolean => UNTRIED.test(what) && !WENT_WRONG.test(what);
const UNTRIED = /^(?:[^.:;,]*(?:\bnot|n['’]t)(?: been)? (?:checked|verified|tested|tried)\. )?I (?:did not|didn['’]t|have not|haven['’]t) (?:check|try|test|verify|open|look)[^.]*\.?$|^[^.:;,]*(?:\bnot|n['’]t)(?: been)? (?:tested|tried)\.?$/i;
const WENT_WRONG = /\b(?:errors?|fail(?:s|ed|ing)?|broken?|crash\w*|blank|empty|missing|wrong|nothing|instead|stuck|lost|gone|disappear\w*|shows?|stays?|disabled|gr[ae]yed|unresponsive|hidden|covered|can(?:not|['’]t)|couldn['’]t|won['’]t|doesn['’]t)\b/i;
const isTry = (item: ChatItem) => item.kind === "you" && item.text.startsWith(TRY);
const listed = (all: readonly string[]) => all.slice(0, 8).join("; ");
const bullets = (all: readonly string[]) => all.slice(0, 8).map((each) => `\n• ${cap(each)}`).join("");
/** Two of them, or one that says why: a line for each. */
const several = (all: readonly string[]) => all.length > 1 || /[.;:]\s/.test(all[0]!);
const short = (what: string) => (what.length > 200 ? what.slice(0, 199).trimEnd() + "…" : what);
/** What wasn't tried comes last: one thing in the sentence, and a line for each when there are more or one says why. A line
 *  that says itself that it wasn't ("moving a visit was not clicked through") would say so twice. */
const notTried = (said: readonly string[], all = said.map((each) => each.replace(/,?\s+(?:was|were|is|are)(?:n[’']t| not)(?: (?:yet|actually|separately))? (?:clicked|tried|tested|checked|opened|run|done|looked|verified|exercised)[^,.;:]*$/i, "") || each)) => (several(all) ? `\nI didn’t try:${bullets(all)}` : ` I didn’t try: ${all[0]}.`);
const notWorking = (all: readonly string[]) => (all.length === 1 ? "This doesn’t work yet:" : "These don’t work yet:") + (several(all) ? `${bullets(all)}\n` : ` ${all[0]}. `);

/** Why finished work isn't ready although every check passed. */
export function broken(request: Request): string | null {
  const list = tried(request)?.broken ?? [];
  return list.length ? `${list.length === 1 ? "This doesn’t" : "These don’t"} work yet: ${listed(list.map(short))}.` : null;
}

/** As much of the reason as is kept (`savedFinish`). */
const WHY = 1_000;
/** Only what a review found keeps it from being ready: every check passed, and another go at them would change nothing. */
export const heldByReview = (view: Request): boolean => view.finish?.phase === "needsYou" && !!view.finish.why && view.finish.why.slice(0, WHY) === heldBy(view)?.slice(0, WHY);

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

/** What a review of the work found and what came of it; of one whose findings were never read, where its words are. */
function reviewed(request: Request): string[] {
  const words = reviewWords(request);
  if (words) return [words];
  const all = builders(request).filter((lane) => lane.responsibility === "review" && !lane.writes && !lane.leftOut && lastWords(request, lane.threadId)).map(({ name }) => name);
  return all.length ? [`Its review has notes: ${and.format(all)}, under “What each agent did”.`] : [];
}

/** Vix Code's last words on finished work, from what really ran. */
export function report(request: Request, ended = false): Report {
  const finish = finishOf(request);
  const { all, left, halted } = said(request);
  if (halted) return { tone: "done", lead: "Stopped before it was done.", words: writers(request).length ? "What was changed so far is kept." : "No files were changed." };
  const notes = reviewed(request);
  if (!finish) {
    const made = writers(request).length, cut = request.lanes.findLast(cutShort);
    const why = !made ? "No files were changed." : made === 1 ? "There was nothing to put together, and I ran no checks."
      : isOver(request) || (ended && !cut) ? "It wasn’t checked together."
      : cut ? `The last change ${cut.thread?.task?.status === "failed" ? "broke off" : "was stopped"} halfway, so ${ended ? "it wasn’t checked." : "it isn’t checked yet. Try it brings the app up to date and checks it."}`
      : request.mode === "alwaysAsk" ? "Nothing was checked together: this request asks before every command. Try it puts the work together and starts the app." : "It wasn’t checked together yet.";
    const held = heldBy(request), not = askedToTry(request), untried = not.length ? notTried(not) : "";
    if (held) return { tone: "needsYou", lead: "It needs you.", words: [held, ...notes].join(" ") + untried };
    return { tone: "done", lead: `${all} done.`, words: [...left, why, ...notes].join(" ") + untried };
  }
  const list = verdicts(finish);
  if (finish.phase === "needsYou") {
    const wrong = broken(request), tries = wrong && finish.why?.startsWith(wrong) ? tried(request) : null;
    // What it tried is told here once each thing has its line; else its own words are.
    if (tries && tries.works.length + tries.broken.length + tries.not.length >= triesOf(request).length) {
      const works = tries.works.length ? [`I tried ${tries.works.length === 1 ? "one other thing, and it works" : `${tries.works.length} other things, and they work`}.`] : [];
      return { tone: "needsYou", lead: "It needs you.", words: (notWorking(tries.broken) + [finish.why!.slice(wrong!.length).trim(), ...works, ...notes].filter(Boolean).join(" ")).trim() + (tries.not.length ? notTried(tries.not) : "") };
    }
    return { tone: "needsYou", lead: "It needs you.", words: [finish.why ?? "", ...notes].join(" ").trim(), ...(finish.by && (finish.rounds || wrong) ? { passWords: true as const } : {}) };
  }
  if (finish.phase === "failed") return { tone: "failed", lead: "It couldn’t be checked.", words: finish.why ?? "" };
  if (finish.phase === "stopped") return { tone: "done", lead: "Stopped.", words: [`${all} done, but not checked together.`, ...left, finish.why ?? "", ...notes].filter(Boolean).join(" ") };
  const checks = list.filter(isCheck);
  const passed = checks.filter(({ state }) => state === "passed");
  const unrun = checks.filter(({ state }) => state === "notRun");
  const late = unrun.filter(cutOff), skipped = unrun.filter((each) => !outside(each) && !cutOff(each));
  const sentences = [`${all} in one ${finish.server ? "app" : "place"}.`, ...left];
  if (passed.length) sentences.push(`${cap(and.format(passed.map(the)))} passed.`);
  if (skipped.length) sentences.push(`${cap(and.format(skipped.map(the)))} ${skipped.length === 1 && skipped[0]!.label !== "Tests" ? "wasn’t" : "weren’t"} run.`);
  if (late.length) {
    const many = late.length > 1 || late[0]!.label === "Tests";
    sentences.push(`${cap(and.format(late.map(the)))} took too long and ${many ? "were" : "was"} stopped, so I can’t tell whether ${many ? "they pass" : "it passes"}.`);
  }
  sentences.push(...unrun.filter(outside).map(reason));
  if (finish.checks === null) sentences.push("The project’s checks weren’t run.");
  else if (!finish.checks.length) sentences.push("I found no checks to run here, so nothing was tested.");
  const page = list.find(({ id }) => id === "page");
  const none = page?.state === "notRun" && !!page.detail;
  if (page?.state === "notRun") sentences.push(none ? "It runs, but has no page at /." : "I didn’t look at its page.");
  if (finish.page?.phone?.wide.length) sentences.push(`At a phone’s width ${tooWide(finish.page.phone)}.`);
  // It was stopped while it tried the tasks.
  if (finish.why) sentences.push(finish.why);
  const tries = tried(request);
  if (tries?.works.length) sentences.push(tries.works.length === 1 ? "I tried one thing in it, and it works." : `I tried ${tries.works.length} things in it, and they work.`);
  sentences.push(...notes);
  const free = !!tries && !tries.works.length && !tries.not.length;
  if (free) sentences.push("I tried the tasks together. Here’s how that went:");
  // The person asked for these: when they never were tried, it says so.
  const not = tries?.not ?? (finish.tried ? [] : askedToTry(request));
  return { tone: "ready", lead: finish.server && !none ? "It’s ready to try." : "It’s ready.", words: sentences.join(" ") + (not.length ? notTried(not) : ""), ...(free ? { passWords: true as const } : {}) };
}

// MARK: - What the final pass is told

const LINES = 40;
const ROOM = 6_000;

const PASS = "The agents of this request each worked in a copy of their own. Your copy has all of their work together.";
const KEEP = "Change as little as you can, keep what every one of them made, and don’t start anything new.";
const END = `${KEEP} Say in two or three plain sentences what you did; anything more goes under “## Implementation details”.`;

/** `Settle …`: the engine adds the files, what is marked in them and whose it is. */
export function settleBrief(files: readonly string[], tries: readonly string[] = []): string {
  return [`Settle where the agents’ changes meet.`, PASS,
    `Several of them changed the same places in ${and.format(files.slice(0, 8))}${files.length > 8 ? " and others" : ""}. Each such place is marked. Make both sides work together: usually both belong there, one after the other or as one. When they define the same thing in two ways, keep one definition that serves every page that uses it, and check those pages.`,
    "If two of them want opposite things and the request doesn’t say which is right, don’t choose: leave that place marked, and end with the question for the person, with both options.",
    ...tryLines(tries), END].join("\n\n");
}

/** What the checks found, with their own last lines. */
export function fixBrief(list: readonly Verdict[], alone = false): string {
  const found = list.filter(({ state }) => state === "failed").map(({ label, detail, id, lines }) => {
    const head = id === "app" ? "The app doesn’t start." : id === "packages" ? "The project’s packages don’t install." : id === "setup" ? "The project’s setup fails." : id === "page" ? (detail === "Nothing on it" ? "The app’s page is blank." : "The app’s page has errors.") : `${label} failed${detail && detail !== label ? ` (${detail})` : ""}.`;
    return lines?.length ? `${head}\n\`\`\`\n${lines.slice(-LINES).join("\n")}\n\`\`\`` : head;
  });
  let words = found.join("\n\n");
  if (words.length > ROOM) words = words.slice(0, ROOM) + "\n```\n(shortened)";
  return ["Fix what the checks found.", alone ? "Vix Code put your change together with everything that was there before it." : PASS, `Vix Code checked it like that, and this is what it found:\n\n${words}`,
    "Find why, fix it here, and run what failed again before you finish. Something that already failed before this request isn’t yours to fix: say so and leave it.", END].join("\n\n");
}

const tryLines = (tries: readonly string[], phone?: PhoneFit) => (tries.length
  ? [`Then try these in the app, the way a person would, in Vix Code’s browser:\n${tries.map((each) => `- ${each}`).join("\n")}\nLook at the pages the agents made at a phone’s width and at the width the person has (vixentio_web_page_size: phone, then person), and leave it there.\nFix what doesn’t work, is cut off or makes a page scroll sideways.${phone?.wide.length
    ? ` Vix Code measured the app at a phone’s width, and these pages scroll sideways there:\n${phone.wide.map(({ page, by, widest }) => `- ${page}, by ${plural(by, "point")}${widest ? `: ${widest} reaches out furthest` : ""}`).join("\n")}\nFix those the agents made or changed. Vix Code measures again after you.` : ""}`] : []);

/** What the plan says should work once everyone's work is in one app. */
export function tryBrief(tries: readonly string[], phone?: PhoneFit): string {
  return [TRY, PASS, "Vix Code already checked it like that, and nothing failed.", ...tryLines(tries, phone), KEEP,
    "Try all of them: before you end, go back for any you haven’t seen through to its last step. Then end with one line for each thing on that list, as it is now: no line for anything that isn’t on it, and nothing after them. Each line starts with exactly one of these:\nWorks: the thing, when you saw it work\nDoesn’t work: the thing, and what happens instead, only when you saw it fail\nNot tried: the thing, and why you couldn’t. Also when the app was right to stop you, or it takes something you can’t bring about there, such as days going by"].join("\n\n");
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
    ...(exchangeNow(request) ? { exchange: exchangeNow(request) } : {}),
  };
}

/** Its pull request is out with all of its work, or on its way. Once the person goes on with it, its work is open again. */
export const isOut = ({ publication }: Pick<Request, "publication">): boolean => publication?.status === "publishing" || (!!delivered(publication) && !publication!.followUp);

/** Published, on its way there, or put away: nothing more is made of its work. */
export const isOver = (request: Pick<Request, "publication" | "archived">): boolean => !!request.archived || isOut(request);

/** Whether the person can go on without an agent (`leftOut`): it failed or was stopped, somebody else's work is left, and
 *  nobody's was built on this one's (that would be missing its base). */
export const canGoOnWithout = (request: Request, lane: Lane): boolean =>
  !request.cloud && !raced(request, lane) && !coordinatorActive(request) && !isOver(request) && !isFinalPass(lane) && !lane.leftOut && !lane.thread?.again && ["failed", "stopped"].includes(laneStage(lane, request.lanes)) &&
  !(lane.writes && request.lanes.some((other) => other.started && !other.leftOut && other.dependsOnLaneIds.includes(lane.id))) &&
  builders(request).some((other) => other !== lane && !other.leftOut);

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
    return [{ name, role: ROLES.has(String(check.role)) ? check.role as CheckRole : null, state: check.state as FinishCheck["state"], ...failKind(check.kind),
      ...(typeof check.seconds === "number" && Number.isFinite(check.seconds) && check.seconds >= 0 ? { seconds: check.seconds } : {}), ...(lines.length ? { lines } : {}) }];
  });
}

export function parsePage(value: unknown): FinishPage | null {
  const page = row(value);
  if (!page || typeof page.opened !== "boolean") return null;
  const phone = row(page.phone), count = (raw: unknown) => (Number.isSafeInteger(raw) && Number(raw) > 0 ? Number(raw) : 0);
  const word = (raw: unknown, most: number) => (typeof raw === "string" ? raw.slice(0, most) : "");
  const wide = (Array.isArray(phone?.wide) ? phone.wide : []).slice(0, 10).map(row).flatMap((each) => (each && count(each.by)
    ? [{ page: word(each.page, 120), by: count(each.by), widest: word(each.widest, 60) }] : []));
  return { opened: page.opened, blank: page.blank === true, errors: strings(page.errors, 5, 300), ...(count(phone?.pages) ? { phone: { pages: count(phone!.pages), wide } } : {}) };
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
  const why = words(raw.why, WHY), by = words(raw.by, 64), lines = strings(raw.lines, LINES, 400), overlaps = strings(raw.overlaps, 50, 1_000), kept = strings(raw.kept, 50, 1_000);
  const count = (each: unknown) => (typeof each === "number" && Number.isInteger(each) && each >= 0 ? each : 0);
  return rested({
    app: raw.app.slice(0, 64), phase: raw.phase as FinishPhase, of: raw.of.slice(0, VERSION_ROOM), base: words(raw.base, VERSION_ROOM), told: count(raw.told), rounds: count(raw.rounds),
    checks: Array.isArray(raw.checks) ? parseChecks(raw.checks) : null, checked: raw.checked === true,
    ...(by ? { by } : {}), ...(raw.quiet === true ? { quiet: true } : {}), ...(raw.tried === true ? { tried: true } : {}), ...(typeof raw.server === "boolean" ? { server: raw.server } : {}),
    ...(typeof raw.started === "boolean" ? { started: raw.started } : {}), ...(raw.page === null ? { page: null } : raw.page ? { page: parsePage(raw.page) } : {}),
    ...(overlaps.length ? { overlaps } : {}), ...(kept.length ? { kept } : {}), ...(why ? { why } : {}), ...(lines.length ? { lines } : {}),
  });
}

