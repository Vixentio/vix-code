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

export interface Environment {
  state: "stopped" | "starting" | "running" | "failed";
  port: number;
  preview?: string;
  copy?: string;
  lines?: string[];
  /** What a start does now, or did when it failed: the project's packages come first. */
  step?: "installing";
  configured: boolean;
  stopOnIdle?: boolean;
  hibernating?: boolean;
  busy?: boolean;
  error?: string;
}

export const IDLE_MINUTES = 15;

export function environmentEvent(previous: Environment | undefined, params: Record<string, unknown>, configured: boolean): Environment | undefined {
  const { state, lines, copy, port, preview } = params;
  if (state !== "stopped" && state !== "starting" && state !== "running" && state !== "failed") return;
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return;
  const { step: before, ...rest } = previous ?? {};
  // A start that failed did so where it was.
  const step = state === "starting" && params.step === "installing" ? "installing" as const : state === "failed" ? before : undefined;
  return {
    ...rest, state, port, configured, error: undefined,
    hibernating: state === "stopped" && previous?.hibernating,
    copy: typeof copy === "string" ? copy : previous?.copy,
    preview: typeof preview === "string" ? preview : undefined,
    lines: state === "failed" && Array.isArray(lines) ? lines.filter(line => typeof line === "string") : undefined,
    ...(step ? { step } : {}),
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
