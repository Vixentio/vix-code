// A team project's secrets as this app knows them: names, who set each and when (the server's `teamSecrets.ts` in the
// Vixentio repository). A value is typed once, goes to the server and is never asked for, held or shown again: nothing
// here takes one but the check before it's sent, whose words never repeat it. Rust narrows the answers to names
// (`team_secrets` in src-tauri/src/backend.rs). The server decides who may: editors and the owner see the names, the
// owner and the approvers they named set and remove.

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

const NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
/** The server's own bounds: a name's characters, a value's bytes and a project's secrets. */
export const SECRET_LIMITS = { name: 64, valueBytes: 32_768, perProject: 50 } as const;

export interface TeamSecret {
  name: string;
  setByName: string | null;
  updatedAt: string | null;
  /** Kept by the team's approvers; else an editor's own, set on the web. */
  approvers: boolean;
  /** The owner lets editors' computers have the value. */
  onComputers: boolean;
}

export interface TeamSecrets { secrets: TeamSecret[]; canEdit: boolean }

/** The names a `teamSecrets*` answer lists, each once. Anything else in it is left where it was. */
export function parseTeamSecrets(answer: unknown): TeamSecrets {
  const row = isRow(answer) ? answer : {};
  const seen = new Set<string>();
  const secrets = (Array.isArray(row.secrets) ? row.secrets : []).flatMap((item): TeamSecret[] => {
    const name = isRow(item) && typeof item.name === "string" ? item.name : "";
    if (!isRow(item) || !NAME.test(name) || seen.has(name)) return [];
    seen.add(name);
    return [{ name, setByName: text(item.setByName), updatedAt: text(item.updatedAt), approvers: item.keptBy === "approvers", onComputers: item.onComputers === true }];
  });
  return { secrets: secrets.slice(0, SECRET_LIMITS.perProject), canEdit: row.canEdit === true };
}

/** Why a name can't be a secret's; null when it may. */
export function secretNameProblem(name: string): string | null {
  if (!name) return "Name the secret.";
  return NAME.test(name) ? null : "Use capital letters, digits and underscores, starting with a letter or underscore, up to 64 characters.";
}

/** Why a value can't be sent; null when it may. Never repeats it. */
export function secretValueProblem(value: string): string | null {
  if (!value) return "Type the value.";
  return new TextEncoder().encode(value).length > SECRET_LIMITS.valueBytes ? "Keep the value under 32 KB." : null;
}

/** Whether pasted text would lose its line breaks in a one-line field (a key with several lines). */
export const severalLines = (pasted: string): boolean => /[\r\n]/.test(pasted.replace(/[\r\n]+$/, ""));

/** Roles the server shows the names to. */
export const seesSecrets = (role: string): boolean => role === "owner" || role === "editor";

/** A refusal in words, for the codes these actions answer; null for one they don't. */
export function teamSecretWords(error: unknown): string | null {
  const reason = error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : error;
  switch (reason) {
    case "invalid_secret": case "invalidInput": return "Vixentio didn’t take that secret. Check its name and value, then try again.";
    case "secrets_unavailable": return "Secrets can’t be saved right now. Try again later.";
    case "team_secret_approvers_only": return "Only the team’s owner and the approvers they named change secrets.";
    case "secret_set_by_owner": return "The team’s owner keeps this one. Ask them to change it.";
    case "team_secret_not_found": return "This secret is gone. Refresh to see the project’s secrets.";
    case "too_many_secrets": return "This project has 50 secrets already. Delete one first.";
    case "project_not_found": return "That project isn’t in the team any more. Refresh and choose another.";
    case "team_role_not_allowed": return "Only the team’s editors and owner see a project’s secrets.";
    default: return null;
  }
}
