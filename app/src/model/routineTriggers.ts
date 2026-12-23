// Event triggers for routines (triggers/actions.ts, triggers/routines.ts, 20270215000000_routines.sql):
// GitHub events (`github_issue`, `ci_failure`, `review_comments`) and webhook routines (`webhook`), their recent
// deliveries with skip reasons, and one-time webhook secret handling (never stored or logged).

import type { Tone } from "@vixentio/ui";

import { codeWord, type AutoStart, type AutoStartTarget, type Outcome } from "./bots.ts";

type Row = Record<string, unknown>;

export type EventTriggerKind = "github_issue" | "ci_failure" | "review_comments" | "webhook";
export type AnyTriggerKind = EventTriggerKind | "schedule";

export const EVENT_TRIGGER_KINDS: readonly EventTriggerKind[] = [
  "github_issue",
  "ci_failure",
  "review_comments",
  "webhook",
];
export const GITHUB_TRIGGER_KINDS: readonly EventTriggerKind[] = [
  "github_issue",
  "ci_failure",
  "review_comments",
];
export const ALL_TRIGGER_KINDS: readonly AnyTriggerKind[] = [...EVENT_TRIGGER_KINDS, "schedule"];

export const MAXIMUM_LABEL = 50;
export const MAXIMUM_TITLE = 200;
export const MAXIMUM_BRIEF = 3_000;
export const MAXIMUM_TRIGGER_CONFIG = 6_000;

export interface GitHubIssueConfig { label: string; mentions: boolean }
export interface CiFailureConfig { branches: "vixentio" | "pull_requests" }
export interface ReviewCommentsConfig { includeComments: boolean }
export interface WebhookConfig { title: string; brief: string }

export type EventTriggerConfig =
  | { kind: "github_issue"; config: GitHubIssueConfig }
  | { kind: "ci_failure"; config: CiFailureConfig }
  | { kind: "review_comments"; config: ReviewCommentsConfig }
  | { kind: "webhook"; config: WebhookConfig };

export interface EventTrigger {
  id: string;
  share: string;
  project: string;
  kind: EventTriggerKind;
  enabled: boolean;
  config: Record<string, unknown>;
  owner: string | null;
  ownerName: string;
  autoStart: AutoStart | null;
  pausedReason: string | null;
  pausedBy: string | null;
  pausedByName: string;
  hasSecret: boolean | null;
  lastFiredAt: string | null;
  today: { made: number; skipped: number };
}

export interface TriggerDelivery {
  id: string;
  trigger: string;
  kind: AnyTriggerKind;
  outcome: Outcome;
  code: string | null;
  label: string;
  url: string | null;
  work: string | null;
  workTitle: string;
  start: string | null;
  startCode: string | null;
  at: string | null;
}

export interface ProjectTriggers {
  share: string;
  project: string;
  triggers: EventTrigger[];
  deliveries: TriggerDelivery[];
  repository: string | null;
  canEdit: boolean;
  canAutoStart: boolean;
  /** Base address for routine webhooks (`<functions>/routine-webhook`), never carrying a secret. */
  webhookBase: string | null;
}

export interface EventTriggerRights {
  canEdit: boolean;
  canPause: boolean;
  canResume: boolean;
  canRotateSecret: boolean;
  canDelete: boolean;
  why: string | null;
}

export interface WebhookSecretReveal {
  triggerId: string;
  title: string;
  secret: string;
  endpoint: string | null;
}

const uuidShape = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const secretShape = /^vxr_[A-Za-z0-9_-]{43}$/;
const repoShape = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const OUTCOMES: readonly Outcome[] = ["created", "duplicate", "already_open", "rate_limited", "refused", "paused"];
const TARGETS: readonly AutoStartTarget[] = ["cloud", "runners", "playbook", "plan"];
const MAXIMUM_ROWS = 200;

function isObject(value: unknown): value is Row {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function uuid(value: unknown): string | null {
  return typeof value === "string" && uuidShape.test(value) ? value.toLowerCase() : null;
}
function text(value: unknown, limit: number): string {
  return typeof value === "string" ? [...value.replace(/\s+/g, " ").trim()].slice(0, limit).join("") : "";
}
function code(value: unknown): string | null {
  return typeof value === "string" && /^[a-z][a-z_]{1,40}$/.test(value) ? value : null;
}
function date(value: unknown): string | null {
  return typeof value === "string" && value.length <= 64 && !Number.isNaN(Date.parse(value)) ? value : null;
}
function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}
function httpsUrl(value: unknown): string | null {
  return typeof value === "string" && /^https:\/\/[^\s"<>]{1,300}$/.test(value) ? value : null;
}
function webhookBaseUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\/+$/, "");
  if (/^https:\/\/[^\s"<>]{1,300}$/.test(trimmed)) return trimmed;
  if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?\/[^\s"<>]{1,200}$/.test(trimmed)) return trimmed;
  return null;
}
function invalid(): never {
  throw { reason: "invalid_answer" };
}

function autoStartOf(value: unknown): AutoStart | null {
  if (!isObject(value)) return null;
  const target = TARGETS.find((t) => t === value.target);
  if (!target) return null;
  return {
    target,
    capMilli: typeof value.capMilli === "number" && Number.isSafeInteger(value.capMilli) ? value.capMilli : null,
    playbookTitle: text(value.playbookTitle, 120),
  };
}

// MARK: - Parsers

export function parseEventTrigger(row: unknown, share: string, project: string): EventTrigger | null {
  if (!isObject(row)) return null;
  const id = uuid(row.id);
  const kind = EVENT_TRIGGER_KINDS.find((k) => k === row.kind);
  if (!id || !kind || typeof row.enabled !== "boolean" || !isObject(row.config)) return null;
  const today = isObject(row.today) ? row.today : {};
  return {
    id,
    share,
    project,
    kind,
    enabled: row.enabled,
    config: row.config,
    owner: uuid(row.owner),
    ownerName: text(row.ownerName, 100),
    autoStart: autoStartOf(row.autoStart),
    pausedReason: code(row.pausedReason),
    pausedBy: uuid(row.pausedBy),
    pausedByName: text(row.pausedByName, 100),
    hasSecret: typeof row.hasSecret === "boolean" ? row.hasSecret : null,
    lastFiredAt: date(row.lastFiredAt),
    today: { made: count(today.made), skipped: count(today.skipped) },
  };
}

export function parseTriggerDelivery(row: unknown): TriggerDelivery | null {
  if (!isObject(row)) return null;
  const id = uuid(row.id);
  const trigger = uuid(row.trigger);
  const kind = ALL_TRIGGER_KINDS.find((k) => k === row.kind);
  const outcome = OUTCOMES.find((o) => o === row.outcome);
  if (!id || !trigger || !kind || !outcome) return null;
  const source = isObject(row.source) ? row.source : {};
  return {
    id,
    trigger,
    kind,
    outcome,
    code: code(row.code),
    label: text(source.label, 120),
    url: httpsUrl(source.url),
    work: uuid(row.work),
    workTitle: text(row.workTitle, 200),
    start: code(row.start),
    startCode: code(row.startCode),
    at: date(row.at),
  };
}

export function parseProjectTriggers(answer: unknown, share: string, project: string): ProjectTriggers {
  if (!isObject(answer) || !Array.isArray(answer.triggers) || !Array.isArray(answer.events)) invalid();
  const triggers = answer.triggers
    .slice(0, MAXIMUM_ROWS)
    .map((row) => parseEventTrigger(row, share, project))
    .filter((t): t is EventTrigger => t !== null);
  const deliveries = answer.events
    .slice(0, MAXIMUM_ROWS)
    .map(parseTriggerDelivery)
    .filter((e): e is TriggerDelivery => e !== null);
  const repository = typeof answer.repository === "string" && repoShape.test(answer.repository) ? answer.repository : null;
  return {
    share,
    project,
    triggers,
    deliveries,
    repository,
    canEdit: answer.canEdit === true,
    canAutoStart: answer.canAutoStart === true,
    webhookBase: webhookBaseUrl(answer.webhookBase),
  };
}

/** Validates a one-time webhook secret returned by `triggerSet` or `routineWebhookRotate`. */
export function parseOneTimeSecret(answer: unknown): string | null {
  if (!isObject(answer) || typeof answer.secret !== "string") return null;
  return secretShape.test(answer.secret) ? answer.secret : null;
}

/** Constructs the routine's webhook endpoint address (the secret never goes in the URL). */
export function webhookEndpoint(webhookBase: string | null, triggerId: string): string | null {
  const base = webhookBaseUrl(webhookBase);
  const id = uuid(triggerId);
  return base && id ? `${base}/${id}` : null;
}

/** A `curl` snippet using an environment variable so the secret is never pasted into a command line. */
export function webhookCurlExample(endpoint: string): string {
  return `curl -X POST "${endpoint}" \\\n  -H "Authorization: Bearer $VIXENTIO_ROUTINE_SECRET" \\\n  -H "Idempotency-Key: $(uuidgen)" \\\n  -H "Content-Type: application/json" \\\n  -d '{"context": "What happened, in a few words"}'`;
}

// MARK: - Validation & Defaults

export function defaultEventConfig(kind: EventTriggerKind): EventTriggerConfig {
  switch (kind) {
    case "github_issue":
      return { kind: "github_issue", config: { label: "vixentio", mentions: true } };
    case "ci_failure":
      return { kind: "ci_failure", config: { branches: "vixentio" } };
    case "review_comments":
      return { kind: "review_comments", config: { includeComments: false } };
    case "webhook":
      return { kind: "webhook", config: { title: "", brief: "" } };
  }
}

export function eventConfigFromTrigger(trigger: EventTrigger): EventTriggerConfig {
  const c = trigger.config;
  switch (trigger.kind) {
    case "github_issue":
      return {
        kind: "github_issue",
        config: {
          label: typeof c.label === "string" && c.label.trim() ? c.label.trim() : "vixentio",
          mentions: c.mentions !== false,
        },
      };
    case "ci_failure":
      return {
        kind: "ci_failure",
        config: { branches: c.branches === "pull_requests" ? "pull_requests" : "vixentio" },
      };
    case "review_comments":
      return {
        kind: "review_comments",
        config: { includeComments: c.includeComments === true },
      };
    case "webhook":
      return {
        kind: "webhook",
        config: {
          title: typeof c.title === "string" ? c.title : "",
          brief: typeof c.brief === "string" ? c.brief : "",
        },
      };
  }
}

const characters = (value: string) => [...value].length;
const hasControls = (value: string) => [...value].some((c) => /[\u0000-\u001f\u007f-\u009f]/.test(c));

export function eventTriggerConfigBody(draft: EventTriggerConfig): Record<string, unknown> {
  switch (draft.kind) {
    case "github_issue":
      return { label: draft.config.label.trim(), mentions: draft.config.mentions };
    case "ci_failure":
      return { branches: draft.config.branches };
    case "review_comments":
      return { includeComments: draft.config.includeComments };
    case "webhook":
      return { title: draft.config.title.trim(), brief: draft.config.brief.trim() };
  }
}

export function eventTriggerProblem(draft: EventTriggerConfig, repository: string | null): string | null {
  if (GITHUB_TRIGGER_KINDS.includes(draft.kind) && !repository) {
    return "Link a GitHub repository for this project first.";
  }
  switch (draft.kind) {
    case "github_issue": {
      const label = draft.config.label.trim();
      if (!label) return "Give the GitHub label to match.";
      if (characters(label) > MAXIMUM_LABEL) return `Keep the label to ${MAXIMUM_LABEL} characters.`;
      if (hasControls(label)) return "Keep the label on one line.";
      return null;
    }
    case "ci_failure":
      return draft.config.branches === "vixentio" || draft.config.branches === "pull_requests"
        ? null
        : "Choose which pull requests to watch.";
    case "review_comments":
      return null;
    case "webhook": {
      const title = draft.config.title.trim();
      const brief = draft.config.brief.trim();
      if (!title) return "Give it a title: the title of each request it makes.";
      if (characters(title) > MAXIMUM_TITLE) return `Keep the title to ${MAXIMUM_TITLE} characters.`;
      if (hasControls(title)) return "Keep the title on one line.";
      if (!brief) return "Say what the agent should do each time.";
      if (characters(brief) > MAXIMUM_BRIEF) return `Keep the brief to ${MAXIMUM_BRIEF.toLocaleString("en-US")} characters.`;
      if ([...brief].some((c) => c !== "\n" && c !== "\r" && c !== "\t" && hasControls(c))) {
        return "The brief holds a character that can’t be saved. Take it out.";
      }
      if (JSON.stringify(eventTriggerConfigBody(draft)).length > MAXIMUM_TRIGGER_CONFIG) {
        return "The brief is too long once saved. Shorten it a little.";
      }
      return null;
    }
  }
}

// MARK: - Rights

export function eventTriggerRights(
  trigger: EventTrigger,
  role: string,
  userId: string | null,
  canEdit: boolean,
): EventTriggerRights {
  if (!canEdit) {
    return {
      canEdit: false,
      canPause: false,
      canResume: false,
      canRotateSecret: false,
      canDelete: false,
      why: "Only the team’s editors and owner can change triggers.",
    };
  }
  const mine = (!!userId && trigger.owner === userId) || role === "owner";
  const isWebhook = trigger.kind === "webhook";
  // Any editor may pause a webhook routine (`routine_pause`); GitHub triggers pause via `triggerSet` (owner/team owner).
  const canPause = trigger.enabled && (isWebhook ? true : mine && !trigger.autoStart);
  if (!mine) {
    return {
      canEdit: false,
      canPause,
      canResume: false,
      canRotateSecret: false,
      canDelete: false,
      why: "Only its owner or the team’s owner changes it.",
    };
  }
  if (trigger.autoStart) {
    return {
      canEdit: false,
      canPause: trigger.enabled && isWebhook,
      canResume: false,
      canRotateSecret: isWebhook,
      canDelete: true,
      why: "It runs by itself, so its settings are changed on the web.",
    };
  }
  return {
    canEdit: true,
    canPause,
    canResume: !trigger.enabled,
    canRotateSecret: isWebhook,
    canDelete: true,
    why: null,
  };
}

// MARK: - Words

export const TRIGGER_KIND_TITLES: Record<AnyTriggerKind, string> = {
  github_issue: "GitHub issues",
  ci_failure: "Failed checks",
  review_comments: "Review comments",
  webhook: "Webhook",
  schedule: "Schedule",
};

export const TRIGGER_KIND_DETAILS: Record<EventTriggerKind, string> = {
  github_issue: "An issue with the chosen label, or an @vixentio comment on one, makes a Draft.",
  ci_failure: "A failed check on a pull request makes a Draft to fix it, one at a time per branch.",
  review_comments: "Requested changes on a pull request Vixentio opened make a Draft to address them.",
  webhook: "Calls to this routine’s endpoint with its secret header make a Draft.",
};

export function triggerTitle(trigger: EventTrigger): string {
  if (trigger.kind === "webhook") {
    const t = typeof trigger.config.title === "string" ? trigger.config.title.trim() : "";
    return t || "Webhook routine";
  }
  return TRIGGER_KIND_TITLES[trigger.kind];
}

export function triggerFilterSummary(trigger: EventTrigger): string {
  const c = trigger.config;
  switch (trigger.kind) {
    case "github_issue": {
      const label = typeof c.label === "string" && c.label.trim() ? c.label.trim() : "vixentio";
      return c.mentions === false ? `Issues labeled ${label}` : `Issues labeled ${label}, and @vixentio comments`;
    }
    case "ci_failure":
      return c.branches === "pull_requests"
        ? "Failed checks on any pull request"
        : "Failed checks on Vixentio’s pull requests";
    case "review_comments":
      return c.includeComments === true
        ? "Requested changes and comments on Vixentio’s pull requests"
        : "Requested changes on Vixentio’s pull requests";
    case "webhook":
      return trigger.hasSecret === false ? "Webhook · no secret set" : "Webhook · Bearer secret required";
  }
}

export function triggerPausedLine(trigger: EventTrigger): string | null {
  if (trigger.enabled) return null;
  if (trigger.pausedReason === "trigger_owner_not_allowed") {
    return "Paused: its owner can’t own work here any more";
  }
  if (trigger.pausedReason) return `Paused: ${codeWord(trigger.pausedReason)}`;
  if (trigger.pausedByName) return `Paused by ${trigger.pausedByName}`;
  return "Paused";
}

export function deliveryOutcomeWord(event: TriggerDelivery): string {
  switch (event.outcome) {
    case "created":
      if (event.start === "started") return "Made a Draft and started it";
      if (event.start === "pending") return "Made a Draft; starting";
      if (event.start === "start_failed") return `Made a Draft; not started: ${codeWord(event.startCode)}`;
      return "Made a Draft";
    case "duplicate":
      return "Skipped: already made";
    case "already_open":
      return "Skipped: the last request is still open";
    case "rate_limited":
      return event.code === "team_rate_limited" ? "Skipped: the team’s daily limit" : "Skipped: rate limit reached";
    case "refused":
      return `Skipped: ${codeWord(event.code)}`;
    case "paused":
      return `Paused: ${codeWord(event.code)}`;
  }
}

export function deliveryTone(event: TriggerDelivery): Tone {
  if (event.outcome === "created") {
    if (event.start === "start_failed") return "failed";
    if (event.start === "pending") return "waiting";
    if (event.start === "started") return "running";
    return "review";
  }
  if (event.outcome === "paused" || event.outcome === "refused") return "waiting";
  return "done";
}

export function triggerFailureWords(error: unknown): string | null {
  const reason = typeof error === "object" && error !== null ? (error as { reason?: string }).reason : undefined;
  switch (reason) {
    case "trigger_repository_required":
      return "Choose this project’s GitHub repository first.";
    case "trigger_exists":
      return "This project already has that trigger. Edit the existing one instead.";
    case "too_many_triggers":
      return "A project can have at most 10 schedule routines and 10 webhook routines.";
    case "trigger_owner_only":
      return "Only its owner or the team’s owner changes it.";
    case "trigger_auto_start_owner_only":
      return "Only the team’s owner changes auto-start on the web.";
    case "runs_by_itself":
      return "It runs by itself, so its settings are changed on the web.";
    case "secret_in_text":
      return "The title or brief looks like it holds a secret. Take it out, then save again.";
    case "invalid_trigger":
      return "Check the trigger settings and try again.";
    case "routine_paused":
      return "This routine is paused. Resume it first.";
    case "routine_not_found":
    case "trigger_not_found":
      return "This trigger is gone. Refresh to see the latest list.";
    default:
      return null;
  }
}
