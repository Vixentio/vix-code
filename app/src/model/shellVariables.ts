// What a project takes from the person's login shell, and from direnv (Settings › Projects › Your variables): what Rust
// says about it (src-tauri/src/shell_env.rs), read defensively, and the words. Names only: a value is never in an answer.

export interface ShellVariables {
  /** False where the computer has no login shell to read. */
  available: boolean;
  /** `set` is false while its value isn't read, or the shell doesn't set it any more. */
  names: { name: string; direnv: boolean; set: boolean }[];
}

export type Direnv = "missing" | "noFile" | "notAllowed" | "read" | "failed";

export interface ShellOffered {
  id: string;
  names: { name: string; direnv: boolean; credential: boolean; chosen: boolean }[];
  refused: string[];
  direnv: Direnv;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const DIRENV: readonly Direnv[] = ["missing", "noFile", "notAllowed", "read", "failed"];
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

export function parseShell(value: unknown): ShellVariables {
  const row = record(value);
  return {
    available: row.available === true,
    names: list(row.names).slice(0, 50).flatMap((item) => {
      const each = record(item);
      return typeof each.name === "string" && NAME.test(each.name) ? [{ name: each.name, direnv: each.direnv === true, set: each.set === true }] : [];
    }),
  };
}

export function parseShellOffered(value: unknown): ShellOffered | null {
  const row = record(value);
  if (typeof row.id !== "string") return null;
  return {
    id: row.id,
    names: list(row.names).slice(0, 200).flatMap((item) => {
      const each = record(item);
      // One that doesn't say it's ordinary counts as a credential.
      return typeof each.name === "string" && NAME.test(each.name)
        ? [{ name: each.name, direnv: each.direnv === true, credential: each.credential !== false, chosen: each.chosen === true }] : [];
    }),
    refused: list(row.refused).slice(0, 200).flatMap((item) => typeof item === "string" && NAME.test(item) ? [item] : []),
    direnv: DIRENV.find((each) => each === row.direnv) ?? "failed",
  };
}

/** What starts ticked: the earlier choice when there is one, else every name that doesn't look like a credential, while
 *  the project has room. */
export function shellTicked(offered: ShellOffered, room: number): string[] {
  const chosen = offered.names.filter((each) => each.chosen);
  return (chosen.length ? chosen : offered.names.filter((each) => !each.credential)).slice(0, Math.max(0, room)).map((each) => each.name);
}

/** What direnv did, or null when there's nothing to say. */
export function direnvLine(direnv: Direnv): string | null {
  switch (direnv) {
    case "notAllowed": return "This project has an .envrc that you haven’t allowed, so it wasn’t run. To use it, read it, run direnv allow in a terminal and read your shell again.";
    case "failed": return "direnv couldn’t be read, so nothing from an .envrc is here.";
    case "read": return "What direnv sets for this project is marked. A path it adds for programs isn’t taken.";
    default: return null;
  }
}

/** The row's own line. */
export function shellLine(shell: ShellVariables): string {
  const count = shell.names.length;
  if (!count) return "Off. What your shell and direnv set stays out of this project.";
  const missing = shell.names.filter((each) => !each.set).length;
  const line = `${count === 1 ? "1 variable" : `${count} variables`}, read again each time Vix Code’s engine starts.`;
  return missing ? `${line} ${missing === 1 ? "1 has" : `${missing} have`} no value now.` : line;
}
