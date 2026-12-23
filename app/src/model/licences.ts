// Only index the generated directory, never package-like lines in an upstream notice.
type Entry = { name: string; offset: number; refs: string[] };

export function indexLicences(file: string) {
  const directory = file.split("\n\nLicence texts\n\n", 1)[0]!;
  const entries: Entry[] = [];
  let count = 0;
  for (const row of directory.matchAll(/^(.+?) (?:\d\S* )?\((npm|crate|asset|app)\).*\n  (.+)$/gm)) {
    if (row[2] === "npm" || row[2] === "crate") count++;
    entries.push({ name: row[1]!, offset: row.index, refs: row[3]!.match(/Text \d+/g) ?? [] });
  }
  const texts = new Map<string, number>();
  for (const heading of file.matchAll(/^Text \d+$/gm)) {
    if (heading.index > directory.length) texts.set(heading[0], heading.index);
  }
  return { entries, texts, count };
}

export function matchingPackages(entries: Entry[], query: string) {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const exact: Entry[] = [];
  const prefixes: Entry[] = [];
  const other: Entry[] = [];
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (name === needle) exact.push(entry);
    else if (name.startsWith(needle)) prefixes.push(entry);
    else if (name.includes(needle)) other.push(entry);
  }
  return [...exact, ...prefixes, ...other];
}
