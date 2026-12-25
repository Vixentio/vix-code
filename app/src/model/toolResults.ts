// What one tool call did (engine `toolResultV1`, `thread.activity` of kind `detail`): the files an edit changed with
// their lines, what a search looked for, and how a command ended with the end of what it printed. The engine reads them
// from the agent's own events and the files on disk, bounds them and hides anything that may hold a secret; an older
// engine, or an agent that doesn't say, sends none. Pure. All of it is untrusted text, shown as text only.
// It stays in the window: `withoutResult` takes it off everything that is saved, and shares and exports write a call's
// one line only.

import { timestamp, type ChatItem } from "./thread.ts";
import { turnFile, type TurnFile } from "./turns.ts";

type ToolItem = Extract<ChatItem, { kind: "tool" }>;

/** One file a call changed. `diff`: its change; absent when there's none to show, with why in `omitted` (REASON_WORD). */
export interface EditedFile extends TurnFile {
  diff?: string;
  omitted?: string;
}

/** Why a text isn't shown: it may hold a secret, or it shows a file that may. */
export type Hidden = "secret" | "sensitive";

export interface CommandOutput {
  exitCode?: number;
  /** The end of what it printed. */
  text?: string;
  /** More was printed before it. */
  truncated?: true;
  hidden?: Hidden;
}

export interface ToolResult {
  /** What a command is for, in its agent's own few words. */
  purpose?: string;
  /** What a search looked for; `patternHidden`: it may hold a secret. */
  pattern?: string;
  patternHidden?: true;
  output?: CommandOutput;
  files?: EditedFile[];
  /** Files changed too that aren't named. */
  moreFiles?: number;
}

const LIMITS = { purpose: 160, pattern: 300, output: 4_096, lines: 40, files: 20, diff: 64 * 1024 } as const;
/** The changes and output kept of one lane; past it the oldest go and their counts stay. */
export const KEPT = 1_000_000;

type Raw = Record<string, unknown>;
const object = (value: unknown): Raw | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Raw) : null);
// Control characters but tab and newline, and the marks that turn text around: the engine removes them; never trusted to.
const UNSEEN = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]/g;
const plain = (value: unknown) => (typeof value === "string" ? value.replace(UNSEEN, "") : "");
const hiddenOf = (value: unknown): Hidden | undefined => (value === "secret" || value === "sensitive" ? value : undefined);
/** A path inside the lane's folder, or it isn't shown. */
const inside = (path: string) => !/^(?:[/\\~]|[A-Za-z]:)/.test(path) && !path.split(/[/\\]/).includes("..");

function editedFile(value: unknown): EditedFile[] {
  const file = turnFile(value);
  if (!file || !inside(file.path)) return [];
  const raw = object(value)!;
  if (typeof raw.omitted === "string") return [{ ...file, omitted: raw.omitted.slice(0, 40) }];
  if (typeof raw.diff !== "string" || !raw.diff) return [file];
  return [raw.diff.length > LIMITS.diff ? { ...file, omitted: "tooLarge" } : { ...file, diff: raw.diff }];
}

/** A `detail` activity's content when it says what a call did, checked and bounded; null when it's something else. */
export function parseResult(params: Raw): ToolResult | null {
  const purpose = plain(params.purpose).replace(/\s+/g, " ").trim().slice(0, LIMITS.purpose);
  if (purpose) return { purpose };
  const search = object(params.search);
  if (search) {
    const pattern = plain(search.pattern).replace(/\s+/g, " ").trim().slice(0, LIMITS.pattern);
    if (hiddenOf(search.hidden)) return { patternHidden: true };
    return pattern ? { pattern: search.truncated === true ? pattern + "…" : pattern } : null;
  }
  const said = object(params.output);
  if (said) {
    const hidden = hiddenOf(said.hidden);
    const lines = hidden ? [] : plain(said.text).trimEnd().split("\n");
    const text = lines.slice(-LIMITS.lines).join("\n").slice(-LIMITS.output);
    const exitCode = Number.isSafeInteger(said.exitCode) ? said.exitCode as number : undefined;
    if (!hidden && !text && exitCode === undefined) return null;
    return { output: { ...(exitCode === undefined ? {} : { exitCode }), ...(text ? { text } : {}), ...(hidden ? { hidden } : {}),
      ...(text && (said.truncated === true || lines.length > LIMITS.lines) ? { truncated: true as const } : {}) } };
  }
  if (!Array.isArray(params.files)) return null;
  const files = params.files.slice(0, LIMITS.files).flatMap(editedFile);
  const more = Number.isSafeInteger(params.moreFiles) && (params.moreFiles as number) > 0 ? params.moreFiles as number : 0;
  return files.length || more ? { files, ...(more ? { moreFiles: more } : {}) } : null;
}

const weight = (result: ToolResult | undefined): number =>
  !result ? 0 : (result.output?.text?.length ?? 0) + (result.files ?? []).reduce((sum, file) => sum + (file.diff?.length ?? 0), 0);

/** The heavy part gone: counts, exit code and pattern stay. */
function lighter(result: ToolResult): ToolResult {
  return { ...result,
    ...(result.files ? { files: result.files.map(({ diff, ...file }) => (diff === undefined ? file : { ...file, omitted: "unavailable" })) } : {}),
    ...(result.output ? { output: { ...(result.output.exitCode === undefined ? {} : { exitCode: result.output.exitCode }), ...(result.output.hidden ? { hidden: result.output.hidden } : {}) } } : {}) };
}

/** The items with what a call did on its row, within `KEPT`. The same items when no row has the call. */
export function withResult(items: ChatItem[], id: string, result: ToolResult): ChatItem[] {
  const at = items.findLastIndex((item) => item.kind === "tool" && item.id === id);
  if (at < 0) return items;
  const next = items.slice();
  const tool = items[at] as ToolItem;
  next[at] = { ...tool, result: { ...tool.result, ...result } };
  let kept = 0;
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const item = next[index]!;
    if (item.kind !== "tool" || !item.result) continue;
    const size = weight(item.result);
    kept += size;
    if (size && kept > KEPT) next[index] = { ...item, result: lighter(item.result) };
  }
  return next;
}

/** An item as it may be saved: without what its call did. */
export function withoutResult(item: ChatItem): ChatItem {
  if (item.kind !== "tool" || !("result" in item)) return item;
  const { result: _result, ...rest } = item;
  return rest;
}

/** A command that ended with a code of its own other than 0 failed, whatever its agent made of it. */
export const failedByCode = (tool: Pick<ToolItem, "result">): boolean => (tool.result?.output?.exitCode ?? 0) !== 0;

/** What the calls of one row changed together, a file once, in the order they changed them. */
export interface OwnFile extends TurnFile { diffs: string[]; omitted?: string }
export interface OwnChanges { files: OwnFile[]; more: number; added: number; removed: number }

/** The changes a row's own calls made; null when none of them says any (an older engine, an agent whose edits can't be
 *  told apart). */
export function ownChanges(tools: readonly Pick<ToolItem, "result">[]): OwnChanges | null {
  const files = new Map<string, OwnFile>();
  let more = 0;
  for (const { result } of tools) {
    more = Math.max(more, result?.moreFiles ?? 0);
    for (const { diff, omitted, ...file } of result?.files ?? []) {
      const had = files.get(file.path);
      const next: OwnFile = had ?? { ...file, added: 0, removed: 0, diffs: [] };
      files.set(file.path, { ...next,
        change: !had || file.change === "deleted" ? file.change : had.change === "created" ? "created" : "modified",
        added: (next.added ?? 0) + (file.added ?? 0), removed: (next.removed ?? 0) + (file.removed ?? 0),
        diffs: diff ? [...next.diffs, diff] : next.diffs, ...(omitted ? { omitted } : {}) });
    }
  }
  const all = [...files.values()];
  return all.length || more ? { files: all, more, added: all.reduce((n, file) => n + file.added!, 0), removed: all.reduce((n, file) => n + file.removed!, 0) } : null;
}
