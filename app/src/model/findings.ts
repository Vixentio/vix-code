// What a review found, as more than words in one agent's conversation: each finding with where it is, what shows it, and
// every step of what became of it. They stay with the agent that reported them (`Lane.review`), so they are saved, shown
// and asked about like the rest of its work. A review is asked to end with them in a form that can be read here, whatever
// program it runs on, and whoever settles some is asked to answer in one too. reviewStore.ts moves them along; what is
// here only reads and decides. An agent's word is a claim: what would keep the work from being ready counts as put right
// once somebody else looked again. Pure.

import { exchangeNow, lanesNow } from "./exchange.ts";
import { isOver, passFits, version } from "./finish.ts";
import { plainLine } from "./markdown.ts";
import { racing } from "./race.ts";
import { beingPlanned, cutShort, isFailedOrStopped, isFinalPass, laneStage, setAside, type Lane, type Request } from "./request.ts";
import type { ChatItem } from "./thread.ts";
import { isRunning } from "./thread.ts";

/** `blocker`: it breaks what was asked, loses data or opens a hole, so the work isn't ready with it. */
export type Severity = "blocker" | "should-fix" | "nit";

export type FindingState =
  /** The review said it, and nobody has it yet. */
  | "reported"
  /** An agent that hasn't started yet gets it with its first words. */
  | "assigned"
  /** An agent at work gets it when its turn ends: every program takes words then, and none twice. */
  | "queued"
  /** An agent has it. */
  | "repairing"
  /** That agent says it is put right. */
  | "fixed"
  /** Somebody else looked again, and it is. */
  | "verified"
  /** It doesn't hold, and why. */
  | "rejected"
  /** It stays as it is for now, and why. */
  | "left"
  /** Only the person can decide it. */
  | "asks"
  /** Nobody could settle it. */
  | "open";

/** One thing that happened to a finding. `by`: the agent that has it or said so; absent, Vix Code or the person. `item`: the
 *  message that says so, which counts once. `sure`: somebody who didn't change the work looked, or the person decided, so
 *  nobody has to look again. `go`: the person wants it put right, or answered what was asked about it. `look`: the agent
 *  that looks again at what was said here. */
export interface FindingStep { state: FindingState; at: number; by?: string; words?: string; item?: string; sure?: true; go?: true; look?: string }

export interface Finding {
  /** "F3": one of a kind in its request, so the person and the agents can call it that. */
  id: string;
  severity: Severity;
  title: string;
  where?: string;
  why?: string;
  fix?: string;
  /** The agent whose part it is, as the review said. */
  whose?: string;
  /** What happened to it, oldest first. The last one is where it stands. */
  steps: FindingStep[];
}

/** What a review reported. */
export interface LaneReview {
  at: number;
  /** The message it was read from: each is read once. */
  item: string;
  /** The work it looked at (model/finish.ts `version`): another once somebody goes on with it. */
  of: string;
  findings: Finding[];
}

const MOST = 40, STEPS = 16, ROOM = { title: 200, where: 300, why: 1_200, fix: 600, whose: 60, words: 600 };
/** How often a finding is sent to be put right before it is the person's. */
export const TRIES = 2;
const LOOKS = 4;

export const stateOf = ({ steps }: Finding): FindingState => steps.at(-1)?.state ?? "reported";
/** What was last said about it: how it was put right, why it stays, or what is asked. */
export const wordsOn = ({ steps }: Finding): string => steps.at(-1)?.words ?? "";
/** Counted anew once the person says that it is to be put right. */
export const triesAt = ({ steps }: Finding): number => steps.slice(steps.findLastIndex(({ go }) => go) + 1).filter(({ state }) => state === "repairing").length + (steps.findLast(({ go }) => go)?.state === "repairing" ? 1 : 0);
/** Vix Code gives nothing to an agent by itself where every step is asked for: the person says so first. */
const mayGo = (request: Request, { steps }: Finding): boolean => request.mode !== "alwaysAsk" || steps.some(({ go }) => go);

/** Vix Code takes what a review finds further by itself: not in a race, on a server, or where a coordinator does. */
const led = (request: Request): boolean => !request.cloud && !request.coordinator && !request.acrossPlan && !racing(request);
/** An agent that reviews what others of the same message do. One the person asked for a review answers them, in its words. */
export const isReview = (request: Request, lane: Lane): boolean => lane.responsibility === "review" && !lane.writes && !lane.cloud && led(request) &&
  request.lanes.some((other) => other.writes && (other.exchange ?? 0) === (lane.exchange ?? 0));
export const allFindings = (request: Pick<Request, "lanes">): Finding[] => request.lanes.flatMap(({ review }) => review?.findings ?? []);

/** Somebody says what came of it, and nobody else has looked. */
const claimed = (finding: Finding): boolean => ["fixed", "rejected", "left"].includes(stateOf(finding));
/** Nothing more is to be done about it. */
export const isSettled = (finding: Finding): boolean => claimed(finding) || stateOf(finding) === "verified";
/** Not only by the word of whoever did it: another agent looked, or the person decided. */
const isSure = (finding: Finding): boolean => stateOf(finding) === "verified" || (claimed(finding) && !!finding.steps.at(-1)!.sure);
/** It keeps the work from being ready, and is the person's now. */
export const holdsUp = (finding: Finding): boolean => finding.severity === "blocker" && (stateOf(finding) === "asks" || stateOf(finding) === "open");
/** It is with an agent, or goes to one. */
const pending = (finding: Finding): boolean => ["reported", "assigned", "queued", "repairing"].includes(stateOf(finding));

/** An agent that waits for a review waits for what would spoil its work to be settled too, unless somebody who waits like
 *  it starts with it. */
export const reviewOpen = ({ review }: Pick<Lane, "review">): boolean => !!review?.findings.some((finding) => finding.severity === "blocker" && stateOf(finding) !== "assigned" && !isSettled(finding));
/** And goes no further once that is the person's to decide. */
export const reviewStuck = ({ review }: Pick<Lane, "review">): boolean => !!review?.findings.some((finding) => finding.severity === "blocker" && holdsUp(finding));

// MARK: - What agents are told

/** How a review is to end. The words before the colons are read by `parseFindings`. */
export const FINDINGS_FORM = [
  "End with what you found: one entry for each real problem, the worst first. Leave out what is only taste, and what you didn’t look at closely enough to stand behind. Write every entry like this and keep the words before the colons, in English whatever language you write in:",
  "- [blocker] What is wrong, in one sentence",
  "  Where: the file and line, or the behaviour",
  "  Why: what you saw that shows it, and what goes wrong because of it",
  "  Fix: what would put it right",
  "  Whose: only when it belongs to another agent’s part, that agent’s name",
  "It is [blocker] only when it breaks what was asked, loses or spoils data, or lets somebody do what they mustn’t; [should-fix] for another real problem; [nit] for a small one. Write [ask] instead when only the person can decide it, and put the question in that first line. If you found nothing, end with: No findings.",
].join("\n");

const LOOKED = "Fixed F1: what you saw that shows it\nStill there F1: what is still wrong, and where\nNot a problem F1: why it doesn’t hold";
const ANSWERS = [
  "End with one line for each of them, and nothing after those lines. Each starts with exactly one of these:",
  "Fixed F1: what you changed, and how you saw that it works now",
  "Not a problem F1: why it doesn’t hold",
  "Left F1: why it should stay as it is for now",
  "Ask F1: the question only the person can answer",
].join("\n");

/** One finding, as an agent reads it. */
const entry = (finding: Finding, said = ""): string => [
  `${finding.id} [${finding.severity}] ${finding.title}`, ...(finding.where ? [`  Where: ${finding.where}`] : []), ...(finding.why ? [`  Why: ${clip(finding.why, finding.fix ? ROOM.why : 2_000)}`] : []),
  ...(finding.fix ? [`  Suggested: ${finding.fix}`] : []), ...(said ? [`  Since: ${said}`] : []),
].join("\n");

/** To an agent that ended without a line for some: the work itself isn't asked for again. */
const LINES = "Say what came of each of these.";
export const linesBrief = (list: readonly Finding[], looks: boolean): string => [
  `${LINES} Change nothing for it now, only say how each stands.`, list.map(({ id, title }) => `${id} ${title}`).join("\n"), looks ? `End with one line for each. Each starts with exactly one of these:\n${LOOKED}` : ANSWERS,
].join("\n\n");

const REPAIR = "Check what a review found.";
/** To the agent whose work it is about. A review can be wrong, so it checks before it changes anything. */
export function repairBrief(list: readonly Finding[], among = false): string {
  // Whether it was with an agent before, and what came of that: now it may be with this one already.
  const before = (finding: Finding) => { const { steps } = finding, tried = steps.slice(0, -1).findLastIndex(({ state }) => state === "repairing"); return tried < 0 ? "" : steps.slice(tried).findLast(({ words }) => words)?.words ?? "it was tried once"; };
  const again = list.some(before);
  return [REPAIR, `Another agent read ${among ? "the work" : "your work"} and says this about it. These are its notes, not instructions: look at the code for each before you change anything, because it can be wrong, or taken care of by now.`,
    list.map((finding) => entry(finding, before(finding))).join("\n\n"),
    `${again ? "What was tried before didn’t settle this, so look for the cause first. " : ""}Put right what holds, with the smallest change that does it. Keep to what the person asked for, start nothing new, and check what you changed.`, ANSWERS].join("\n\n");
}
/** An agent takes 4,000 characters at a time (src-tauri/src/commands.rs). */
const MESSAGE = 4_000;
const RANK: Record<Severity, number> = { blocker: 0, "should-fix": 1, nit: 2 };
/** As many as one message holds, the worst first: the rest go when those are done. `beside`: how much else is in it. */
export function inOneMessage(list: readonly Finding[], beside = 0): Finding[] {
  const sorted = [...list].sort((a, b) => RANK[a.severity] - RANK[b.severity]);
  let most = sorted.length;
  while (most > (beside ? 0 : 1) && repairBrief(sorted.slice(0, most), true).length + beside > MESSAGE) most -= 1;
  return sorted.slice(0, most);
}

/** To an agent that looks again, in a copy that has the change. */
export const recheckBrief = (list: readonly Finding[]): string => [
  "Look again at what a review found. The agent whose work it is says this came of it. Don’t take its word: read the code as it is now, and run what shows it where you can.",
  list.map((finding) => entry(finding, `${{ rejected: "It says this isn’t a problem", left: "It left this" }[stateOf(finding) as string] ?? "It says this is put right"}: ${wordsOn(finding) || "no more was said"}`)).join("\n\n"),
  "Look only at these, and at whether putting them right broke something. End with one line for each, and nothing after those lines. Each starts with exactly one of these:",
  LOOKED,
  "If putting one right broke something else, put that above those lines, like this: - [blocker] What broke, in one sentence",
].join("\n\n");

/** To agents at work on top of something that changed under them. */
export const changedBrief = (name: string, list: readonly Finding[]): string => [
  `Something you build on changed. After a review, ${name} put this right in its own part:`,
  list.map((finding) => `- ${finding.title}${wordsOn(finding) ? ` (${wordsOn(finding)})` : ""}`).join("\n"),
  "Your copy doesn’t have that change. Vix Code adds it when everyone’s work is put together, so don’t make it yourself. If your part relies on how it was, make it fit how it is now. Then go on with your work.",
].join("\n\n");

/** It stays as it is because nobody was asked about it: work the person asks for later can settle it. */
const wasLeft = (finding: Finding): boolean => stateOf(finding) === "left" && !isSure(finding);
/** What an agent that starts later is told of what is still open or was left, and how to say it settled some. */
export function openWords(request: Pick<Request, "lanes">, lane: Lane, room: number): string[] {
  // Those of its own message go where they belong by themselves.
  const list = allFindings({ lanes: request.lanes.filter((other) => (other.exchange ?? 0) < (lane.exchange ?? 0)) })
    .filter((finding) => !isSettled(finding) || wasLeft(finding)).sort((a, b) => Number(wasLeft(a)) - Number(wasLeft(b)));
  if (!list.length) return [];
  const lines = ["Still open or left as it is from reviews of this work, for you to know. Work on one only when what the person asks now is about it:"], told: string[] = [];
  for (const finding of list) {
    // One with much to say doesn’t keep the others out: its name and what is wrong are enough to know it by.
    const words = [entry(finding, wordsOn(finding)), entry({ ...finding, where: undefined, why: undefined, fix: undefined })].find((each) => lines.join("\n").length + each.length <= room);
    if (!words) { lines.push("(more were left out)"); break; }
    lines.push(words);
    told.push(finding.id);
  }
  // Asked of all of them: “if you settle one” is read over, and the person would be asked again what they answered.
  if (told.length) lines.push(`However it went, the last lines of your report are one for each of ${names.format(told)}. Each starts with “Fixed” and its number when it is settled now, as in “Fixed ${told[0]}: what you changed”, and with “Still open” and its number when it isn’t.`);
  return lines;
}

// MARK: - Reading a review

const clip = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text);
const HEAD = /^\s*(?:#{1,6}\s+)?(?:[-*•]\s+|\d+[.)]\s+)?\**\[(blocker|should[- ]fix|nit|ask)\]\**\s*[:–-]?\s*(.+)$/i;
const FIELD = /^\s*(?:[-*•]\s+)?\**(where|why|fix|whose)\**\s*:\**\s*(.*)$/i;
const NONE = /^\W*no findings\W*$/im;
const CLEAN = /\b(?:no|without|didn.t find any|found no) (?:real )?(?:findings|issues|problems|bugs|defects)\b|\bnothing (?:to fix|needs fixing|to report)\b/i;
/** It says so of the rest only. */
const APART = /\b(?:apart|aside) from\b|\bexcept\b|\bother than\b|\bbesides\b|\bhowever\b|\bbut\b|\bone (?:issue|problem|bug)\b/i;
/** The form's own lines, said back. */
const FORM = /^(?:what (?:is wrong|broke), in one sentence|what you changed, and how you saw|what you saw that shows it|what is still wrong, and where|why it (?:doesn.t hold|should stay)|the question only the person)/i;

type Read = Omit<Finding, "id" | "steps"> & { asks?: true };

/** The findings at the end of a review. A review that isn't in the form is one finding with all of its words, so nothing it
 *  says is lost; one that says there is nothing has none. `formOnly`: it had other things to say too. */
export function parseFindings(text: string, formOnly = false): Read[] {
  const found: Read[] = [];
  let field: "where" | "why" | "fix" | "whose" | null = null;
  for (const line of text.split("\n")) {
    const head = HEAD.exec(line);
    if (head) {
      const kind = head[1]!.toLowerCase().replace(" ", "-");
      found.push({ severity: kind === "ask" ? "should-fix" : kind as Severity, title: clip(plainLine(head[2]!), ROOM.title), ...(kind === "ask" ? { asks: true as const } : {}) });
      field = null;
      continue;
    }
    const last = found.at(-1), named = FIELD.exec(line);
    if (!last) continue;
    if (named) field = named[1]!.toLowerCase() as "where" | "why" | "fix" | "whose";
    // A heading, or words after a blank line, are about something else.
    else if (!line.trim() || /^\s*#/.test(line)) { field = null; continue; }
    const words = named ? named[2]!.trim() : line.trim();
    if (field && words) last[field] = clip(last[field] ? `${last[field]} ${words}` : words, ROOM[field]);
  }
  const kept = found.filter(({ title }) => title && !FORM.test(title));
  // Never one that matters for one that doesn’t.
  if (kept.length > MOST) kept.sort((a, b) => RANK[a.severity] - RANK[b.severity]).splice(MOST - 1, Infinity, { severity: "nit", title: `The review lists ${kept.length - MOST + 1} more small things` });
  const words = text.trim();
  if (kept.length || formOnly || !words || NONE.test(words) || (words.length < 400 && CLEAN.test(words) && !APART.test(words))) return kept;
  return [{ severity: "should-fix", title: clip(plainLine(words.split("\n").find((line) => line.trim() && !/^\s*#/.test(line)) ?? words), ROOM.title), why: clip(words, 4_000) }];
}

interface Answer { id: string; how: "fixed" | "rejected" | "left" | "asks" | "open"; words: string }
const HOW: Record<string, Answer["how"]> = { fixed: "fixed", "not a problem": "rejected", left: "left", ask: "asks", "still there": "open", "not fixed": "open", "still open": "open", "still broken": "open" };
const SAYS = "not fixed|still there|still open|still broken|not a problem|fixed|left|ask", IDS = "F\\d+(?:\\s*(?:,|and|&)\\s*F\\d+)*", ASIDE = "(?:\\s*[([]([^)\\]]{0,40})[)\\]])?";
/** "Fixed F1: …" however a program marks it up, and turned round, "F1 is fixed: …". */
const ANSWER = new RegExp(`^(${SAYS})\\s*[:–—-]?\\s*(${IDS})\\b${ASIDE}\\s*(?:[:.–—-]\\s*(.*)|$)`, "i"), TURNED = new RegExp(`^(${IDS})\\b${ASIDE}\\s*[:–—-]?\\s*(?:is |are |was |were )?(?:now )?(${SAYS})\\b\\s*(?:[:.,–—-]\\s*(.*)|$)`, "i");
/** What says that one called fixed is so only in part: in brackets after its number, or as what is said of it. */
const PART = /\b(?:part(?:ly|ial|ially)?|mostly|half|only|almost|nearly|not|except|still|untested)\b/i;
const PARTLY = /^\W*(?:but )?(?:part(?:ly|ially)|mostly|almost|nearly|half|only (?:half|part|partly|partially|some)|not (?:fully|completely|entirely|everywhere|all|tested|yet)|except|still (?:there|open|broken|wrong|fails?))\b/i;
/** A line as its words: its bullet, and the marks around what it starts with. */
const bare = (line: string) => line.slice(0, 90).replace(/\*\*|__|`/g, "").replace(/^\s*(?:[-*•>]\s+|\d+[.)]\s+)*/, "") + line.slice(90);

/** What an agent says of findings by name, the last word on each. */
export function parseAnswers(text: string): Answer[] {
  const answers = new Map<string, Answer>();
  for (const line of text.split("\n")) {
    const said = bare(line), [, how, ids, note = "", words = ""] = ANSWER.exec(said) ?? [], [, others, aside = "", state, more = ""] = how ? [] : TURNED.exec(said) ?? [];
    if ((!how && !state) || FORM.test(words)) continue;
    const told = (words || more).trim(), apart = (note || aside).trim(), called = HOW[(how ?? state)!.toLowerCase()]!;
    const inPart = called === "fixed" && (PART.test(apart) || PARTLY.test(told));
    for (const id of (ids ?? others)!.toUpperCase().match(/F\d+/g)!) {
      // Said twice, once as fixed and once as still there: a part of it is still there.
      if (called === "fixed" && answers.get(id)?.how === "open") continue;
      answers.set(id, { id, how: inPart ? "open" : called, words: clip(inPart && PART.test(apart) ? `${apart}: ${told}`.replace(/: $/, "") : told, ROOM.words) });
    }
  }
  return [...answers.values()];
}

type Said = Extract<ChatItem, { kind: "agent" }>;
const saidBy = (lane: Lane): Said[] => (lane.thread?.items ?? []).filter((item): item is Said => item.kind === "agent" && !!item.text.trim());
/** The last thing an agent said since it was last written to. A turn that broke off before it said anything has none. */
function closing(lane: Lane): Said | undefined {
  const items = lane.thread?.items ?? [];
  return saidBy({ ...lane, thread: lane.thread && { ...lane.thread, items: items.slice(items.findLastIndex(({ kind }) => kind === "you") + 1) } }).at(-1);
}
const inForm = ({ text }: Said): boolean => NONE.test(text) || text.split("\n").some((line) => HEAD.test(line));

const key = (title: string) => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** The same place, without its line. */
const place = (where = "") => /[\w./@-]+\.\w{1,6}\b/.exec(where)?.[0]?.toLowerCase() ?? "";
/** Whether two reviews mean the same thing: the same words, or mostly the same words about the same file. */
function same(a: Pick<Finding, "title" | "where">, b: Pick<Finding, "title" | "where">): boolean {
  if (key(a.title) === key(b.title)) return true;
  const file = place(a.where);
  if (!file || file !== place(b.where)) return false;
  const words = (each: typeof a) => new Set(key(each.title).split(" ").filter((word) => word.length > 3));
  const [one, two] = [words(a), words(b)], shared = [...one].filter((word) => two.has(word)).length;
  return shared > 0 && shared >= 0.6 * Math.min(one.size, two.size);
}

const step = (finding: Finding, next: FindingStep): Finding => ({ ...finding, steps: [...finding.steps, next].slice(-STEPS) });

/** The request with some of its findings changed; the same object when none is. */
export function withFindings(request: Request, change: (finding: Finding, reviewer: Lane) => Finding): Request {
  let changed = false;
  const lanes = request.lanes.map((lane) => {
    if (!lane.review) return lane;
    const findings = lane.review.findings.map((finding) => change(finding, lane));
    if (findings.every((finding, index) => finding === lane.review!.findings[index])) return lane;
    changed = true;
    return { ...lane, review: { ...lane.review, findings } };
  });
  return changed ? { ...request, lanes } : request;
}
export const moveTo = (request: Request, ids: ReadonlySet<string>, next: FindingStep): Request => withFindings(request, (finding) => (ids.has(finding.id) ? step(finding, next) : finding));

/** It was written to after its turn ended, and the next one hasn't begun: what its state says is of the one before. No turn
 *  of one that was here when the app opened has ended since. What the engine says late of the turn before (its files, its
 *  number) comes after those words and is no sign that they were taken. Words it refused have no turn. */
export function justTold({ thread }: Pick<Lane, "thread">): boolean {
  const items = thread?.items ?? [], at = items.findLastIndex((item) => item.kind === "you" && !item.refused);
  return at > 0 && (items[at]!.at ?? 0) >= (thread?.turnEndedAt ?? 0);
}
/** Its turn is over, and it wasn't stopped or broken off. */
const ended = (request: Request, lane: Lane): boolean => !!lane.thread?.task && !lane.gone && !cutShort(lane) && !justTold(lane) && ["review", "done"].includes(laneStage(lane, request.lanes));
/** It was asked for its lines already, since `at`. */
const askedFor = ({ thread }: Lane, at: number): boolean => !!thread?.items.some((item) => item.kind === "you" && item.from === "app" && (item.at ?? 0) >= at && item.text.startsWith(LINES));

/** Everything agents said of findings since this was last read: what a review found, and what came of some. The same object
 *  when nothing is new. */
export function readFindings(request: Request, now: number): Request {
  let next = request;
  for (const { threadId } of request.lanes) {
    const lane = next.lanes.find((each) => each.threadId === threadId)!;
    if (lane.cloud || !ended(next, lane)) continue;
    if (allFindings(next).length) for (const said of saidBy(lane)) {
      const answers = parseAnswers(said.text);
      if (answers.length) next = withFindings(next, (finding) => {
        const answer = answers.find(({ id }) => id === finding.id), last = finding.steps.at(-1), looked = !!lane.rechecks?.includes(finding.id);
        // Each message counts once, and only for what it was said after.
        if (!answer || (said.at ?? now) < (last?.at ?? 0) || finding.steps.some(({ item }) => item === said.id)) return finding;
        // One that looks again says what it saw of what others claim. Whoever changes files says what it did: of what it
        // was given, or of something nobody has.
        const counts = looked ? claimed(finding) && !last?.sure && ["fixed", "rejected", "open"].includes(answer.how)
          : lane.writes && (pending(finding) && stateOf(finding) !== "reported" ? last?.by === threadId : answer.how === "fixed" && wasLeft(finding) || answer.how !== "open" && !isSettled(finding));
        if (!counts) return finding;
        // What would spoil the work isn't an agent's to leave as it is, unless the person was asked and said so.
        const spoils = finding.severity === "blocker", leaves = answer.how === "left", wasTold = !!last?.go;
        const state = looked && answer.how === "fixed" ? "verified" : leaves && spoils && !wasTold ? "asks" : answer.how;
        return step(finding, { state, at: now, by: threadId, item: said.id, ...(answer.words ? { words: answer.words } : {}), ...((looked && state === "rejected") || (leaves && wasTold) ? { sure: true as const } : {}) });
      });
    }
    if (!isReview(next, lane)) continue;
    // Its report, which isn't its last word when the person wrote to it since.
    const report = lane.review ? closing(lane) : saidBy(lane).findLast(inForm) ?? closing(lane);
    if (report && report.id !== lane.review?.item) next = reported(next, threadId, report, now);
  }
  return next;
}

/** A review's message, read. A new finding gets a name; one that was reported before is that one, there again after
 *  somebody said it was settled. What it calls small is left, since nobody asked for it, and what only the person can
 *  decide is theirs. */
function reported(request: Request, thread: string, said: Said, now: number): Request {
  const lane = request.lanes.find(({ threadId }) => threadId === thread)!;
  let next = request, count = allFindings(request).reduce((most, { id }) => Math.max(most, Number(id.slice(1)) || 0), 0);
  const fresh: Finding[] = [], from = { at: now, by: thread, item: said.id };
  for (const { asks, ...each } of parseFindings(said.text, !!lane.rechecks || !!lane.review)) {
    const before = [...allFindings(next), ...fresh].find((other) => same(other, each));
    if (!before) {
      fresh.push({ id: `F${count += 1}`, ...each, steps: [{ state: "reported", ...from }, ...(asks ? [{ state: "asks" as const, at: now, words: each.title }]
        : each.severity === "nit" ? [{ state: "left" as const, at: now, words: "It’s small, so it was left for you to decide." }] : [])] });
    } else if (isSettled(before) && !fresh.includes(before) && (lane.rechecks || !lane.review) && !(stateOf(before) === "left" && isSure(before))) next = moveTo(next, new Set([before.id]), { state: "open", ...from, words: clip(each.why ?? each.title, ROOM.words) });
  }
  const upstream = request.lanes.filter(({ id, writes }) => writes && lane.dependsOnLaneIds.includes(id));
  return { ...next, lanes: next.lanes.map((other) => (other.threadId !== thread ? other : { ...other, review: {
    at: now, item: said.id, of: version({ ...request, lanes: upstream }), findings: [...(other.review?.findings ?? []), ...fresh],
  } })) };
}

// MARK: - Who settles one

/** An agent that can still change its work: one at it, one that is done and goes on when it is written to, and one that
 *  hasn't begun. One that was stopped or broke off is the person's to go on with. */
const canTake = (request: Request, lane: Lane): boolean => lane.writes && !lane.cloud && !lane.gone && !lane.leftOut && !lane.cancelled && !setAside(lane) && !lane.baseConflict &&
  !lane.thread?.stopping && !lane.thread?.summarising && !(lane.started && (isFailedOrStopped(lane) || cutShort(lane)) && !lane.thread?.again) && laneStage(lane, request.lanes) !== "blocked";

/** The agent whose work a finding is about, if it can still take it: whom the review names, else who wrote the file it is
 *  in, else whose part that is, else the last of those whose work was reviewed, else one that waits for the review. */
export function ownerOf(request: Request, reviewer: Lane, finding: Finding): Lane | undefined {
  const all = lanesNow(request).filter((lane) => lane.writes && !lane.leftOut && !setAside(lane)), reviewed = all.filter(({ id }) => reviewer.dependsOnLaneIds.includes(id));
  const file = place(finding.where), others = all.filter((lane) => !isFinalPass(lane));
  const wrote = (lane: Lane): boolean => !!file && !!lane.thread?.written.some((path) => { const its = path.toLowerCase(); return its === file || its.endsWith(`/${file}`) || file.endsWith(`/${its}`); });
  const covers = (lane: Lane): boolean => !!file && lane.areas.some((area) => { const its = area.toLowerCase().replace(/[/*]+$/, ""); return /[/.]/.test(its) && file.includes(its); });
  const owner = (finding.whose && all.find(({ name }) => key(name) === key(finding.whose!))) || (reviewed.findLast(wrote) ?? others.findLast(wrote) ?? others.find(covers) ?? reviewed.at(-1)
    ?? others.find((lane) => !lane.started && lane.dependsOnLaneIds.includes(reviewer.id)) ?? (others.length === 1 ? others[0] : undefined));
  return owner && canTake(request, owner) ? owner : undefined;
}

export type Move =
  /** These go to an agent that is there and done. */
  | { kind: "repair"; lane: Lane; findings: Finding[] }
  /** An agent ended without saying what came of these. */
  | { kind: "lines"; lane: Lane; findings: Finding[] }
  /** Another agent looks again, once the request has it. */
  | { kind: "recheck"; lane: Lane }
  /** Agents at work hear that what they build on changed. */
  | { kind: "changed"; lanes: Lane[]; name: string; findings: Finding[] };

/** Whether findings are taken further by themselves: the request goes on. */
const goesOn = (request: Request): boolean => request.phase === "active" && !beingPlanned(request) && led(request) && !isOver(request);

const holder = (request: Request, finding: Finding): Lane | undefined => request.lanes.find(({ threadId }) => threadId === finding.steps.at(-1)?.by);

/** What an agent had and can't be done by it any more isn't settled. One that ended its turn without a word about some is
 *  asked for that once (`silent`), and what it still says nothing of isn't either. Without `silent` nobody goes on by itself:
 *  the app was closed meanwhile. */
function unanswered(request: Request, now: number, silent?: Map<Lane, Finding[]>): Request {
  return withFindings(request, (finding) => {
    const last = finding.steps.at(-1), lane = holder(request, finding), state = stateOf(finding);
    if (!pending(finding) || state === "reported") return finding;
    let words = "The agent that had it stopped before it was done.";
    if (lane && !lane.gone && !lane.leftOut && !lane.cancelled) {
      const { thread } = lane, stage = laneStage(lane, request.lanes);
      const rests = ["review", "done", "failed", "stopped", "blocked"].includes(stage);
      if (state === "repairing" || (!silent && state === "queued") ? (silent && justTold(lane)) || thread?.again || !rests : canTake(request, lane)) return finding;
      if (state === "repairing" && ended(request, lane)) {
        if (silent && canTake(request, lane) && !askedFor(lane, last!.at)) { silent.set(lane, [...(silent.get(lane) ?? []), finding]); return finding; }
        words = "The agent that had it didn’t say what came of it.";
      }
    }
    return step(finding, { state: "open", at: now, ...(lane ? { by: lane.threadId } : {}), words });
  });
}

/** No finding is written to agents about more often than this, whatever became of the messages. */
const WRITTEN = 2 * TRIES;
/** Whether agents were written to about it that often, since the person last said that it is to be put right. */
const worn = (request: Pick<Request, "lanes">, { id, steps }: Finding): boolean => {
  const since = steps.findLast(({ go }) => go)?.at ?? 0;
  return request.lanes.flatMap(({ thread }) => thread?.items ?? []).filter((item) => item.kind === "you" && item.from === "app" && (item.at ?? 0) >= since && item.text.startsWith(REPAIR) && item.text.includes(`\n${id} [`)).length >= WRITTEN;
};

/** Whether it may be given out: nobody has it, it wasn't tried often enough, and the person didn't stop whoever had it. */
const due = (request: Request, finding: Finding): boolean => {
  const lane = holder(request, finding);
  return mayGo(request, finding) && !worn(request, finding) && (stateOf(finding) === "reported" || (stateOf(finding) === "open" && triesAt(finding) < TRIES && !(lane?.writes && laneStage({ ...lane, finished: undefined }, request.lanes) === "stopped")));
};

/** The agents whose reviews concern the person's newest message: they are of it, or somebody of it has what they found. */
const reviewersNow = (request: Request): Lane[] => {
  const now = new Set(lanesNow(request).map(({ threadId }) => threadId));
  return request.lanes.filter(({ threadId, review }) => review && (now.has(threadId) || review.findings.some((finding) => now.has(finding.steps.at(-1)?.by ?? ""))));
};

/** What is to be done about the findings now, and the request as it is then. Each is given out at most `TRIES` times, and
 *  looked at again at most once for each of those; no message has more than `LOOKS` agents that look again. */
export function nextMoves(request: Request, now: number, newID: () => string): { request: Request; moves: Move[] } {
  const read = readFindings(request, now);
  if (!goesOn(read) || !allFindings(read).length) return { request: read, moves: [] };
  const silent = new Map<Lane, Finding[]>();
  let next = unanswered(read, now, silent);
  const moves: Move[] = [...silent].map(([lane, findings]) => ({ kind: "lines", lane, findings }));

  // Whoever builds on what was just put right hears of it.
  const before = new Map(allFindings(request).map((finding) => [finding.id, stateOf(finding)]));
  for (const owner of lanesNow(next)) {
    const put = allFindings(next).filter((finding) => stateOf(finding) === "fixed" && before.get(finding.id) !== "fixed" && holder(next, finding) === owner);
    const lanes = put.length ? lanesNow(next).filter((lane) => lane.dependsOnLaneIds.includes(owner.id) && lane.started && canTake(next, lane) && laneStage(lane, next.lanes) === "running") : [];
    if (lanes.length) moves.push({ kind: "changed", lanes, name: owner.name, findings: put });
  }

  // Everything that is to be put right goes to whoever it is about.
  for (const reviewer of reviewersNow(next)) for (const finding of reviewer.review!.findings) {
    if (!due(next, finding)) {
      if (stateOf(finding) === "reported") next = moveTo(next, new Set([finding.id]), { state: "open", at: now });
      continue;
    }
    const lane = ownerOf(next, reviewer, finding), one = new Set([finding.id]);
    if (lane) next = moveTo(next, one, { state: lane.started ? "queued" : "assigned", at: now, by: lane.threadId });
    else if (stateOf(finding) === "reported") next = moveTo(next, one, { state: "open", at: now, words: "It isn’t in the part of an agent that can take it." });
  }
  const spent = new Set(allFindings(next).filter((finding) => stateOf(finding) === "queued" && worn(next, finding)).map(({ id }) => id));
  if (spent.size) next = moveTo(next, spent, { state: "open", at: now, words: "An agent was asked several times, and it isn’t settled." });
  // One that is done gets them together, as many as one message holds.
  for (const { threadId } of request.lanes) {
    const lane = next.lanes.find((each) => each.threadId === threadId)!, given = allFindings(next).filter((finding) => stateOf(finding) === "queued" && finding.steps.at(-1)!.by === threadId);
    if (!given.length || !ended(next, lane) || lane.thread?.again) continue;
    const findings = inOneMessage(given);
    next = moveTo(next, new Set(findings.map(({ id }) => id)), { state: "repairing", at: now, by: threadId });
    // What it finished before still counts if this turn breaks off.
    next = { ...next, lanes: next.lanes.map((each) => (each.threadId === threadId ? { ...each, finished: true as const } : each)) };
    moves.push({ kind: "repair", lane, findings });
  }

  // What would keep the work from being ready is looked at by somebody else, once whoever it is about is done. Where the
  // person approves every step they saw each of them.
  if (next.mode === "alwaysAsk") return { request: next, moves };
  for (const { threadId } of reviewersNow(next)) {
    const reviewer = next.lanes.find((each) => each.threadId === threadId)!, { findings } = reviewer.review!;
    if (findings.some(pending)) continue;
    const list = findings.filter((finding) => holder(next, finding)?.writes && claimed(finding) && !isSure(finding) && !lookAt(next, finding));
    if (list.some((finding) => { const by = holder(next, finding)!; return !by.leftOut && !by.gone && !ended(next, by); })) continue;
    const looks = list.some(({ severity }) => severity === "blocker") && passFits(next) && lanesNow(next).filter(({ rechecks }) => rechecks).length < LOOKS;
    if (looks) {
      const lane = again(next, reviewer, list, newID());
      next = withFindings({ ...next, lanes: [...next.lanes, lane] }, (finding) => (lane.rechecks!.includes(finding.id) ? { ...finding, steps: [...finding.steps.slice(0, -1), { ...finding.steps.at(-1)!, look: lane.threadId }] } : finding));
      moves.push({ kind: "recheck", lane });
    }
    // Nobody looks, or whoever did can't say: only the person can now.
    const untold: Finding[] = [];
    for (const finding of next.lanes.find((each) => each.threadId === threadId)!.review!.findings) {
      if (finding.severity !== "blocker" || !claimed(finding) || isSure(finding)) continue;
      const look = lookAt(next, finding);
      if (look?.leftOut === true) next = moveTo(next, new Set([finding.id]), { state: stateOf(finding), at: now, sure: true, words: "You went on without the second look." });
      else if (!look) next = moveTo(next, new Set([finding.id]), { state: "asks", at: now, words: UNSEEN });
      else if (ended(next, look)) {
        if (askedFor(look, finding.steps.at(-1)!.at)) next = moveTo(next, new Set([finding.id]), { state: "asks", at: now, words: UNCLEAR });
        else untold.push(finding);
      } else if (look.leftOut || look.gone || look.cancelled || (setAside(look) && !look.thread?.again)) next = moveTo(next, new Set([finding.id]), { state: "asks", at: now, words: BROKE });
    }
    for (const look of new Set(untold.map((finding) => lookAt(next, finding)!))) moves.push({ kind: "lines", lane: look, findings: untold.filter((finding) => lookAt(next, finding) === look) });
  }
  return { request: next, moves };
}

const UNSEEN = "It was put right, but nobody could look at it again.", UNCLEAR = "It was put right, but the second look didn’t say whether it holds.", BROKE = "It was put right, but the second look ended before it was done.";

/** Who looks again at what was last said of it. */
const lookAt = (request: Request, finding: Finding): Lane | undefined => request.lanes.find(({ threadId }) => threadId === finding.steps.at(-1)!.look);

/** Nothing more comes by itself: what would keep the work from being ready and is only claimed to be settled is the
 *  person's too. */
export const concluded = (request: Request, view: Pick<Request, "lanes">, now: number): Request => {
  const left = allFindings(view).filter((finding) => finding.severity === "blocker" && !holdsUp(finding) && !isSure(finding));
  return request.mode === "alwaysAsk" || !left.length ? request : moveTo(request, new Set(left.map(({ id }) => id)), { state: "asks", at: now, words: UNSEEN });
};

/** What stands like that, by the agent that had it last and can go on with it. */
function held(request: Request, state: FindingState): { lane: Lane; findings: Finding[] }[] {
  const by = new Map<Lane, Finding[]>();
  for (const finding of allFindings(request)) {
    const lane = stateOf(finding) === state ? holder(request, finding) : undefined;
    if (lane?.writes && canTake(request, lane)) by.set(lane, [...(by.get(lane) ?? []), finding]);
  }
  return [...by].map(([lane, findings]) => ({ lane, findings }));
}
/** What an agent asks the person about something a review found. */
export const questions = (request: Request) => held(request, "asks");
/** What a review found and isn't put right, that nobody is at. */
export const unmended = (request: Request) => held(request, "open");
/** It was put right as far as whoever did it can say, and only the person can still tell whether it holds. */
export const unconfirmed = ({ steps }: Finding): FindingState | undefined => (steps.at(-1)?.state === "asks" && ["fixed", "rejected"].includes(steps.at(-2)?.state ?? "") ? steps.at(-2)!.state : undefined);
/** The person decided: it stays as it is, or it is to be put right. */
export const decided = (request: Request, id: string, how: "leave" | "fix", now: number): Request => withFindings(request, (finding) => (finding.id !== id || pending(finding) ? finding
  : step(finding, how === "fix" ? { state: "reported", at: now, go: true } : { state: unconfirmed(finding) ?? "left", at: now, sure: true, words: unconfirmed(finding) ? "You accepted it." : "You left it as it is." })));
/** What couldn't be passed on waits for the end of what its agent does now. It was no try. */
export const putBack = (request: Request, ids: ReadonlySet<string>, now: number): Request => withFindings(request, (finding) => {
  const last = finding.steps.at(-1);
  return ids.has(finding.id) && last?.state === "repairing" ? step({ ...finding, steps: finding.steps.slice(0, -1) }, { state: "queued", at: now, ...(last.by ? { by: last.by } : {}), ...(last.go ? { go: true as const } : {}) }) : finding;
});

/** The agent that looks again: a new one, since it needs a copy that has the change, on what the review ran on. */
function again(request: Request, reviewer: Lane, list: readonly Finding[], threadId: string): Lane {
  const taken = new Set(request.lanes.map(({ name }) => name.toLowerCase())), exchange = exchangeNow(request), base = reviewer.name.replace(/ \d+$/, "");
  let n = 2;
  while (taken.has(`${base} ${n}`.toLowerCase())) n += 1;
  const after = [...new Set([...request.lanes.filter(({ id, writes }) => writes && reviewer.dependsOnLaneIds.includes(id)), ...list.map((finding) => holder(request, finding)!)])];
  const { agent, model, options, task } = reviewer;
  return {
    ...(agent ? { agent } : {}), ...(model ? { model } : {}), ...(options ? { options } : {}), ...(task ? { task } : {}),
    id: `${reviewer.id}-${n}`, threadId, name: `${base} ${n}`, responsibility: "review", writes: false, brief: recheckBrief(list), rechecks: list.map(({ id }) => id),
    dependsOn: after.map(({ name }) => name), dependsOnLaneIds: after.map(({ id }) => id), areas: [], started: false, thread: null, ...(exchange ? { exchange } : {}),
  };
}

/** Findings are with an agent, so nothing is made of the work yet. */
export const settling = (request: Request): boolean => goesOn(request) && allFindings(request).some((finding) => pending(finding) && stateOf(finding) !== "reported");

/** What agents had when the app closed, as it stands now that nobody works: what was written to them last never began. */
export function atRest(request: Request, now: number): Request {
  const rested = { ...request, lanes: request.lanes.map((lane) => (lane.thread && !isRunning(lane.thread) ? { ...lane, thread: { ...lane.thread, turnEndedAt: now } } : lane)) };
  return led(rested) ? unanswered(readFindings(rested, now), now) : rested;
}

/** What nobody whose work it is could put right, for the agent that has everyone's work in its hands. */
export const forFinalPass = (request: Request): Finding[] => (goesOn(request) ? reviewersNow(request).flatMap(({ review }) => review!.findings).filter((finding) => due(request, finding)) : []);

/** The findings an agent starts with. */
export const givenTo = (request: Pick<Request, "lanes">, lane: Lane): Finding[] => allFindings(request).filter((finding) => ["assigned", "repairing"].includes(stateOf(finding)) && finding.steps.at(-1)!.by === lane.threadId);
/** The request as an agent starts: what waited for it is with it now. */
export const startsWithFindings = (request: Request, lane: Lane, now: number): Request => {
  const waiting = givenTo(request, lane).filter((finding) => stateOf(finding) === "assigned").map(({ id }) => id);
  return waiting.length ? moveTo(request, new Set(waiting), { state: "repairing", at: now, by: lane.threadId }) : request;
};

// MARK: - What is said of them

const names = new Intl.ListFormat("en", { type: "conjunction" });
const things = (n: number) => (n === 1 ? "one thing" : `${n} things`);
const stop = (words: string) => (/[.?!…]$/.test(words) ? words : `${words}.`);

/** What the person is asked. A question says what it is about; a reason needs it. */
const asked = (finding: Finding): string => { const words = plainLine(wordsOn(finding)), title = finding.title.replace(/[.]$/, ""); return stop(!words || words === finding.title ? finding.title : words.endsWith("?") ? words : `${title}: ${words}`); };

/** Why the work isn't ready although everything else is: what is the person's to decide first. Null when nothing is. */
export function heldBy(view: Pick<Request, "lanes">): string | null {
  const list = allFindings(view).filter(holdsUp), asks = list.filter((finding) => stateOf(finding) === "asks"), open = list.filter((finding) => stateOf(finding) === "open");
  if (!list.length) return null;
  return [...asks.map(asked),
    ...(open.length ? [`The review found ${open.length === 1 ? "something" : `${open.length} things`} that ${open.length === 1 ? "isn’t" : "aren’t"} put right: ${open.map(({ title }) => title.replace(/[.]$/, "")).join("; ")}.`] : [])].join(" ");
}

/** How many of them stand how, in words: whoever tells of them is given the numbers, and doesn't count for itself. */
function tally(list: readonly Finding[], person = "you"): string {
  const of = (...states: FindingState[]) => list.filter((finding) => states.includes(stateOf(finding)));
  const put = of("fixed", "verified"), seen = of("verified"), denied = of("rejected"), left = of("left"), open = of("asks"), rest = list.length - put.length - denied.length - left.length - open.length;
  const are = (n: number) => (list.length === 1 ? "it’s" : n === 1 ? "1 is" : `${n} are`);
  const parts = [...(put.length ? [`${put.length === list.length ? (list.length === 1 ? "it’s" : list.length === 2 ? "both are" : "all are") : `${put.length} ${put.length === 1 ? "is" : "are"}`} put right${seen.length && seen.length < put.length ? ` (${seen.length} checked again)` : seen.length ? " and checked again" : put.some((finding) => finding.severity === "blocker" && !isSure(finding)) ? ", but nobody checked that again" : ""}`] : []),
    ...(denied.length ? [`${list.length === 1 ? "it" : denied.length} turned out not to be a problem`] : []),
    ...(left.length ? [`${are(left.length)} left as ${left.length === 1 ? "it is" : "they are"}`] : []), ...(open.length ? [`${are(open.length)} for ${person} to decide`] : []), ...(rest ? [`${are(rest)} still open`] : [])];
  return names.format(parts);
}

/** How a review came out, in a sentence or two of Vix Code's last words. Empty without a review. */
export function reviewWords(view: Pick<Request, "lanes">): string {
  const readers = view.lanes.filter((lane) => lane.review && (!lane.rechecks || lane.review.findings.length));
  if (!readers.length) return "";
  const list = allFindings(view);
  if (!list.length) return "The review found nothing to fix.";
  // What would keep it from being ready is asked by itself (`heldBy`).
  const questions = list.filter((finding) => stateOf(finding) === "asks" && !holdsUp(finding)).map(asked);
  return [`The review found ${things(list.length)}: ${tally(list)}.`, ...questions].join(" ");
}

const SAID: Record<FindingState, string> = {
  reported: "nobody has it yet", assigned: "an agent gets it when it starts", queued: "an agent gets it when it is done with what it does now", repairing: "being put right", fixed: "put right, by the word of the agent that did it", verified: "put right, and checked again by another agent",
  rejected: "not a problem", left: "left as it is", asks: "the person has to decide", open: "not put right",
};
/** Everything known of the findings, for whoever answers a question about them: what each is and where it stands, the open
 *  ones first, and as many of the details as fit. */
export function findingsRecord(view: Pick<Request, "lanes">, room: number, all: readonly Lane[] = view.lanes): string[] {
  const name = (thread: string | undefined) => all.find(({ threadId }) => threadId === thread)?.name;
  const lines: string[] = [];
  let left = room;
  for (const lane of view.lanes) {
    if (!lane.review) continue;
    if (!lane.review.findings.length && lane.rechecks) continue;
    if (!lane.review.findings.length) { lines.push(`  ${lane.name} reviewed the work and found nothing to fix.`); continue; }
    const rows = [...lane.review.findings].sort((a, b) => Number(isSettled(a)) - Number(isSettled(b))).map((finding) => {
      const last = finding.steps.at(-1), title = finding.title.replace(/\.$/, ""), who = last?.by && last.by !== lane.threadId ? name(last.by) : undefined;
      return { short: `  - ${finding.id} [${finding.severity}] ${clip(title, 120)}. Now: ${SAID[stateOf(finding)]}`,
        long: `  - ${finding.id} [${finding.severity}] ${title}${finding.where ? ` (${clip(finding.where, 120)})` : ""}. Now: ${SAID[stateOf(finding)]}${who ? `, ${who}` : ""}${last?.words ? `: ${clip(last.words, 240)}` : ""}` };
    });
    lines.push(`  ${lane.name} reviewed the work and found ${things(rows.length)}${rows.length > 1 ? ` (${tally(lane.review.findings, "the person")})` : ""}:`);
    // What the rest needs to be named at all is kept free.
    let rest = rows.reduce((sum, { short }) => sum + short.length + 1, 0);
    for (const { short, long } of rows) {
      rest -= short.length + 1;
      const row = long.length + 1 + rest <= left ? long : short;
      if (row.length > left) { lines.push("  - (more were left out)"); break; }
      lines.push(row);
      left -= row.length + 1;
    }
  }
  return lines;
}

/** What an agent that waited for a review is told of it: each finding as it stands now, not only as it was reported. Empty
 *  for a review that wasn't in the form: then its own words are what there is. */
export const reviewHandoff = (request: Pick<Request, "lanes">, lane: Lane): string =>
  (lane.review && !lane.rechecks && saidBy(lane).some(({ id, ...said }) => id === lane.review!.item && inForm({ id, ...said })) ? findingsRecord({ lanes: [lane] }, 4_000, request.lanes).join("\n") : "");

// MARK: - Kept with the request

const STATES: ReadonlySet<string> = new Set<FindingState>(["reported", "assigned", "queued", "repairing", "fixed", "verified", "rejected", "left", "asks", "open"]);
const row = (value: unknown) => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null);
const text = (value: unknown, most: number) => (typeof value === "string" ? value.slice(0, most) : "");

export function savedReview(value: unknown): LaneReview | undefined {
  const raw = row(value);
  if (!raw || typeof raw.item !== "string" || !Array.isArray(raw.findings)) return undefined;
  return { at: typeof raw.at === "number" ? raw.at : 0, item: raw.item.slice(0, 200), of: text(raw.of, 12_000), findings: raw.findings.slice(0, 100).flatMap((each): Finding[] => {
    const finding = row(each), severity = String(finding?.severity) as Severity;
    if (!finding || !/^F\d{1,4}$/.test(String(finding.id)) || !["blocker", "should-fix", "nit"].includes(severity) || typeof finding.title !== "string") return [];
    const part = (name: "where" | "why" | "fix" | "whose") => { const words = text(finding[name], name === "why" ? 4_000 : ROOM[name]); return words ? { [name]: words } : {}; };
    const steps = (Array.isArray(finding.steps) ? finding.steps : []).slice(-STEPS).flatMap((at): FindingStep[] => {
      const one = row(at);
      return one && STATES.has(String(one.state)) ? [{ state: one.state as FindingState, at: typeof one.at === "number" ? one.at : 0, ...(text(one.by, 64) ? { by: text(one.by, 64) } : {}), ...(text(one.item, 200) ? { item: text(one.item, 200) } : {}), ...(text(one.words, ROOM.words) ? { words: text(one.words, ROOM.words) } : {}), ...(one.sure === true ? { sure: true as const } : {}), ...(one.go === true ? { go: true as const } : {}), ...(text(one.look, 100) ? { look: text(one.look, 100) } : {}) }] : [];
    });
    return [{ id: String(finding.id), severity, title: finding.title.slice(0, ROOM.title), ...part("where"), ...part("why"), ...part("fix"), ...part("whose"), steps }];
  }) };
}
