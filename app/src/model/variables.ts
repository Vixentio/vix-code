// The person's own variables for a project (Settings › Projects › Your variables): what Rust says about them
// (src-tauri/src/personal_env.rs), read defensively, and the words. A value is never in an answer, so nothing here has a
// field for one.

export const VARIABLE_LIMITS = { perProject: 50, name: 64, value: 2_000 } as const;

export interface Variable {
  name: string;
  /** False when the credential store has no value for it any more. */
  set: boolean;
  /** Where its value is looked up when the dev server starts; absent: kept in the credential store. */
  reference?: string;
}

export interface Variables {
  variables: Variable[];
  /** The agents' own processes get them too. */
  agents: boolean;
}

/** What a picked `.env` file has, by name. */
export interface OfferedFile {
  id: string;
  file: string;
  names: { name: string; replaces: boolean }[];
  /** Names that can't be taken: refused ones, and values over several lines. */
  refused: string[];
}

const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const record = (value: unknown): Record<string, unknown> => value && typeof value === "object" ? value as Record<string, unknown> : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const nameOf = (value: unknown): string | null => typeof value === "string" && NAME.test(value) ? value : null;

export function parseVariables(value: unknown): Variables {
  const row = record(value);
  return {
    variables: list(row.variables).slice(0, VARIABLE_LIMITS.perProject).flatMap((item) => {
      const name = nameOf(record(item).name);
      const { set, reference } = record(item);
      return name ? [{ name, set: set === true, ...(typeof reference === "string" && vaultOf(reference) ? { reference } : {}) }] : [];
    }),
    agents: row.agents === true,
  };
}

export function parseOffered(value: unknown): OfferedFile | null {
  const row = record(value);
  if (typeof row.id !== "string") return null;
  return {
    id: row.id, file: typeof row.file === "string" ? row.file.slice(0, 80) : "",
    names: list(row.names).slice(0, 200).flatMap((item) => {
      const name = nameOf(record(item).name);
      return name ? [{ name, replaces: record(item).replaces === true }] : [];
    }),
    refused: list(row.refused).slice(0, 200).flatMap((item) => nameOf(item) ?? []),
  };
}

export type Vault = "op" | "aws";
export const VAULTS: Record<Vault, { name: string; example: string; tool: string }> = {
  op: { name: "1Password", example: "op://Dev/Database/password", tool: "op" },
  aws: { name: "AWS Secrets Manager", example: "aws-sm://app/dev#DATABASE_URL", tool: "aws" },
};

export const vaultOf = (reference: string): Vault | null =>
  reference.length > 500 ? null : /^op:\/\/[^/]+\/[^/]+\/[^/]+(?:\/[^/]+)?$/u.test(reference) ? "op" : /^aws-sm:\/\/[^\s#-][^\s#]*(?:#.+)?$/u.test(reference) ? "aws" : null;

/** Why this can't be the vault's reference yet, or null. The rest is Rust's to say. */
export const referenceProblem = (vault: Vault, reference: string): string | null =>
  vaultOf(reference) === vault ? null : `Write it like ${VAULTS[vault].example}.`;

/** Why the page can't send this name yet, or null. Which names are allowed is Rust's to say. */
export function variableNameProblem(name: string): string | null {
  if (NAME.test(name)) return null;
  return name.length > VARIABLE_LIMITS.name ? "A name is at most 64 characters." : "A name has letters, digits and _, and doesn’t start with a digit.";
}

/** What the picker's list starts with ticked: everything it can take, while the project has room. */
export function startTicked(offered: OfferedFile, have: number): string[] {
  let room = VARIABLE_LIMITS.perProject - have;
  return offered.names.flatMap((each) => each.replaces || room-- > 0 ? [each.name] : []);
}
