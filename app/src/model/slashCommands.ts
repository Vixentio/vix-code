// The composer's `/` (gap 2.17): project commands and skills, personal commands and skills ("Yours"), and the team's
// saved prompts ("Team"). Pure model: parses Rust's bounded answers defensively, merges and filters fast (200+
// commands stay instant), expands `$ARGUMENTS` / `$1..$9` / `{{args}}` visibly into the composer, and keeps every
// user-facing word plain (no em dashes, no exclamation marks).

import type { TeamPrompt } from "./teamSetup.ts";

export type SlashSourceKind = "project" | "user" | "team";
export type SlashItemKind = "command" | "skill" | "prompt";

export type SlashTarget =
  | { kind: "project"; project: string }
  | { kind: "lane"; thread: string };

export interface SlashItem {
  /** Opaque id: Rust's id for project/personal items, or `team:<uuid>` for team prompts. */
  id: string;
  /** Command or skill name without the leading `/` (e.g. `frontend:audit`), or the team prompt's name. */
  name: string;
  /** One-line description from frontmatter or first line, or the team prompt's preview. */
  description: string;
  /** Optional argument hint from frontmatter (e.g. `[file or area]`). */
  argumentHint: string | null;
  /** Where it comes from: Project, Yours, or Team. */
  source: SlashSourceKind;
  /** Command, skill, or saved team prompt. */
  kind: SlashItemKind;
  /** Inline body for team prompts; project and personal items are read on demand by id. */
  body?: string;
}

export interface SlashBody {
  id: string;
  body: string;
  hasShell: boolean;
  truncated: boolean;
}

export const SOURCE_LABEL: Record<SlashSourceKind, string> = {
  project: "Project",
  user: "Yours",
  team: "Team",
};

const SOURCE_RANK: Record<SlashSourceKind, number> = {
  project: 0,
  user: 1,
  team: 2,
};

export const SLASH_WORDS = {
  heading: "Commands and skills",
  teamOnlyHeading: "Team prompts",
  loading: "Looking for commands and skills…",
  emptyTitle: "No commands or skills yet",
  emptyHint: "Press Esc to keep typing.",
  footer: "↑ ↓ to move, ↩ to insert, Esc to close",
  argsFooter: "↩ to insert, Esc to go back",
  argsPlaceholder: "Arguments (optional)",
  shellNotice: "This command includes shell lines, which Vix Code doesn’t run. Review the text before sending.",
  truncatedNotice: "This command was shortened to fit.",
  readFailed: "Couldn’t read that command file.",
} as const;

export interface EmptyLocation {
  text: string;
  paths: readonly string[];
}

/** Where to put commands and skills for the active agent, in plain words. */
export function emptyLocation(agent: string | null, hasLocalTarget: boolean): EmptyLocation {
  if (!hasLocalTarget) {
    return { text: "Add shared prompts in Settings, under Team setup.", paths: [] };
  }
  switch (agent) {
    case "codex":
      return {
        text: "Put project skills in .agents/skills/ or .codex/skills/, or personal skills in ~/.agents/skills/ or ~/.codex/skills/.",
        paths: [".agents/skills/", ".codex/skills/", "~/.agents/skills/", "~/.codex/skills/"],
      };
    case "gemini":
      return {
        text: "Put project commands in .gemini/commands/ (.toml) or skills in .gemini/skills/, or personal ones in ~/.gemini/commands/.",
        paths: [".gemini/commands/", ".gemini/skills/", "~/.gemini/commands/"],
      };
    case "opencode":
      return {
        text: "Put project commands in .opencode/commands/ or skills in .opencode/skills/, or personal ones in ~/.config/opencode/commands/.",
        paths: [".opencode/commands/", ".opencode/skills/", "~/.config/opencode/commands/"],
      };
    default:
      return {
        text: "Put project commands in .claude/commands/ or skills in .claude/skills/, or personal ones in ~/.claude/commands/.",
        paths: [".claude/commands/", ".claude/skills/", "~/.claude/commands/"],
      };
  }
}

export function noMatchWords(query: string): string {
  return `No matching commands for “/${query}”.`;
}

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);

// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u001f\u007f]/g;

function cleanLine(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.replace(CTRL, " ").replace(/\s+/g, " ").trim();
  return cleaned.length > max ? cleaned.slice(0, max) : cleaned;
}

function parseItem(raw: unknown): SlashItem | null {
  if (!isRow(raw)) return null;
  const id = typeof raw.id === "string" && raw.id.length > 0 && raw.id.length <= 128 && !CTRL.test(raw.id) ? raw.id : null;
  const name = cleanLine(raw.name, 120);
  if (!id || !name || /[\s/\\]/.test(name)) return null;
  const source = raw.source === "project" || raw.source === "user" ? raw.source : null;
  const kind = raw.kind === "command" || raw.kind === "skill" ? raw.kind : null;
  if (!source || !kind) return null;
  const description = cleanLine(raw.description, 240) ?? "";
  const hint = cleanLine(raw.argumentHint, 120);
  return { id, name, description, argumentHint: hint || null, source, kind };
}

/** `slash_commands_list`'s answer, checked defensively; anything malformed is dropped. */
export function parseSlashList(answer: unknown): { items: SlashItem[]; truncated: boolean } {
  if (!isRow(answer)) return { items: [], truncated: false };
  const items = Array.isArray(answer.items)
    ? answer.items.slice(0, 1_000).map(parseItem).filter((item): item is SlashItem => item !== null)
    : [];
  return { items, truncated: answer.truncated === true };
}

/** `slash_command_read`'s answer, checked defensively. */
export function parseSlashBody(answer: unknown): SlashBody | null {
  if (!isRow(answer)) return null;
  if (typeof answer.id !== "string" || !answer.id || typeof answer.body !== "string") return null;
  if (answer.body.includes("\u0000")) return null;
  return {
    id: answer.id,
    body: answer.body.replace(/\r\n?/g, "\n"),
    hasShell: answer.hasShell === true,
    truncated: answer.truncated === true,
  };
}

/** Team saved prompts (`kind === "prompt"` only) adapted into slash items under "Team". */
export function teamSlashItems(prompts: readonly TeamPrompt[] | null | undefined): SlashItem[] {
  if (!prompts?.length) return [];
  return prompts
    .filter((item) => item.kind === "prompt")
    .map((item) => ({
      id: `team:${item.id}`,
      name: item.name,
      description: item.body.replace(/\s+/g, " ").trim().slice(0, 240),
      argumentHint: null,
      source: "team" as const,
      kind: "prompt" as const,
      body: item.body,
    }));
}

/** Merges project/personal items with team prompts in stable order: Project, Yours, Team. */
export function mergeSlashItems(diskItems: readonly SlashItem[], prompts: readonly TeamPrompt[] | null | undefined): SlashItem[] {
  const project: SlashItem[] = [];
  const user: SlashItem[] = [];
  for (const item of diskItems) {
    if (item.source === "project") project.push(item);
    else if (item.source === "user") user.push(item);
  }
  return [...project, ...user, ...teamSlashItems(prompts)];
}

/**
 * Filters and ranks slash items for `query`, staying fast even with 200+ commands.
 * Tiers: name prefix -> colon-segment prefix (`audit` matches `frontend:audit`) -> name contains -> description contains.
 */
export function filterSlashItems(items: readonly SlashItem[], query: string, limit = 50): { items: SlashItem[]; totalMatches: number } {
  const q = query.trim().toLowerCase();
  if (!q) {
    return { items: items.slice(0, limit), totalMatches: items.length };
  }
  const scored: { tier: number; source: number; item: SlashItem; lower: string }[] = [];
  for (const item of items) {
    const lower = item.name.toLowerCase();
    let tier = -1;
    if (lower.startsWith(q)) {
      tier = 0;
    } else if (lower.includes(":") && lower.split(":").some((part) => part.startsWith(q))) {
      tier = 1;
    } else if (lower.includes(q)) {
      tier = 2;
    } else if (item.description && item.description.toLowerCase().includes(q)) {
      tier = 3;
    }
    if (tier >= 0) {
      scored.push({ tier, source: SOURCE_RANK[item.source], item, lower });
    }
  }
  scored.sort((a, b) =>
    a.tier - b.tier
    || a.source - b.source
    || a.lower.length - b.lower.length
    || a.lower.localeCompare(b.lower));
  return {
    items: scored.slice(0, limit).map((entry) => entry.item),
    totalMatches: scored.length,
  };
}

const ARG_PLACEHOLDER = /\$ARGUMENTS\b|\$[1-9]\b|\{\{args\}\}/;

/** Whether a command expects arguments (either by frontmatter hint or by placeholder in its body). */
export function needsArguments(body: string, argumentHint: string | null): boolean {
  return Boolean(argumentHint?.trim()) || ARG_PLACEHOLDER.test(body);
}

/** Splits positional arguments (`$1`..`$9`), respecting single and double quotes. */
export function splitArgs(raw: string): string[] {
  const args: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i]!;
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else if (ch === "\\" && quote === '"' && i + 1 < raw.length) {
        current += raw[++i]!;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
    } else if (/\s/.test(ch)) {
      if (hasToken) {
        args.push(current);
        current = "";
        hasToken = false;
      }
    } else {
      current += ch;
      hasToken = true;
    }
  }
  if (hasToken) args.push(current);
  return args;
}

/**
 * Expands `$ARGUMENTS`, positional `$1`..`$9`, and Gemini's `{{args}}` visibly into the command text.
 * If the command has no placeholder and arguments were provided, appends them after a blank line.
 * If arguments are empty and a placeholder was present, places the caret where the first placeholder stood.
 */
export function expandCommandBody(body: string, rawArgs: string): { text: string; caret: number } {
  const normalized = body.replace(/\r\n?/g, "\n");
  const args = rawArgs.trim();
  const hasAllArgs = /\$ARGUMENTS\b|\{\{args\}\}/.test(normalized);
  const hasPositional = /\$[1-9]\b/.test(normalized);

  if (!hasAllArgs && !hasPositional) {
    if (!args) return { text: normalized, caret: normalized.length };
    const text = normalized ? `${normalized}\n\n${args}` : args;
    return { text, caret: text.length };
  }

  let firstEmptyCaret: number | null = null;
  const positional = hasPositional ? splitArgs(args) : [];
  const text = normalized.replace(/\$ARGUMENTS\b|\{\{args\}\}|\$([1-9])\b/g, (_match, digit: string | undefined, offset: number) => {
    const replacement = digit ? (positional[Number(digit) - 1] ?? "") : args;
    if (!args && firstEmptyCaret === null) {
      firstEmptyCaret = offset;
    }
    return replacement;
  });

  return {
    text,
    caret: !args && firstEmptyCaret !== null ? firstEmptyCaret : text.length,
  };
}
