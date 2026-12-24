import { splitPath } from "../model/diff.ts";

/** A file as the app names one: its name first, in ink, and its folder after it in grey. When space is short the folder
 *  is cut, not the name; the whole path is the title. */
export function FilePath({ path, className = "" }: { path: string; className?: string }) {
  const [folder, name] = splitPath(path);
  return (
    <span className={"flex min-w-0 items-baseline gap-2 " + className} title={path}>
      <span className="max-w-full shrink-0 truncate font-medium text-fg">{name || path}</span>
      {folder && <span className="min-w-0 truncate text-xs text-fg-tertiary">{folder === "/" ? folder : folder.slice(0, -1)}</span>}
    </span>
  );
}

/** A file's added and removed lines, in digits of one width: the added in the success colour, the removed in the danger
 *  colour, each with its sign. A side with nothing in it is left out ("+24", not "+24 −0"), as source control lists write it. */
export function LineCounts({ added, removed }: { added: number | null; removed: number | null }) {
  const plus = added !== null && added > 0;
  const minus = removed !== null && removed > 0;
  if (!plus && !minus) return null;
  return (
    <span className="flex shrink-0 gap-2 text-xs tabular-nums">
      {plus && <span className="text-success">+{added}</span>}
      {minus && <span className="text-danger">−{removed}</span>}
    </span>
  );
}
