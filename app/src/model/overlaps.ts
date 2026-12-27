// Two lanes, or a lane and a teammate's shared run, changing the same file: said on both while it's cheap to change
// course. Local lanes are compared here, from the files each agent wrote (`thread.filesWritten`). A team's runs are
// compared by the server (`run_overlaps`), which lists them on each active run of `runSnapshot`; the names of the
// files come only to people the team lets read paths. A warning never stops anything.

import type { Lane, Request } from "./request.ts";
import { isRunning } from "./thread.ts";
import { raced, raceLoser } from "./race.ts";

type Row = Record<string, unknown>;
const uuid = (value: unknown) => (typeof value === "string" && /^[a-f\d]{8}(-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value) ? value.toLowerCase() : null);
const line = (value: unknown, limit: number) => (typeof value === "string" ? value.replace(/\s+/gu, " ").trim().slice(0, limit) : "");

/** A teammate's run (or open pull request) that changes files one of the person's runs changes. */
export interface TeamOverlap {
  work: string;
  title: string;
  /** Who asked for it; "" when the server doesn't say. */
  person: string;
  personId: string | null;
  files: number;
  /** Their names, at most three, only where the person may read paths. */
  paths: string[];
  /** Its open pull request's number: the change isn't running any more, and isn't merged. */
  pull: number | null;
}

/** The runs overlapping one run of `runSnapshot.runs` by their files (`overlaps`); malformed ones are dropped. */
export function runOverlaps(rawRun: unknown): TeamOverlap[] {
  const list = (rawRun as Row | null)?.overlaps;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).flatMap((raw): TeamOverlap[] => {
    const row = (raw ?? {}) as Row;
    const work = uuid(row.work);
    const files = typeof row.files === "number" && Number.isSafeInteger(row.files) ? Math.min(row.files, 2_000) : 0;
    if (!work || files < 1 || !Array.isArray(row.kinds) || !row.kinds.includes("files")) return [];
    const paths = (Array.isArray(row.paths) ? row.paths : [])
      .filter((path): path is string => typeof path === "string" && !!path && path.length <= 300 && !path.startsWith("/")).slice(0, 3);
    const pull = (row.pullRequest as Row | null | undefined)?.number;
    return [{ work, title: line(row.workTitle, 200), person: line(row.personName, 100), personId: uuid(row.person), files, paths,
      pull: typeof pull === "number" && Number.isSafeInteger(pull) && pull > 0 ? pull : null }];
  });
}

/** What a request's active runs overlap, each other request once, with the most files first. */
export function requestOverlaps(answer: unknown): TeamOverlap[] {
  const runs = (answer as Row | null)?.runs;
  const found = new Map<string, TeamOverlap>();
  for (const overlap of (Array.isArray(runs) ? runs.slice(0, 100) : []).flatMap(runOverlaps)) {
    const known = found.get(overlap.work);
    if (!known || known.files < overlap.files) found.set(overlap.work, overlap);
  }
  return [...found.values()].sort((a, b) => b.files - a.files);
}

/** One line of the warning: whose work changes which files, and what opens it. */
export interface OverlapLine {
  /** Remembered when the person closes the line, for each file, so it's said once. The same on both lanes. */
  keys: string[];
  /** "Filter tests", "“Fix the login page”", "Jun’s agent". */
  who: string;
  /** "is also changing", "already changed" (it finished; its change isn't in yet), "also changes" (an open pull request). */
  verb: string;
  paths: string[];
  /** How many files in all (more than `paths` when the server gives only some names, or none). */
  files: number;
  /** The other request's title, for the line's tooltip. */
  title: string;
  open: { kind: "lane"; request: string; thread: string } | { kind: "work"; work: string };
}

/** A lane whose agent changed files in its own copy that aren't in the project yet. */
function holdsChange(request: Request, lane: Lane): boolean {
  const { thread } = lane;
  if (!thread || thread.cloud || lane.gone || request.archived || request.publication?.pullRequest || !thread.written.length) return false;
  if (raceLoser(request, lane)) return false;
  if (isRunning(thread)) return true;
  const { task } = thread;
  // Accepted elsewhere, or it ended with nothing changed: there is nothing left to collide with.
  return !!task && task.status !== "complete" && task.files > 0;
}

/** Lanes of one request that share files by design: racing the same words, or one starting from the other's result. */
function related(request: Request, lane: Lane, other: Lane): boolean {
  if (raced(request, lane) && raced(request, other)) return true;
  const upstream = (from: Lane, to: Lane, seen = new Set<string>()): boolean => from.dependsOnLaneIds.some((id) => {
    if (id === to.id) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const next = request.lanes.find((each) => each.id === id);
    return !!next && upstream(next, to, seen);
  });
  return upstream(lane, other) || upstream(other, lane);
}

const fileKey = (a: string, b: string, path: string) => `${[a, b].sort().join("|")}|${path}`;

/** The other lanes on this computer that change files this lane changes, while at least one of the two works. */
export function laneOverlaps(requests: Readonly<Record<string, Request>>, thread: string, titleOf: (request: Request) => string): OverlapLine[] {
  const request = Object.values(requests).find((each) => each.lanes.some((lane) => lane.threadId === thread));
  const lane = request?.lanes.find((each) => each.threadId === thread);
  if (!request || !lane || !holdsChange(request, lane)) return [];
  const mine = new Set(lane.thread!.written);
  const working = isRunning(lane.thread!);
  const lines: OverlapLine[] = [];
  for (const other of Object.values(requests)) {
    if (other.projectId !== request.projectId) continue;
    // A fork goes on from its source's files, so the two share them by design.
    if (other.id !== request.id && (forkOf(other, request) || forkOf(request, other))) continue;
    for (const theirs of other.lanes) {
      if (theirs.threadId === thread || !holdsChange(other, theirs)) continue;
      const active = isRunning(theirs.thread!);
      if (!working && !active) continue;
      if (other.id === request.id && related(request, lane, theirs)) continue;
      const paths = theirs.thread!.written.filter((path) => mine.has(path)).sort();
      if (!paths.length) continue;
      const title = titleOf(other);
      lines.push({
        keys: paths.map((path) => fileKey(thread, theirs.threadId, path)), who: other.id === request.id ? theirs.name : `“${title}”`,
        verb: active ? "is also changing" : "already changed", paths, files: paths.length, title,
        open: { kind: "lane", request: other.id, thread: theirs.threadId },
      });
    }
  }
  return lines.sort((a, b) => b.files - a.files);
}

function forkOf(request: Request, source: Request): boolean {
  const from = request.forkedFrom?.thread;
  return !!from && source.lanes.some((lane) => lane.threadId === from);
}

/** The team's overlaps, as lines of one lane. `written`: the lane's files, to say it only on a lane that changed them
 *  (a request's overlaps are read together); null: they're this lane's own run's. */
export function teamLines(overlaps: readonly TeamOverlap[], thread: string, me: string | null, written: readonly string[] | null): OverlapLine[] {
  return overlaps.flatMap((overlap): OverlapLine[] => {
    const paths = written ? overlap.paths.filter((path) => written.includes(path)) : overlap.paths;
    if (written && overlap.paths.length && !paths.length) return [];
    if (written && !written.length) return [];
    const mine = !!me && overlap.personId === me;
    const name = overlap.person.split(" ")[0];
    const whose = mine ? "Your" : name ? `${name}’s` : "A teammate’s";
    return [{
      keys: paths.length ? paths.map((path) => fileKey(thread, overlap.work, path)) : [fileKey(thread, overlap.work, `(${overlap.files})`)],
      who: overlap.pull ? `${whose} pull request #${overlap.pull}` : mine ? "Your other request’s agent" : `${whose} agent`,
      verb: overlap.pull ? "also changes" : "is also changing", paths, files: Math.max(overlap.files, paths.length), title: overlap.title,
      open: { kind: "work", work: overlap.work },
    }];
  });
}

/** The lines with something the person hasn't closed yet: a line stays closed until its lanes share another file. */
export const unseen = (lines: readonly OverlapLine[], seen: Readonly<Record<string, true>>) => lines.filter((line) => line.keys.some((key) => !seen[key]));

/** "src/a.ts", "src/a.ts and 2 other files", "a file you’re changing". */
export function filesWords(line: Pick<OverlapLine, "paths" | "files">): { path: string | null; rest: string } {
  const [first] = line.paths;
  if (!first) return { path: null, rest: line.files === 1 ? "a file this agent changed" : `${line.files} of the files this agent changed` };
  const more = line.files - 1;
  return { path: first, rest: more > 0 ? ` and ${more} other ${more === 1 ? "file" : "files"}` : "" };
}
