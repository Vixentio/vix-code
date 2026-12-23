// Cloud environments (cloudEnvironments.ts, 20261219110000_cloud_environments.sql): a team project's cloud setup
// recipe (install steps as plain words, variable names whose values live in project secrets, services and idle sleep),
// its template build status, and a cloud run's power and template origin. Pure parsing, validation and wording.

import type { Tone } from "@vixentio/ui";

import { formatVix } from "./cloud.ts";

type Row = Record<string, unknown>;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A recipe install step: plain words run as `env <words>`, never a shell line. */
export const STEP_PATTERN = /^[A-Za-z0-9_./:=@+,-]{1,64}( [A-Za-z0-9_./:=@+,-]{1,64}){0,15}$/;
/** A variable name in the recipe (`private.cloud_recipe_ok`). */
export const ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]{0,63}$/;
export const SERVICES = ["postgres", "redis", "mysql", "mongodb"] as const;
export type Service = (typeof SERVICES)[number];
export const SERVICE_NAMES: Record<Service, string> = {
  postgres: "PostgreSQL",
  redis: "Redis",
  mysql: "MySQL",
  mongodb: "MongoDB",
};
export const RECIPE_LIMITS = { steps: 8, names: 50, services: 4 } as const;
/** Idle minutes before a cloud run sleeps; 0 means never. */
export const IDLE_CHOICES = [0, 5, 10, 15, 30, 60, 120] as const;

export type TemplateFailure =
  | "install_failed"
  | "dev_server_failed"
  | "not_verified"
  | "launch_failed"
  | "timed_out"
  | "snapshot_failed";

export interface Person {
  userId: string;
  name: string;
}

export interface CloudRecipe {
  installSteps: string[];
  envNames: string[];
  services: Service[];
}

export interface CloudTemplate {
  build: string;
  sizeBytes: number | null;
  expiresAt: string | null;
  stepSeconds: number[] | null;
  builtBy: Person | null;
  builtAt: string | null;
  costMilli: number | null;
  /** Ready, on this host release, matching the current recipe. */
  usable: boolean;
  /** Ready, but recipe or host release changed since. */
  stale: boolean;
}

export interface CloudTemplateBuild {
  build: string;
  state: "building" | "failed";
  failure: TemplateFailure | null;
  failedStep: number | null;
  startedBy: Person | null;
  startedAt: string | null;
  finishedAt: string | null;
  costMilli: number | null;
}

export interface CloudEnvironment extends CloudRecipe {
  project: string;
  /** Names in the recipe that have no project secret yet (never values). */
  missingNames: string[];
  idleSleepMinutes: number;
  idleSleepDefault: boolean;
  suggested: (CloudRecipe & { at: string | null }) | null;
  updatedBy: Person | null;
  updatedAt: string | null;
  template: CloudTemplate | null;
  lastBuild: CloudTemplateBuild | null;
  templatesAvailable: boolean;
  sleepAvailable: boolean | null;
}

export type RunPowerState = "awake" | "sleeping" | "asleep" | "waking" | "ended";

export interface CloudRunPower {
  run: string;
  power: RunPowerState;
  sleepCapable: boolean;
  previewAvailable: boolean;
  awakeSeconds: number;
  timeoutSeconds: number;
  sessions: number;
  sleptAt: string | null;
  idleSince: string | null;
  wokenBy: Person | null;
  wakeReason: string | null;
  fromTemplate: boolean;
  idleSleepMinutes: number | null;
  costMilli: number | null;
  canWake: boolean;
}

export interface CloudEnvironmentDraft extends CloudRecipe {
  /** Null uses the server default (10 idle minutes); 0 means never sleep; 5..120 idle minutes. */
  idleSleepMinutes: number | null;
}

const FAILURES: readonly TemplateFailure[] = [
  "install_failed",
  "dev_server_failed",
  "not_verified",
  "launch_failed",
  "timed_out",
  "snapshot_failed",
];
const POWERS: readonly RunPowerState[] = ["awake", "sleeping", "asleep", "waking", "ended"];

function isObject(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function uuid(value: unknown): string | null {
  return typeof value === "string" && uuidPattern.test(value) ? value.toLowerCase() : null;
}
function date(value: unknown): string | null {
  return typeof value === "string" && value.length <= 64 && !Number.isNaN(Date.parse(value)) ? value : null;
}
function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function words(value: unknown, pattern: RegExp, limit: number): string[] {
  if (!Array.isArray(value)) return [];
  const kept: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.length <= 200 && pattern.test(item) && !kept.includes(item)) {
      kept.push(item);
      if (kept.length >= limit) break;
    }
  }
  return kept;
}
function person(row: Row, idKey: string, nameKey: string): Person | null {
  const id = uuid(row[idKey]);
  if (!id) return null;
  const name = typeof row[nameKey] === "string" ? [...(row[nameKey] as string).replace(/\s+/g, " ").trim()].slice(0, 100).join("") : "";
  return { userId: id, name };
}
function recipeOf(row: Row): CloudRecipe {
  return {
    installSteps: words(row.installSteps, STEP_PATTERN, RECIPE_LIMITS.steps),
    envNames: words(row.envNames, ENV_NAME_PATTERN, RECIPE_LIMITS.names),
    services: words(row.services, /^(postgres|redis|mysql|mongodb)$/, RECIPE_LIMITS.services) as Service[],
  };
}
function stepSecondsOf(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 9) return null;
  const kept: number[] = [];
  for (const item of value) {
    const n = count(item);
    if (n === null || n > 3600) return null;
    kept.push(n);
  }
  return kept;
}
function invalid(): never {
  throw { reason: "invalid_answer" };
}

// MARK: - Parsers

export function parseCloudEnvironment(answer: unknown): CloudEnvironment {
  const raw = isObject(answer) && isObject(answer.environment) ? answer.environment : answer;
  if (!isObject(raw)) invalid();
  const project = uuid(raw.project);
  if (!project) invalid();
  const idle = count(raw.idleSleepMinutes);
  const s = isObject(raw.suggested) ? raw.suggested : null;
  const t = isObject(raw.template) ? raw.template : null;
  const b = isObject(raw.lastBuild) ? raw.lastBuild : null;
  const tBuild = t ? uuid(t.build) : null;
  const bBuild = b ? uuid(b.build) : null;
  return {
    project,
    ...recipeOf(raw),
    missingNames: words(raw.missingNames, ENV_NAME_PATTERN, RECIPE_LIMITS.names),
    idleSleepMinutes: idle !== null && idle <= 120 ? idle : 10,
    idleSleepDefault: raw.idleSleepDefault === true,
    suggested: s ? { ...recipeOf(s), at: date(s.at) } : null,
    updatedBy: person(raw, "updatedBy", "updatedByName"),
    updatedAt: date(raw.updatedAt),
    template: t && tBuild ? {
      build: tBuild,
      sizeBytes: count(t.sizeBytes),
      expiresAt: date(t.expiresAt),
      stepSeconds: stepSecondsOf(t.stepSeconds),
      builtBy: person(t, "builtBy", "builtByName"),
      builtAt: date(t.builtAt),
      costMilli: count(t.costMilli),
      usable: t.usable === true,
      stale: t.stale === true,
    } : null,
    lastBuild: b && bBuild && (b.state === "building" || b.state === "failed") ? {
      build: bBuild,
      state: b.state,
      failure: FAILURES.includes(b.failure as TemplateFailure) ? (b.failure as TemplateFailure) : null,
      failedStep: count(b.failedStep),
      startedBy: person(b, "startedBy", "startedByName"),
      startedAt: date(b.startedAt),
      finishedAt: date(b.finishedAt),
      costMilli: count(b.costMilli),
    } : null,
    templatesAvailable: raw.templatesAvailable === true,
    sleepAvailable: typeof raw.sleepAvailable === "boolean" ? raw.sleepAvailable : null,
  };
}

export function parseRunPower(answer: unknown): CloudRunPower {
  const raw = isObject(answer) && isObject(answer.power) ? answer.power : answer;
  if (!isObject(raw)) invalid();
  const run = uuid(raw.run);
  if (!run || !POWERS.includes(raw.power as RunPowerState)) invalid();
  const reason = typeof raw.wakeReason === "string" && ["person", "steer", "review", "preview", "public_link"].includes(raw.wakeReason)
    ? raw.wakeReason
    : null;
  return {
    run,
    power: raw.power as RunPowerState,
    sleepCapable: raw.sleepCapable === true,
    previewAvailable: raw.previewAvailable === true,
    awakeSeconds: count(raw.awakeSeconds) ?? 0,
    timeoutSeconds: count(raw.timeoutSeconds) ?? 0,
    sessions: count(raw.sessions) ?? 1,
    sleptAt: date(raw.sleptAt),
    idleSince: date(raw.idleSince),
    wokenBy: person(raw, "wokenBy", "wokenByName"),
    wakeReason: reason,
    fromTemplate: raw.fromTemplate === true,
    idleSleepMinutes: count(raw.idleSleepMinutes),
    costMilli: count(raw.costMilli),
    canWake: raw.canWake === true,
  };
}

// MARK: - Validation & Rights

export function parseLines(text: string): string[] {
  return text.split("\n").map((line) => line.trim()).filter(Boolean);
}

/** Only the team's owner may edit the project's cloud environment (`cloud_owner_only` in SQL). */
export function canEditEnvironment(role: string): boolean {
  return role === "owner";
}

export function isDefaultEnvironment(env: CloudEnvironment): boolean {
  return env.installSteps.length === 0
    && env.envNames.length === 0
    && env.services.length === 0
    && env.idleSleepDefault;
}

export const DEFAULT_DRAFT: CloudEnvironmentDraft = {
  installSteps: [],
  envNames: [],
  services: [],
  idleSleepMinutes: null,
};

export function recipeProblem(value: CloudRecipe & { idleSleepMinutes?: number | null }): string | null {
  if (value.installSteps.length > RECIPE_LIMITS.steps) return `At most ${RECIPE_LIMITS.steps} install steps.`;
  const step = value.installSteps.find((s) => s.length > 200 || !STEP_PATTERN.test(s));
  if (step !== undefined) {
    return `“${step.slice(0, 40)}” isn’t plain words: avoid &&, ;, |, quotes or $ (each step runs on its own, not in a shell).`;
  }
  if (new Set(value.installSteps).size !== value.installSteps.length) return "List each install step once.";
  if (value.envNames.length > RECIPE_LIMITS.names) return `At most ${RECIPE_LIMITS.names} variable names.`;
  const name = value.envNames.find((n) => !ENV_NAME_PATTERN.test(n));
  if (name !== undefined) {
    return `“${name.slice(0, 40)}” isn’t a variable name: use capital letters, digits and underscores, not starting with a digit.`;
  }
  if (new Set(value.envNames).size !== value.envNames.length) return "List each variable name once.";
  if (value.services.length > RECIPE_LIMITS.services || new Set(value.services).size !== value.services.length) {
    return "Choose each service once.";
  }
  if (value.services.some((s) => !SERVICES.includes(s))) return "Choose only supported services.";
  const idle = value.idleSleepMinutes;
  if (idle !== undefined && idle !== null && idle !== 0 && (!Number.isInteger(idle) || idle < 5 || idle > 120)) {
    return "Sleep after 5 to 120 idle minutes, or never.";
  }
  return null;
}

// MARK: - Words

export function idleWord(minutes: number, isDefault = false): string {
  const base = minutes === 0
    ? "Never"
    : minutes < 60
      ? `After ${minutes} idle minutes`
      : `After ${minutes / 60} idle ${minutes === 60 ? "hour" : "hours"}`;
  return isDefault ? `${base} (default)` : base;
}

export function buildFailureReason(build: CloudTemplateBuild): string {
  switch (build.failure) {
    case "install_failed":
      return build.failedStep ? `Install step ${build.failedStep} failed` : "An install step failed";
    case "dev_server_failed":
      return "The dev server didn’t answer";
    case "timed_out":
      return "The build timed out";
    case "launch_failed":
      return "The build host couldn’t start";
    case "snapshot_failed":
      return "The template snapshot couldn’t be saved";
    default:
      return "The build couldn’t verify the project";
  }
}

export function templateStatus(env: CloudEnvironment): { tone: Tone; word: string } {
  if (env.lastBuild?.state === "building") return { tone: "running", word: "Building" };
  if (env.lastBuild?.state === "failed") return { tone: "failed", word: "Build failed" };
  if (!env.template) return { tone: "draft", word: "No template" };
  if (env.template.stale) return { tone: "waiting", word: "Out of date" };
  return { tone: "review", word: "Ready" };
}

export function templateDetailLine(env: CloudEnvironment): string {
  if (env.lastBuild?.state === "building") return "Building the template snapshot now…";
  if (env.lastBuild?.state === "failed") {
    const why = buildFailureReason(env.lastBuild);
    return env.template?.usable
      ? `${why}. New cloud runs still start from the previous template.`
      : `${why}. New cloud runs install from scratch until it’s fixed.`;
  }
  if (!env.template) {
    return env.templatesAvailable
      ? "No template built yet. Every cloud run installs from scratch."
      : "Vixentio can’t build templates yet, so every cloud run installs from scratch.";
  }
  const size = env.template.sizeBytes !== null ? ` · ${(env.template.sizeBytes / 1e9).toFixed(1)} GB` : "";
  const cost = env.template.costMilli !== null ? ` · ${formatVix(env.template.costMilli)}` : "";
  if (env.template.stale) {
    return `Out of date (the recipe or cloud host changed)${size}. Rebuild to use it on new runs.`;
  }
  const built = env.template.builtAt ? new Date(env.template.builtAt).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "recently";
  return `Built ${built}${size}${cost}. New cloud runs start from this snapshot.`;
}

/** Warning shown on New request before starting a cloud run when the project's last environment build failed. */
export function environmentFailedWarning(env: CloudEnvironment | null | undefined, projectName: string): string | null {
  if (!env || env.lastBuild?.state !== "failed") return null;
  const why = buildFailureReason(env.lastBuild);
  return env.template?.usable
    ? `${projectName}’s latest cloud environment build failed (${why}). New cloud runs will use the previous template.`
    : `${projectName}’s cloud environment build failed (${why}). New cloud runs will install from scratch until it’s fixed.`;
}

/** Compact one-line summary for routine details, triggers and cloud runs. */
export function environmentBadgeSummary(env: CloudEnvironment): string {
  const parts: string[] = [];
  if (env.lastBuild?.state === "failed") {
    parts.push(env.template?.usable ? "Build failed · previous template" : "Build failed · installs from scratch");
  } else if (env.lastBuild?.state === "building") {
    parts.push("Template building");
  } else if (env.template?.usable) {
    parts.push("Template ready");
  } else if (env.template?.stale) {
    parts.push("Template out of date");
  } else if (isDefaultEnvironment(env)) {
    parts.push("Default · installs from scratch");
  } else {
    parts.push("Custom · installs from scratch");
  }
  if (env.installSteps.length > 0 && env.lastBuild?.state !== "failed") {
    parts.push(`${env.installSteps.length} install ${env.installSteps.length === 1 ? "step" : "steps"}`);
  }
  if (env.services.length > 0 && env.lastBuild?.state !== "failed") {
    parts.push(env.services.map((s) => SERVICE_NAMES[s]).join(", "));
  }
  return parts.join(" · ");
}

/** One line describing which environment a cloud run is using. */
export function runEnvironmentSummary(power: CloudRunPower | null | undefined, env: CloudEnvironment | null | undefined): string | null {
  const parts: string[] = [];
  if (power) {
    parts.push(power.fromTemplate ? "Started from template" : "Installed from scratch");
  }
  if (env) {
    if (!power) parts.push(environmentBadgeSummary(env));
    else {
      if (env.installSteps.length > 0) {
        parts.push(`${env.installSteps.length} install ${env.installSteps.length === 1 ? "step" : "steps"}`);
      }
      if (env.services.length > 0) parts.push(env.services.map((s) => SERVICE_NAMES[s]).join(", "));
    }
  }
  return parts.length ? parts.join(" · ") : null;
}

export function notOnServer(error: unknown): boolean {
  const reason = typeof error === "object" && error !== null ? (error as { reason?: string }).reason : undefined;
  return reason === "unknown_action" || reason === "invalid_action";
}

export function cloudEnvironmentWords(error: unknown): string | null {
  const reason = typeof error === "object" && error !== null ? (error as { reason?: string }).reason : undefined;
  switch (reason) {
    case "cloud_owner_only":
      return "Only the team’s owner can change this project’s cloud environment.";
    case "cloud_not_enabled":
      return "Cloud runs aren’t turned on for this project yet.";
    case "invalid_environment":
      return "Check the install steps, variable names and idle sleep setting.";
    case "template_recipe_empty":
      return "Add at least one install step or a dev server before building a template.";
    case "template_build_running":
      return "A template build is already running for this project.";
    case "template_build_limit":
      return "This project has reached its daily limit of 10 template builds.";
    case "cloud_templates_unavailable":
      return "Vixentio can’t build templates yet.";
    case "not_cloud_run":
      return "This run isn’t a cloud run.";
    default:
      return null;
  }
}
