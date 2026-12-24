// A unified diff (the engine's `UnifiedDiff.text(path:)`: `--- a/…`, `+++ b/…`, hunks) parsed into lines with their
// old and new numbers, for the diff view. Pure.

export type DiffLineKind = "context" | "added" | "removed";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
  old: number | null;
  new: number | null;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiff(text: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let old = 0;
  let next = 0;
  for (const line of text.split("\n")) {
    const header = HUNK.exec(line);
    if (header) {
      old = Number(header[1]);
      next = Number(header[3]);
      current = { header: line, lines: [] };
      hunks.push(current);
      continue;
    }
    if (!current || line.startsWith("\\")) continue;
    if (line.startsWith("+")) {
      current.lines.push({ kind: "added", text: line.slice(1), old: null, new: next });
      next += 1;
    } else if (line.startsWith("-")) {
      current.lines.push({ kind: "removed", text: line.slice(1), old, new: null });
      old += 1;
    } else if (line.startsWith(" ")) {
      current.lines.push({ kind: "context", text: line.slice(1), old, new: next });
      old += 1;
      next += 1;
    }
  }
  return hunks;
}

export interface ChangedFile {
  path: string;
  change: "created" | "modified" | "deleted" | "renamed";
  from: string | null;
  added: number | null;
  removed: number | null;
}

const CHANGES = new Set(["created", "modified", "deleted", "renamed"]);

export interface ChangeList { files: ChangedFile[]; truncated: boolean }

/** The engine's `thread.diff` answer, checked. */
export function changedFiles(answer: unknown): ChangeList {
  const raw = (answer ?? {}) as Record<string, unknown>;
  const files = Array.isArray(raw.files)
    ? raw.files.flatMap((value) => {
        const file = (value ?? {}) as Record<string, unknown>;
        if (typeof file.path !== "string" || !CHANGES.has(String(file.change))) return [];
        return [{
          path: file.path,
          change: file.change as ChangedFile["change"],
          from: typeof file.from === "string" ? file.from : null,
          added: typeof file.added === "number" ? file.added : null,
          removed: typeof file.removed === "number" ? file.removed : null,
        }];
      })
    : [];
  return { files, truncated: raw.truncated === true };
}

/**
 * A lane's changed files while its agent works. The engine records a turn's change only when the turn ends, so until
 * then its list is the turn before's; the files the agent wrote (`thread.filesWritten`, after each tool) come from the
 * lane's copy instead, compared with its base branch. Only those: what the branch changed before the agent began isn't
 * the agent's. A file put back as it was leaves the list.
 */
export function liveChanges(kept: ChangeList | null, copy: ChangeList, written: readonly string[]): ChangeList {
  const now = new Map(copy.files.map((file) => [file.path, file]));
  const wrote = new Set(written);
  // A list cut short can't tell a file put back from one it left out.
  const unknown = copy.truncated && written.some((path) => !now.has(path));
  const files = [
    ...(kept?.files ?? []).filter((file) => !wrote.has(file.path) || (unknown && !now.has(file.path))),
    ...written.flatMap((path) => now.get(path) ?? []),
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, truncated: !!kept?.truncated || unknown };
}

/** What a list with no files says. While the agent works it never claims there is no change: files show as they are
 *  written, or, where the copy can't be compared now (`unread` files written), when the turn ends. */
export function noFilesWords({ working, unread = 0, turn = false }: { working: boolean; unread?: number; turn?: boolean }): string {
  if (turn) return "This turn changed no files.";
  if (!working) return "No files changed.";
  if (!unread) return "The agent is still working. Files show here as it changes them.";
  return unread === 1 ? "The agent is still working. The file it changed shows here when its turn ends."
    : `The agent is still working. The ${unread} files it changed show here when its turn ends.`;
}

/** "src/charts/Chart.tsx" → ["src/charts/", "Chart.tsx"]: the name stands out, the folder stays quiet. */
export function splitPath(path: string): [string, string] {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? ["", path] : [path.slice(0, slash + 1), path.slice(slash + 1)];
}

const LETTERS: Record<ChangedFile["change"], { letter: string; word: string }> = {
  created: { letter: "A", word: "Added" },
  modified: { letter: "M", word: "Changed" },
  deleted: { letter: "D", word: "Deleted" },
  renamed: { letter: "R", word: "Renamed" },
};

/** What happened to a file, as source control lists say it: a letter, and the word it stands for. */
export function changeLetter(change: ChangedFile["change"]): { letter: string; word: string } {
  return LETTERS[change];
}

/** The lines a list of files added and removed, from the files whose counts are known; null when none are. */
export function changeTotals(files: ChangedFile[]): { added: number; removed: number } | null {
  const counted = files.filter((file) => file.added !== null || file.removed !== null);
  if (!counted.length) return null;
  return counted.reduce((sum, file) => ({ added: sum.added + (file.added ?? 0), removed: sum.removed + (file.removed ?? 0) }), { added: 0, removed: 0 });
}

/** The file after (1) or before (-1) `path` in the list, or null at either end or when `path` isn't listed. */
export function nextFile(files: ChangedFile[], path: string, step: 1 | -1): string | null {
  const at = files.findIndex((file) => file.path === path);
  return at < 0 ? null : files[at + step]?.path ?? null;
}

export type LaneScope = "turn" | "agent" | "base";

/** The branch comparison belongs to the selected local copy, even while reviewing the integration. */
export function diffScopes(local: boolean, whole: boolean, base = "base") {
  const scopes: { value: LaneScope | "whole"; label: string }[] = [];
  if (local) scopes.push({ value: "turn", label: "This turn" });
  scopes.push({ value: "agent", label: "This agent" });
  if (whole) scopes.push({ value: "whole", label: "Whole request" });
  if (local) scopes.push({ value: "base", label: `Against ${base}` });
  return scopes;
}

/** A unified row has one cell. Split rows keep both positions, even beside an insertion or deletion. */
export type DiffRow = [DiffLine] | [DiffLine | null, DiffLine | null];

export function diffRows(lines: DiffLine[], split: boolean, ignoreSpace: boolean): DiffRow[] {
  if (!split && !ignoreSpace) return lines.map(line => [line]);
  const rows: DiffRow[] = [];
  const compact = (line: DiffLine) => line.text.replace(/\s+/g, "");
  for (let i = 0; i < lines.length;) {
    const first = lines[i]!;
    if (first.kind === "context") {
      rows.push(split ? [first, first] : [first]);
      i++;
      continue;
    }
    const before: DiffLine[] = [];
    const after: DiffLine[] = [];
    while (i < lines.length && lines[i]!.kind !== "context") {
      const line = lines[i++]!;
      if (ignoreSpace && !compact(line)) continue;
      (line.kind === "removed" ? before : after).push(line);
    }
    const added: DiffLine[] = [];
    for (let at = 0; at < Math.max(before.length, after.length); at++) {
      const old = before[at] ?? null;
      const next = after[at] ?? null;
      if (ignoreSpace && old && next && compact(old) === compact(next)) continue;
      if (split) rows.push([old, next]);
      else {
        if (old) rows.push([old]);
        if (next) added.push(next);
      }
    }
    for (const line of added) rows.push([line]);
  }
  return rows;
}

/** The files marked Viewed in a diff, by the panel's own key ([person, scope, turn, path]), kept while the app runs so
 *  closing the panel doesn't lose them. `stamp` is what the lanes had written then. */
export interface ViewedMarks {
  marks: Record<string, string>;
  stamp: readonly unknown[];
}

/** The marks that still hold when the panel opens again: a turn's always (it never changes), the others' only when
 *  nothing was written in between, as the list couldn't say which file it was. */
export function keptMarks(kept: ViewedMarks | undefined, stamp: readonly unknown[]): Record<string, string> {
  if (!kept) return {};
  const same = kept.stamp.length === stamp.length && kept.stamp.every((each, index) => Object.is(each, stamp[index]));
  return same ? kept.marks : Object.fromEntries(Object.entries(kept.marks).filter(([key]) => JSON.parse(key)[1] === "turn"));
}

export function viewedFile(mark: string | undefined, current: string | undefined): boolean {
  return current !== undefined && mark === current;
}

/** Engine snapshots are immutable. A local revert removes rows from review without changing their source indices. */
export function remainingHunks(hunks: DiffHunk[], removed: (number | null)[]) {
  let offset = 0;
  return hunks.flatMap((hunk, index) => {
    if (removed.includes(null) || removed.includes(index)) {
      for (const line of hunk.lines) offset += line.kind === "added" ? -1 : line.kind === "removed" ? 1 : 0;
      return [];
    }
    if (!offset) return [{ ...hunk, index }];
    return [{
      index,
      header: hunk.header.replace(/\+(\d+)/, (_, n) => "+" + (Number(n) + offset)),
      lines: hunk.lines.map(line => line.new === null ? line : { ...line, new: line.new + offset }),
    }];
  });
}

/** Why a file's diff has no lines, in words. */
export const REASON_WORD: Record<string, string> = {
  binary: "A binary file: no text to show.",
  tooLarge: "Too large to show here.",
  unavailable: "Its contents weren't kept.",
  secret: "Not shown: it may hold a secret.",
  sensitive: "Not shown: this kind of file can hold secrets.",
};
