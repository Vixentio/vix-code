// The Files page's tree: a repository's paths as folders and files, one row each for what's open. Pure.

export interface TreeEntry {
  path: string;
  /** What the row says: the name, or several folders in one ("src/server") while each holds only the next. */
  name: string;
  depth: number;
  /** Null for a file. */
  open: boolean | null;
  /** Git's mark for a changed file, "in" for a folder with one inside. */
  change: string | null;
}

interface Folder { folders: string[]; files: string[] }

/** Every folder's own folders and files, sorted, from the list of paths. "" is the top. */
export function folderIndex(files: readonly string[]): Map<string, Folder> {
  const index = new Map<string, Folder>([["", { folders: [], files: [] }]]);
  const folder = (path: string): Folder => {
    const known = index.get(path);
    if (known) return known;
    const made: Folder = { folders: [], files: [] };
    index.set(path, made);
    folder(path.slice(0, Math.max(0, path.lastIndexOf("/")))).folders.push(path);
    return made;
  };
  for (const file of files) folder(file.slice(0, Math.max(0, file.lastIndexOf("/")))).files.push(file);
  const order = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  for (const { folders, files: own } of index.values()) { folders.sort(order.compare); own.sort(order.compare); }
  return index;
}

/** The rows on screen: folders first, an open folder's rows under it. */
export function treeRows(index: ReadonlyMap<string, Folder>, open: ReadonlySet<string>, changes: Readonly<Record<string, string>>): TreeEntry[] {
  const changed = new Set<string>();
  for (const path of Object.keys(changes)) for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) changed.add(path.slice(0, at));
  const rows: TreeEntry[] = [];
  const add = (path: string, depth: number) => {
    const { folders, files } = index.get(path)!;
    const from = path ? path.length + 1 : 0;
    for (const first of folders) {
      let last = first, inside = index.get(first)!;
      while (!inside.files.length && inside.folders.length === 1) { last = inside.folders[0]!; inside = index.get(last)!; }
      const shown = open.has(last);
      rows.push({ path: last, name: last.slice(from), depth, open: shown, change: changed.has(last) ? "in" : null });
      if (shown) add(last, depth + 1);
    }
    for (const file of files) rows.push({ path: file, name: file.slice(from), depth, open: null, change: changes[file] ?? null });
  };
  add("", 0);
  return rows;
}

/** The folders a file is inside, so the tree can show it. */
export function foldersOf(path: string): string[] {
  const found: string[] = [];
  for (let at = path.indexOf("/"); at > 0; at = path.indexOf("/", at + 1)) found.push(path.slice(0, at));
  return found;
}

/** The files whose path holds every word typed: names that start with the words first, then names that hold them, then
 *  the rest, each group's shorter paths first. */
export function findFiles(files: readonly string[], query: string, limit: number): { found: string[]; more: number } {
  const words = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  if (!words.length) return { found: [], more: 0 };
  const ranked: { path: string; rank: number }[] = [];
  for (const path of files) {
    const low = path.toLowerCase();
    if (!words.every((word) => low.includes(word))) continue;
    const name = low.slice(low.lastIndexOf("/") + 1);
    ranked.push({ path, rank: name.startsWith(words[0]!) ? 0 : words.every((word) => name.includes(word)) ? 1 : 2 });
  }
  ranked.sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path));
  return { found: ranked.slice(0, limit).map(({ path }) => path), more: Math.max(0, ranked.length - limit) };
}
