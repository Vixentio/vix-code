import type { StateWord } from "./words.ts";

export interface ProjectFile {
  sha256: string;
  include: string[];
  setup?: string;
  /** Runs in a lane's copy before the copy is removed (`teardownV1`). */
  teardown?: string;
  devCommand?: string;
  devPort?: number;
  checks?: string[];
}

export interface Inspection {
  file?: ProjectFile;
  trusted: boolean;
  /** `.vixentio/runs.json` as Rust read it (model/workspaces.ts), whether it's trusted, or why it can't be used. */
  runs?: import("./workspaces.ts").RunsFile;
  runsTrusted?: boolean;
  runsError?: string;
}

/** Why a start or a check didn't work, as far as the engine itself knows. Only `exited` is about the code. */
export const FAIL_KINDS = ["refused", "notStarted", "portTaken", "noAnswer", "timedOut", "exited"] as const;
export type FailKind = (typeof FAIL_KINDS)[number];
export const failKind = (value: unknown): { kind?: FailKind } => {
  const kind = FAIL_KINDS.find((each) => each === value);
  return kind ? { kind } : {};
};

export interface Environment {
  state: "stopped" | "starting" | "running" | "failed";
  port: number;
  preview?: string;
  copy?: string;
  lines?: string[];
  /** What a start does now, or did when it failed: the project's packages come first. */
  step?: "installing";
  /** Why it failed, when the engine says. */
  kind?: FailKind;
  configured: boolean;
  stopOnIdle?: boolean;
  hibernating?: boolean;
  busy?: boolean;
  error?: string;
  /** Which start this server is from: another number each time one comes up. */
  run?: number;
}

export const IDLE_MINUTES = 15;

export function environmentEvent(previous: Environment | undefined, params: Record<string, unknown>, configured: boolean): Environment | undefined {
  const { state, lines, copy, port, preview } = params;
  if (state !== "stopped" && state !== "starting" && state !== "running" && state !== "failed") return;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return;
  const { step: before, kind: _kind, ...rest } = previous ?? {};
  // A start that failed did so where it was.
  const step = state === "starting" && params.step === "installing" ? "installing" as const : state === "failed" ? before : undefined;
  return {
    ...rest, state, port, configured, error: undefined,
    hibernating: state === "stopped" && previous?.hibernating,
    copy: typeof copy === "string" ? copy : previous?.copy,
    preview: typeof preview === "string" ? preview : undefined,
    lines: state === "failed" && Array.isArray(lines) ? lines.filter(line => typeof line === "string") : undefined,
    ...(step ? { step } : {}),
    ...(state === "failed" ? failKind(params.kind) : {}),
  };
}

export function serverControls(env: Environment) {
  const status: StateWord = env.state === "running" ? { tone: "review", word: "Running" }
    : env.state === "starting" ? { tone: "running", word: "Starting" }
    : env.state === "failed" ? { tone: "failed", word: "Failed" }
    : { tone: "waiting", word: env.hibernating ? "Idle" : "Stopped" };
  const live = env.state === "running" || env.state === "starting";
  return {
    status,
    action: live ? "Stop" : env.configured ? "Start" : null,
    open: !!env.preview && env.state === "running",
    fallback: !!env.preview && !env.preview.endsWith(":7777"),
  };
}

/** The lane's environment said in one line over its conversation; the card under it holds the rest. */
export interface EnvironmentLine {
  name: string;
  /** The line shows the dev server's state, port, Open and Start or Stop. */
  server: boolean;
  /** What else it says: the setup, run actions and dependencies of a project without a dev server, or what waits. */
  detail: string | null;
  /** Something here needs the person (a crashed server, a refused start, a file that can't be used): the card opens
   *  by itself. */
  needs: boolean;
}

export function environmentLine({ env, pending = false, runs, dependencies, previewError }: {
  env?: Environment;
  /** The project file waits for the person's trust. */
  pending?: boolean;
  runs?: { file?: { actions: readonly unknown[] }; trusted: boolean; setup?: string; error?: string };
  /** The Dependencies row's word ("Shared"), when it has one. */
  dependencies?: string | null;
  previewError?: string | null;
}): EnvironmentLine | null {
  const server = !!env && (env.configured || pending);
  const actions = runs?.file?.actions.length ?? 0;
  const needs = (server && (env.state === "failed" || !!env.error)) || !!runs?.error || !!previewError;
  if (server) return { name: env.configured ? "Dev server" : "Environment", server, detail: pending ? "Review the project file in the thread to start." : null, needs };
  const parts = [
    runs?.setup ? "setup" : null,
    actions ? `${actions} run ${actions === 1 ? "action" : "actions"}` : null,
    dependencies ? `dependencies ${dependencies.toLowerCase()}` : null,
  ].filter(Boolean).join(", ");
  if (!parts && !runs?.error) return null;
  return { name: "Workspace", server, detail: parts ? parts[0]!.toUpperCase() + parts.slice(1) : null, needs };
}

const ENGINE_SAYS = /^The (?:dev server|dev command|project's|scripts) /;
const WENT_WRONG = [
  /^\s*(?:\[[^\]]{1,40}\]\s*)?(?:Uncaught\s+)?(?:[\w.]*(?:Error|Exception)|(?:Internal server )?error|fatal|panic)\b[^:]{0,60}:\s*\S/,
  /^\s*npm (?:error|ERR!) (?:Missing|Could not|could not|Cannot|Unsupported|Invalid)\b/,
  /\S: (?:command not found|not found|No such file or directory|[Pp]ermission denied)\s*$/,
];

/** Why a dev server didn't start, in one line: what the engine found (it never answered, it uses another port), else what
 *  the program's own last lines say went wrong ("Error: no such file: settings.json"); null when neither does. One that
 *  never answered can be a watcher sitting on a crash, so its last error comes along. */
export function whyItFailed(lines: readonly string[] | undefined): string | null {
  const engine = lines?.findLast((each) => ENGINE_SAYS.test(each))?.trim();
  const wrong = lines?.findLast((each) => WENT_WRONG.some((said) => said.test(each)))?.trim().replace(/^(?:npm (?:error|ERR!)|(?:Uncaught\s+)?(?:Error|error):)\s*/, "");
  const why = engine && wrong && /didn.t answer/.test(engine) ? `${engine} Its last error: ${wrong}` : engine ?? wrong;
  return why ? why.slice(0, 240) : null;
}
