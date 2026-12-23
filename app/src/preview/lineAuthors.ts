// Who wrote each line in the preview (`lineAuthorsV1`): a change's added lines, or a lane file's function bodies, from two
// turns and the person, and the rest unknown. Shown once "Who wrote each line" is pressed.
import { lineSum, numbered, type LineRun } from "../model/lineAuthors.ts";
import { parseUnifiedDiff } from "../model/diff.ts";
import { previewFiles } from "./filesGit.ts";

export function previewLineAuthors(args: Record<string, unknown>, diff?: string): { runs: LineRun[] } {
  const file = previewFiles("file_panel", { action: { kind: "readOptional", path: args.path } }) as { kind: string; text?: string };
  const written = diff ? parseUnifiedDiff(diff).flatMap((hunk) => hunk.lines).flatMap((line) => line.kind === "added" ? [[line.new!, line.text] as const] : [])
    : [...numbered(file.text ?? "")].filter(([line]) => line > 8);
  const runs: LineRun[] = [];
  const at = Date.now() - 40 * 60_000;
  written.forEach(([line, text], index) => {
    const part = Math.floor((index * 5) / written.length);
    if (part === 3 && !diff) return;
    const author: Omit<LineRun, "from" | "sums"> = part === 2 ? { by: "person", turn: 1 } : part < 2 ? { by: "agent", turn: 1, atMs: at } : { by: "agent", turn: 2, atMs: at + 25 * 60_000 };
    const last = runs.at(-1);
    if (last && last.from + last.sums.length === line && last.by === author.by && last.turn === author.turn) last.sums.push(lineSum(text));
    else runs.push({ from: line, ...author, sums: [lineSum(text)] });
  });
  return { runs };
}
