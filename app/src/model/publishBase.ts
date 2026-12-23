// Where a request's pull request goes (`publishBaseRefV1`). A request whose lanes started from another branch or a pull
// request (its start point, startPoint.ts) is published on that start, and its preflight lists the branches the pull
// request may go into, the engine's own pick first: for a pull request, its head branch first only when the person
// owns it (a stacked pull request), then its base; for a branch, that branch when origin has it, else the default
// branch. Publish sends one of them as `base`, never anything typed. Pure: the engine's list, the person's pick and the
// request's start point in; the choice, what goes to the engine and the words out.

import type { StartPoint } from "./startPoint.ts";

/** More than the engine ever offers (two); a longer list is cut, never trusted to be shorter. */
const MOST = 8;

const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/u;

/** A branch name as `git check-ref-format` takes it under `refs/heads/`, bounded, with no whitespace, controls or
 *  invisible format characters: what Rust sends on (publish.rs `base_branch`) and the engine accepts. */
export function isBranchName(name: string): boolean {
  const full = `refs/heads/${name}`;
  return name !== "" && !name.startsWith("-") && name !== "HEAD" && name !== "@" &&
    new TextEncoder().encode(full).length <= 255 && !full.endsWith(".") && !full.includes("..") && !full.includes("@{") &&
    // eslint-disable-next-line no-control-regex
    !/[\s\u0000-\u001F\u007F-\u009F~^:?*[\\]/u.test(full) && !INVISIBLE.test(full) &&
    full.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));
}

/** The preflight's `pullRequestBases`, checked: branch names in the engine's order, no repeats. Undefined when the
 *  engine didn't send a list (lanes started from HEAD, an older engine, a follow-up or a blocker) or none of it holds. */
export function parseBases(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const bases: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && isBranchName(item) && !bases.includes(item)) bases.push(item);
    if (bases.length === MOST) break;
  }
  return bases.length ? bases : undefined;
}

/** The person's pick while a new list still offers it; otherwise none, so the engine's first one shows. */
export function keptBase(chosen: string | undefined, bases: readonly string[] | undefined): string | undefined {
  return chosen !== undefined && bases?.includes(chosen) ? chosen : undefined;
}

/** The branch the pull request goes into: the person's pick from the list, else the list's first. */
export function chosenBase(bases: readonly string[] | undefined, chosen: string | undefined): string | undefined {
  return keptBase(chosen, bases) ?? bases?.[0];
}

/** What Publish sends as `base`: only to an engine that takes it, and only a value from its own list. Undefined: the
 *  engine keeps its own pick (an older engine, or a request started from HEAD). */
export function baseToSend(bases: readonly string[] | undefined, chosen: string | undefined, engineTakesIt: boolean): string | undefined {
  return engineTakesIt ? chosenBase(bases, chosen) : undefined;
}

/** Whether Review offers a choice: the engine takes one and lists more than one branch. */
export function offersBaseChoice(bases: readonly string[] | undefined, engineTakesIt: boolean): boolean {
  return engineTakesIt && (bases?.length ?? 0) > 1;
}

/** Where the pull request goes, for the line under the choice: the branch, and the pull request it stacks on when the
 *  lanes started from one the person owns (its head branch is then offered first, and chosen). */
export interface BaseLine {
  into: string;
  stackedOn: number | null;
}

/**
 * The line Review shows, or null. With a choice of branches, always; with one branch, only when the request started
 * somewhere other than HEAD (its start point says so), so the person knows where it goes. Only offered branches and
 * the stored pull request number, never a guess.
 */
export function baseLine(
  bases: readonly string[] | undefined, chosen: string | undefined, start: StartPoint | undefined, engineTakesIt: boolean,
): BaseLine | null {
  const into = chosenBase(bases, chosen);
  if (!engineTakesIt || !bases || into === undefined) return null;
  if (bases.length === 1 && (!start || start.kind === "default")) return null;
  const stacked = start?.kind === "pull" && bases.length > 1 && into === bases[0];
  return { into, stackedOn: stacked ? start.number : null };
}

/** The line as plain words, as Review reads (where it sets the branch in Geist Mono). */
export function baseSentence(line: BaseLine): string {
  return `Opens a pull request into ${line.into}${line.stackedOn === null ? "" : ` (stacked on #${line.stackedOn})`}`;
}
