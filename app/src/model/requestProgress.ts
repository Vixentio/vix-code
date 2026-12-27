// Where a request several agents work on stands, as the few stages it goes through: its plan, the building, putting the work
// together, and checking it. One of each for the whole request, read from the agents and the request as they are now, so
// nothing is counted twice, whatever arrives twice. Every number is a real count. Pure.

import type { GlyphKind } from "@vixentio/ui";

import type { Environment } from "./environment.ts";
import { builders, cap, failures, finishOf, isCheck, isOver, making, passing, together, told, verdicts, type Finish, type Verdict } from "./finish.ts";
import { neverBegan } from "./publication.ts";
import { racing } from "./race.ts";
import { isFinalPass, laneStage, missed, waitedFor, type Lane, type LaneStage, type Request } from "./request.ts";
import { requestTasks, type RequestTask } from "./requestTasks.ts";

export type StageID = "plan" | "build" | "join" | "check";
export interface Stage {
  id: StageID;
  mark: GlyphKind;
  label: string;
  /** What it is about now, after its label. */
  note: string;
  /** A count or a result, at the end of its line. */
  count: string;
}
export interface Progress {
  stages: Stage[];
  /** Nothing works on it any more, and nothing went wrong: it's one line. */
  settled: boolean;
  summary: string;
  tasks: RequestTask[];
  /** The request's own agents, and a final pass one of them waits for in vain. */
  lanes: Lane[];
  /** Agents that failed or wait for the person: said without opening anything. */
  stuck: Lane[];
  checks: Verdict[];
  /** The final pass is at work, and it isn't for a finish: on the person's reply, or for an agent that waits for it. */
  replying: boolean;
  /** The final pass at work or that did it, when there was one. */
  pass?: Lane;
}

export const MARK: Record<LaneStage, GlyphKind> = {
  waiting: "waiting", ready: "waiting", running: "running", "needs-you": "needs-you", review: "review", done: "review", failed: "failed", stopped: "paused", blocked: "waiting",
};
const DONE: ReadonlySet<LaneStage> = new Set(["review", "done"]);
const names = new Intl.ListFormat("en", { type: "conjunction" });
const few = (all: readonly string[]) => names.format(all.length > 3 ? [...all.slice(0, 2), `${all.length - 2} more`] : all);
const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Whether the request's work will be put together: once it is done, when several agents here changed something, and before
 *  that when several may. */
const joins = (request: Request, joinsHere: boolean, built: boolean) => joinsHere && !request.cloud && !racing(request) && !request.race && request.mode !== "alwaysAsk" && !isOver(request) &&
  (built ? together(request) : builders(request).filter((lane) => lane.writes && !neverBegan(lane) && !lane.leftOut).length > 1);

/** `joinsHere`: this engine puts several agents' work together. */
export function requestProgress(request: Request, env: Pick<Environment, "state" | "lines" | "step"> | undefined, joinsHere: boolean): Progress | null {
  const lanes = builders(request);
  // One agent's own words say how it gets on; what is said here is how its change was put with the rest and checked.
  const alone = request.lanes.length === 1;
  if (!lanes.length || (alone && !finishOf(request))) return null;
  // What was done stays done once its copy is gone; what was under way in it ended.
  const stageOf = (lane: Lane): LaneStage => {
    if (missed(request, lane)) return "failed";
    const before = laneStage({ ...lane, gone: undefined }, request.lanes);
    return lane.gone && !DONE.has(before) && before !== "failed" ? "stopped" : before;
  };
  const stage = new Map(lanes.map((lane) => [lane.threadId, stageOf(lane)]));
  const at = (lane: Lane) => stage.get(lane.threadId)!;
  const tasks = requestTasks(request);
  const done = tasks.filter((task) => task.lanes.every((lane) => DONE.has(at(lane)))).length;
  const working = lanes.filter((lane) => at(lane) === "running");
  const waited = request.lanes.filter((lane) => waitedFor(request, lane));
  for (const lane of waited) stage.set(lane.threadId, laneStage(lane, request.lanes));
  const stuck = [...lanes.filter((lane) => lane.leftOut !== true && ["needs-you", "failed", "stopped"].includes(at(lane))), ...waited];
  // One that was stopped before it began made nothing, and one the person goes on without doesn't count: the others are what is built.
  const built = lanes.some((lane) => DONE.has(at(lane))) && lanes.every((lane) => DONE.has(at(lane)) || neverBegan(lane) || lane.leftOut);
  const mark: GlyphKind = built ? "review" : stuck.some((lane) => at(lane) === "needs-you") ? "needs-you" : working.length ? "running"
    : stuck.some((lane) => at(lane) === "failed") ? "failed" : stuck.length ? "paused" : "waiting";
  // Nobody works, may start or asks the person: it goes no further by itself, so nothing after it is promised.
  const halted = !built && stuck.length > 0 && !request.lanes.some((lane) => lane.thread?.again || ["running", "needs-you", "ready"].includes(stage.get(lane.threadId) ?? laneStage(lane, request.lanes)));
  const reads = lanes.every((lane) => !lane.writes);
  const label = built || (halted && done) ? (reads ? "Looked into" : "Built") : !halted ? (reads ? "Looking into" : "Building") : stuck.some((lane) => at(lane) === "failed") ? (reads ? "Not looked into" : "Not built") : "Stopped";
  const stages: Stage[] = [];
  if (!alone && request.proposal?.status === "planned") stages.push({ id: "plan", mark: "review", label: "Plan", note: "", count: count(tasks.length, "task") });
  if (!alone) stages.push({ id: "build", mark, label, note: built ? "" : working.length ? few(working.map(({ name }) => name)) : "", count: `${done} of ${tasks.length}` });

  const finish = finishOf(request);
  const pass = finish?.by ? request.lanes.find((lane) => lane.threadId === finish.by) : request.lanes.findLast((lane) => isFinalPass(lane) && !lane.replaced);
  const list = finish ? verdicts(finish, env) : [];
  // At work before or after everyone's work was checked: on the person's reply to it, or settling what an agent that only
  // reads waits for. All of it is put together and checked after this.
  const replying = !!pass && !passing(finish) && ["running", "needs-you", "waiting", "ready"].includes(laneStage(pass, request.lanes));
  if (replying) stages.push({ id: "join", mark: laneStage(pass, request.lanes) === "needs-you" ? "needs-you" : "running", label: pass!.asked || (request.finish && told(request) > request.finish.told) ? "Working on your reply" : "Settling what overlaps", note: "", count: "" }, checkStage(undefined, []));
  else if (!halted && (finish || joins(request, joinsHere, built))) stages.push(joinStage(built ? finish : undefined, pass), checkStage(built ? finish : undefined, list));
  const settled = built && !replying && !making(finish) && !passing(finish) && finish?.phase !== "needsYou" && finish?.phase !== "failed" && (!!finish || !joins(request, joinsHere, built));
  const { passed, failed, unrun } = tally(list);
  // Only the engine's answer says it was put together.
  const made = !finish || finish.phase === "stopped" ? [] : finish.server === undefined ? ["not put together"]
    : [...(alone ? [] : ["put together"]), ...(starts(list) ? ["app starts"] : []), ...(failed ? [`${count(failed, "check")} failed`] : []),
      ...(passed ? [`${count(passed, "check")} passed`, ...(unrun ? [`${unrun} not run`] : [])] : failed ? [] : ["not checked"])];
  const ends = built ? [] : stuck.some((lane) => at(lane) === "failed") ? ["failed"] : halted ? ["stopped"] : [];
  const summary = cap([...(alone ? [] : [`${reads ? "Looked into" : "Built"} ${done < tasks.length ? `${done} of ` : ""}${count(tasks.length, "task")}`]), ...ends, ...made].join(" · ") || "Not checked");
  return { stages, settled, summary, tasks, lanes: [...lanes, ...waited], stuck, checks: replying ? [] : list, replying, ...(pass ? { pass } : {}) };
}

const starts = (list: readonly Verdict[]) => list.some(({ id, state }) => id === "app" && state === "passed");
/** The project's own checks, counted. */
function tally(list: readonly Verdict[]) {
  const checks = list.filter(isCheck);
  const of = (state: Verdict["state"]) => checks.filter((check) => check.state === state).length;
  return { all: checks.length, passed: of("passed"), failed: of("failed"), unrun: of("notRun") };
}

const files = (paths: readonly string[] | undefined) => (paths?.length ? (paths.length === 1 ? paths[0]! : `${paths[0]} and ${paths.length - 1} more`) : "");

function joinStage(finish: Finish | undefined, pass: Lane | undefined): Stage {
  const stage = { id: "join" as const, count: "" };
  if (!finish) return { ...stage, mark: "waiting", label: "Put together", note: "" };
  // The engine answered: everything after that is about the app.
  const joined = finish.server !== undefined;
  if (finish.phase === "joining") return { ...stage, mark: "running", label: "Putting the work together", note: "" };
  if (finish.phase === "settling") return { ...stage, mark: pass && laneStage(pass, [pass]) === "needs-you" ? "needs-you" : "running", label: "Settling what overlaps", note: files(finish.overlaps) };
  if (joined) return { ...stage, mark: "review", label: "Put together", note: finish.overlaps?.length ? `Settled ${files(finish.overlaps)}` : finish.kept?.length ? `Both kept in ${files(finish.kept)}` : "" };
  return finish.phase === "stopped" ? { ...stage, mark: "paused", label: "Put together", note: "Stopped" }
    : { ...stage, mark: finish.phase === "failed" ? "failed" : "needs-you", label: "Not put together", note: files(finish.overlaps) };
}

function checkStage(finish: Finish | undefined, list: readonly Verdict[]): Stage {
  const stage = { id: "check" as const };
  if (!finish || finish.server === undefined) return { ...stage, mark: "waiting", label: "Check", note: "", count: "" };
  const { all, passed, failed, unrun } = tally(list);
  const result = failed ? `${failed} failed` : unrun ? `${passed ? `${passed} passed, ` : ""}${unrun} not run` : passed ? `${passed} of ${all} passed` : "";
  const note = cap(failures(list.filter((each) => !isCheck(each)))) || (starts(list) ? "App starts" : "");
  if (finish.phase === "checking") return { ...stage, mark: "running", label: "Checking", note: few(list.filter(({ state }) => state === "running").map(({ label, detail, id }) => (id === "app" ? detail ?? "Starting the app" : id === "page" ? "Opening its page" : label))), count: all ? `${passed + failed} of ${all}` : "" };
  if (finish.phase === "fixing") return { ...stage, mark: "running", label: "Fixing what the checks found", note, count: result };
  if (finish.phase === "trying") return { ...stage, mark: "running", label: "Trying the tasks together", note, count: result };
  if (finish.phase === "stopped") return { ...stage, mark: "paused", label: "Check", note: "Stopped", count: result };
  if (finish.phase === "ready") return { ...stage, mark: "review", label: passed ? "Checked" : "Not checked", note, count: result };
  return finish.phase === "failed" ? { ...stage, mark: "failed", label: "Not checked", note: "", count: "" } : { ...stage, mark: "needs-you", label: "Checked", note, count: result };
}
