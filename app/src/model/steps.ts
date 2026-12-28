// What an agent did between two things it said, in plain words: the one line it folds to ("Read 6 files, ran the tests"),
// and what each step was for. A command is said by what it was for: the agent's own few words when it gave some (engine
// `purpose`), else what the program is known to do, else "Ran a command". The command itself is in the step's details. Pure.

import type { ChatItem } from "./thread.ts";
import { inBrowser, toolTenses } from "./toolLine.ts";
import { isCheck, rowTools, toolWork, type MergedEdits, type Outcome } from "./toolRows.ts";

type ToolItem = Extract<ChatItem, { kind: "tool" }>;
/** One step's row: a call, one file's edits, or reads and searches made in a row. */
export type StepRow = ToolItem | MergedEdits | { kind: "reads"; id: string; tools: ToolItem[] };
/** The steps between two things that were said, folded into one line. */
export interface Steps { kind: "steps"; id: string; rows: StepRow[] }

export const stepTools = (row: StepRow): ToolItem[] => (row.kind === "reads" ? row.tools : rowTools(row));
export const stepsTools = (steps: Steps): ToolItem[] => steps.rows.flatMap(stepTools);

type Words = [now: string, done: string];
const COMMANDS: [RegExp, Words][] = [
  [/\b(?:tests?|vitest|jest|pytest|mocha|rspec|phpunit)\b/, ["Running the tests", "Ran the tests"]],
  [/\b(?:typecheck|type-check|tsc|mypy)\b/, ["Checking the types", "Checked the types"]],
  [/\b(?:lint|eslint|biome|ruff|clippy|prettier|fmt)\b/, ["Checking the code style", "Checked the code style"]],
  [/^(?:npm|pnpm|yarn|bun)\s+(?:i|ci|install|add)\b|^(?:pip3?|uv|brew|gem|bundle|cargo)\s+(?:install|add|sync)\b/, ["Installing packages", "Installed packages"]],
  [/\bbuild\b/, ["Building the project", "Built the project"]],
  [/^git\s+(?:status|diff|show)\b/, ["Looking at what changed", "Looked at what changed"]],
  [/^git\s+(?:log|blame|branch|rev-parse)\b/, ["Looking at the history", "Looked at the history"]],
  [/^(?:ls|find|cat|head|tail|grep|rg|wc|tree|pwd|stat|file|sed\s+-n)\b/, ["Looking through the files", "Looked through the files"]],
  [/^(?:mkdir|touch|cp|mv)\b/, ["Arranging files", "Arranged files"]],
  [/^(?:curl|wget)\b/, ["Asking an address", "Asked an address"]],
];
const COMMAND: Words = ["Running a command", "Ran a command"];

/** What a command does, from its first part that isn't only going to a folder. */
const partsOf = (command: string): string[] => command.split(/&&|\|\||[;|\n]/).map((part) => part.trim().replace(/^(?:[A-Z_][A-Z0-9_]*=\S*\s+)+/, "")).filter(Boolean);
function commandWords(command: string): Words {
  const first = partsOf(command).find((part) => !/^(?:cd|export|set|echo)\b/.test(part)) ?? "";
  // Words in quotes are what it was given, not what it does.
  const bare = first.replace(/(["']).*?\1/g, "");
  return COMMANDS.find(([pattern]) => pattern.test(bare))?.[1] ?? COMMAND;
}

/** Whether a command looks at something or starts it, by its first part: nothing an agent would have to report on. */
export const onlyLooks = (command: string): boolean => /^(?:Looking|Asking)/.test(commandWords(command)[0]) || /\b(?:dev|start|serve|preview|open|sleep|kill)\b/.test(partsOf(command)[0] ?? "");
const READS = /^(?:cd|echo|sleep|sort|uniq|cut|jq|ls|find|cat|head|tail|grep|rg|wc|tree|pwd|stat|file|sed\s+-n|git\s+(?:status|diff|show|log|blame|rev-parse))\b/;
/** Whether a command can't have changed a file: each part of it reads, and what it prints goes nowhere. */
export const onlyReads = (command: string): boolean => !/>(?!\s*(?:&\d|\/dev\/null))|\s-(?:delete|exec|ok)|`|\$\(/.test(command) && partsOf(command).every((part) => READS.test(part));

/** Whether a command runs the project's tests, by its first part, and doesn't only ask the test program something. */
export const runsTests = (command: string): boolean => commandWords(command)[1] === "Ran the tests" && !/\s(?:--?(?:version|help|listTests|list|collect-only|co|dry-run|showConfig|init)|-[hvV])(?=\s|$)|\binstall\b/.test(command);

const capital = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);
const spaced = (name: string) => capital(name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").trim().toLowerCase());

/** The app a call used and what for, from a tool's own name ("mcp__supabase__query_logs"); null for another kind of tool. */
export function usedApp(target: string): { app: string; what: string } | null {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(target) ?? [];
  if (!server || !tool) return null;
  const app = server.replace(/^(?:plugin|claude_ai)_/, "").split("_").filter(Boolean);
  // A server named by an id says nothing.
  return { app: /^[0-9a-f]{8}\b/.test(server) ? "a connected app" : [...new Set(app)].map(capital).join(" "), what: spaced(tool) };
}

const OTHERS: Record<string, Words> = {
  "Use WebSearch": ["Searching the web", "Searched the web"], "Use WebFetch": ["Reading a web page", "Read a web page"], "Read a web page": ["Reading a web page", "Read a web page"],
  "Update its plan": ["Updating its to-do list", "Updated its to-do list"], "Start a subagent": ["Starting a subagent", "Started a subagent"],
  "Return its structured answer": ["Writing its answer", "Wrote its answer"],
};

/** One call in plain words, for what isn't a file or a search: "Ran the tests", "Used Supabase: Query logs". */
export function callWords(tool: Pick<ToolItem, "summary" | "result">, outcome: Outcome): string {
  const { kind, target } = toolWork(tool.summary);
  const said = (words: Words) => words[outcome === "Running" ? 0 : 1];
  if (kind === "run") return tool.result?.purpose ?? said(commandWords(target));
  const used = usedApp(target);
  if (used) return `${outcome === "Running" ? "Using" : "Used"} ${used.app}: ${used.what}`;
  return said(OTHERS[tool.summary] ?? toolTenses(tool.summary) ?? (/^use\b/i.test(tool.summary) ? [`Using ${target}`, `Used ${target}`] : [tool.summary, tool.summary]));
}

const count = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);
const times = (n: number) => (n === 1 ? "" : ` ${n} times`);

/** The line a run of steps folds to: "Read 6 files, edited routes.ts and ran the tests". In the order things first happened. */
export function stepsWords(steps: Steps): string {
  const tools = stepsTools(steps);
  const said = new Map<string, () => string>();
  const works = tools.map((tool) => ({ tool, ...toolWork(tool.summary) }));
  const files = (kind: string) => [...new Set(works.flatMap((work) => (work.kind === kind ? work.paths : [])))];
  const name = (path: string) => path.split("/").at(-1)!;
  // What it did in the browser is one thing it did, however many steps that took.
  const web = works.flatMap((work) => inBrowser(work.tool.summary) ?? []);
  const browsed = new Set(works.filter((work) => inBrowser(work.tool.summary)).map((work) => work.tool.summary)).size > 1;
  for (const work of works) {
    if (browsed && inBrowser(work.tool.summary)) said.set("browser", () => `${web.includes("acts") ? "tried it" : "looked at it"} in the browser`);
    else if (work.kind === "read") said.set("read", () => `read ${count(files("read").length, name(files("read")[0] ?? "a file"), "files")}`);
    else if (work.kind === "search") said.set("search", () => "searched the code");
    else if (work.kind === "edit") said.set("edit", () => `edited ${count(files("edit").length, name(files("edit")[0] ?? "a file"), "files")}`);
    else if (work.kind === "run") {
      const checks = works.filter((each) => each.kind === "run" && isCheck(each.target));
      if (isCheck(work.target)) said.set("check", () => (new Set(checks.map((each) => commandWords(each.target)[1])).size === 1 ? commandWords(work.target)[1].replace(/^R/, "r").replace(/^C/, "c").replace(/^B/, "b") : "checked its work"));
      else said.set("run", () => `ran ${count(works.filter((each) => each.kind === "run").length - checks.length, "a command", "commands")}`);
    } else {
      const app = usedApp(work.target)?.app;
      const words = app ? `used ${app}` : callWords(work.tool, "Done").replace(/^./, (letter) => letter.toLocaleLowerCase());
      const same = works.filter((each) => (app ? usedApp(each.target)?.app === app : each.tool.summary === work.tool.summary)).length;
      said.set(words, () => words + times(same));
    }
  }
  return capital([...said.values()].map((words) => words()).join(", "));
}

/** What it does right now, for the line of steps still under way: the last call that hasn't come back. */
export function stepNow(row: StepRow): string {
  const tool = stepTools(row).at(-1)!;
  const { kind, paths, target } = toolWork(tool.summary);
  if (kind === "read") return `Reading ${paths.length === 1 ? paths[0]!.split("/").at(-1) : `${paths.length} files`}`;
  if (kind === "search") return target === "the project" ? "Searching the project" : `Searching ${target}`;
  if (kind === "edit") return `Editing ${paths.length === 1 ? paths[0]!.split("/").at(-1) : `${paths.length} files`}`;
  return callWords(tool, "Running");
}

