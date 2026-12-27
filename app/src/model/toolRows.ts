// What a tool row says (ui/ToolRows.tsx, ui/Events.tsx), read from the engine's one line per call ("Edit src/a.ts",
// "Run npm test") and from what the turn's checkpoint recorded: which calls share a row, the verb, the file, and the
// counts. Pure. Nothing is guessed: a line this doesn't know keeps its own words, and a file has counts only when its
// calls (toolResults.ts) or, where they don't say, a recorded turn gives them.

import type { ChatItem } from "./thread.ts";
import type { Turn, TurnFile } from "./turns.ts";
import { splitPath } from "./diff.ts";
import { plainLine } from "./markdown.ts";
import { toolParts, toolTenses } from "./toolLine.ts";

type ToolItem = Extract<ChatItem, { kind: "tool" }>;
export type ToolKind = "read" | "search" | "edit" | "run" | "other";
export type Outcome = "Denied" | "Failed" | "Done" | "Running" | "No result";

/** Edits of one file made one after another, on the first one's row: it keeps its key as the others arrive. */
export type MergedEdits = ToolItem & { more: ToolItem[] };

/** Every call a tool row stands for, in order. */
export const rowTools = (row: ToolItem | MergedEdits): ToolItem[] => "more" in row ? [row, ...row.more] : [row];

const KINDS: Record<string, ToolKind> = { read: "read", search: "search", edit: "edit", write: "edit", run: "run" };

/** What a call did, and to what: files for a read or an edit, the folder for a search, the command for a run. */
export function toolWork(summary: string): { kind: ToolKind; action: string; target: string; paths: string[] } {
  const { action, target } = toolParts(summary);
  const kind = target ? KINDS[action.toLowerCase()] ?? "other" : "other";
  const paths = kind === "read" || kind === "edit" ? target.split(", ").filter(Boolean)
    : kind === "search" && target !== "the project" ? [target] : [];
  return { kind, action, target, paths };
}

/** The one file an edit changed, or null: a row merges and gets its counts by it. */
export function editedFile(summary: string): string | null {
  const { kind, paths } = toolWork(summary);
  return kind === "edit" && paths.length === 1 ? paths[0]! : null;
}

/** Reads and searches share one row while nothing else comes between them. */
export const isLook = (summary: string) => ["read", "search"].includes(toolWork(summary).kind);

const VERBS: Record<string, [now: string, done: string]> = {
  read: ["Reading", "Read"], search: ["Searching", "Searched"], edit: ["Editing", "Edited"], write: ["Writing", "Wrote"],
  run: ["Running", "Ran"], use: ["Using", "Used"],
};

/** The verb as it happened: "Editing" while it runs, "Edited" once it did. An edit that was denied, failed or never came
 *  back didn't happen, so it's "Edit"; a command that failed did run. */
export function toolVerb(action: string, outcome: Outcome): string {
  const words = VERBS[action.toLowerCase()] ?? toolTenses(action);
  if (!words) return action || "Tool";
  if (outcome === "Running") return words[0];
  if (outcome === "Done" || (outcome === "Failed" && /^run$/i.test(action))) return words[1];
  return action;
}

/** The calls whose question still waits for the person, by their summary: they haven't run yet. */
export function askedAbout(items: readonly ChatItem[]): Set<string> {
  return new Set(items.flatMap((item) => item.kind === "question" && !item.resolved ? [plainLine(item.summary)] : []));
}

/** What a row of several calls says about them together: what still runs, then what happened. */
export function sharedOutcome(outcomes: readonly Outcome[]): Outcome {
  return outcomes.includes("Running") ? "Running" : outcomes.includes("Done") ? "Done"
    : outcomes.every((one) => one === outcomes[0]) ? outcomes[0] ?? "No result" : "Failed";
}

/** "2 failed", "1 denied", for a row where the other calls went through; "" when all did. */
export function troubles(outcomes: readonly Outcome[]): string {
  const count = (one: Outcome) => outcomes.filter((outcome) => outcome === one).length;
  return [[count("Failed"), "failed"], [count("Denied"), "denied"]].flatMap(([n, word]) => n ? [`${n} ${word}`] : []).join(", ");
}

const unique = (values: string[]) => [...new Set(values)];

/** What a search looked for, in quotes; "" when its agent didn't say. */
export const soughtWords = (tool: Pick<ToolItem, "result">): string =>
  tool.result?.patternHidden ? "hidden text" : tool.result?.pattern ? `“${tool.result.pattern}”` : "";

/** The words of a row of reads and searches: "Read", "6 files", "routes.ts, VatTable.ts and 4 more, 2 searches". A row
 *  of searches alone says what they looked for, when all of them do. */
export function lookWords(tools: readonly Pick<ToolItem, "summary" | "result">[]): { action: "Read" | "Search"; name: string; detail: string } {
  const works = tools.map((tool) => toolWork(tool.summary));
  const files = unique(works.flatMap((work) => work.kind === "read" ? work.paths : []));
  const searches = works.filter((work) => work.kind === "search");
  const names = (paths: string[]) => listed(paths.map((path) => splitPath(path)[1]));
  const listed = (words: string[]) => {
    const short = unique(words);
    return short.length > 3 ? `${short.slice(0, 2).join(", ")} and ${short.length - 2} more` : short.join(", ").replace(/, ([^,]*)$/, " and $1");
  };
  const times = (n: number) => `${n} ${n === 1 ? "search" : "searches"}`;
  if (!files.length) {
    const places = unique(searches.map((work) => work.target));
    const sought = tools.map(soughtWords);
    return { action: "Search", name: places.length === 1 ? places[0]! : `${places.length} places`,
      detail: sought.every(Boolean) ? listed(sought) : places.length === 1 ? times(searches.length) : names(places) };
  }
  return { action: "Read", name: files.length === 1 ? splitPath(files[0]!)[1] : `${files.length} files`,
    detail: [files.length === 1 ? splitPath(files[0]!)[0].replace(/\/$/, "") : names(files), searches.length ? times(searches.length) : ""].filter(Boolean).join(", ") };
}

const RUNNERS = /^(?:npm|npx|pnpm|yarn|bunx?|deno|node|cargo|go|make|just|python3?|uv|pytest|jest|vitest|tsc|eslint|biome|ruff|mypy|swift|xcodebuild|mvn|dotnet|bundle|rspec|phpunit|(?:\.\/)?gradlew?)\b/;
const CHECKS = /\b(?:tests?|vitest|jest|pytest|mocha|rspec|phpunit|typecheck|type-check|tsc|lint|eslint|biome|ruff|mypy|clippy|vet|check|build)\b/;

/** Getting or looking up a tool isn't running it. */
const GETS = /^\S+\s+(?:(?:-m\s+)?pip\s+)?(?:i|install|add|view|info|remove|rm|uninstall|why|ls|list|get|init|create)\b/;

/** Whether a command that ended well is a check that passed: a test, type, lint or build run by its own tool. A pipe,
 *  `||` or `;` hides how the check itself ended, so nothing is claimed for those. */
export function isCheck(command: string): boolean {
  const last = command.split("&&").at(-1)!.trim();
  return !/[|;&\n]/.test(command.replaceAll("&&", "")) && RUNNERS.test(last) && CHECKS.test(last) && !GETS.test(last);
}

/** The file a row of edits changed, as its ended turn recorded it. The turn's counts are for the whole turn, so only
 *  the file's last row in that turn has them, and it shows them only when its own calls say none. */
export interface RowChange { turn: number; file: TurnFile }

/** Which rows of one turn carry which file's change. `rows`: the turn's tool rows, in order. */
export function rowChanges(rows: readonly { key: string; summary: string }[], turn: Turn | undefined): Map<string, RowChange> {
  const changes = new Map<string, RowChange>();
  if (!turn) return changes;
  const left = new Map(turn.files.map((file) => [file.path, file]));
  for (const { key, summary } of rows.toReversed()) {
    const path = editedFile(summary);
    const file = path === null ? undefined : left.get(path);
    if (!file) continue;
    left.delete(file.path);
    changes.set(key, { turn: turn.number, file });
  }
  return changes;
}

/** "3 files", for a finished turn's line; "" when it changed none. */
export function turnFilesWords(turn: Pick<Turn, "filesChanged"> | undefined): string {
  return turn?.filesChanged ? `${turn.filesChanged} ${turn.filesChanged === 1 ? "file" : "files"}` : "";
}
