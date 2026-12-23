// Who wrote a line (engine `lineAuthorsV1`): the engine's runs of lines beside what is on screen. Each line of a run
// comes with a checksum of its text, so a file that moved on since is left unmarked rather than marked wrongly.

export interface LineRun {
  /** The first line, from 1. */
  from: number;
  by: "agent" | "person" | string;
  /** The agent's turn; for the person, the last turn that had ended (0: none). */
  turn?: number | null;
  atMs?: number | null;
  sums: number[];
}

export interface LineMark {
  by: "agent" | "person";
  words: string;
  /** Not the same writing as the line above. */
  first: boolean;
}

const encoder = new TextEncoder();

/** FNV-1a over the line's UTF-8 without its line ending, as the engine works it out (LineAuthors.swift). */
export function lineSum(line: string): number {
  let sum = 2166136261;
  for (const byte of encoder.encode(line.endsWith("\r") ? line.slice(0, -1) : line)) sum = Math.imul(sum ^ byte, 16777619) >>> 0;
  return sum;
}

function words(run: LineRun, agent: string, time: (at: number) => string): string {
  if (run.by === "person") return run.turn ? `You or a program in this copy, after turn ${run.turn}` : "You or a program in this copy, since the start";
  return [agent + (run.turn ? `, turn ${run.turn}` : ""), ...(run.atMs ? [time(run.atMs)] : [])].join(" · ");
}

/** The marks of the lines shown (`shown`: line number → text), or none when one of them isn't what the engine read. */
export function lineMarks(runs: readonly LineRun[], shown: ReadonlyMap<number, string>, agent: string, time: (at: number) => string): Map<number, LineMark> {
  const marks = new Map<number, LineMark>();
  for (const run of runs) {
    if (run.by !== "agent" && run.by !== "person") continue;
    const said = words(run, agent, time);
    let first = true;
    for (const [index, sum] of run.sums.entries()) {
      const text = shown.get(run.from + index);
      // The next line shown carries the mark again after lines the diff leaves out.
      if (text === undefined) { first = true; continue; }
      if (lineSum(text) !== sum) return new Map();
      marks.set(run.from + index, { by: run.by, words: said, first });
      first = false;
    }
  }
  return marks;
}

/** A file's lines by number, as an editor counts them. */
export function numbered(text: string): Map<number, string> {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return new Map(lines.map((line, index) => [index + 1, line]));
}

export const lineAuthorsKey = (person: string) => `vix.lineAuthors.${person}`;
