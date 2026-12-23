// An omitted choice keeps the existing start at the registered checkout's HEAD.
export type StartPoint =
  | { kind: "default" }
  | { kind: "branch"; reference: string }
  | { kind: "pull"; number: number; oid: string }
  /** A cloud result's kept change, taken to this computer (model/continueHere.ts): Rust has its commit and its files. */
  | { kind: "change"; change: string };

export function sourceName(source?: StartPoint): string {
  if (!source) return "Current branch";
  if (source.kind === "default") return "Latest from origin";
  if (source.kind === "change") return "Cloud result";
  if (source.kind === "pull") return `PR #${source.number}`;
  return source.reference.replace(/^refs\/(heads|remotes)\//, "");
}

/** What a taken cloud result brings: how many files it changes, how many stayed behind (named like keys) and how many of
 *  the first may hold a secret. */
export interface ChangeCounts { files: number; leftOut: number; flagged: number }

/** The branch, pull request or cloud result New request was opened with, as its start. */
export const startSource = (prefill: { project: string | null; point?: StartPoint; into?: string; brings?: ChangeCounts } | null) =>
  (prefill?.point && prefill.project ? { project: prefill.project, point: prefill.point, ...(prefill.into ? { into: prefill.into } : {}), ...(prefill.brings ? { brings: prefill.brings } : {}) } : undefined);

export function branchMatches(refs: string[], query: string): string[] {
  const term = query.trim().toLowerCase();
  return refs.filter(reference => sourceName({ kind: "branch", reference }).toLowerCase().includes(term));
}

export function withTitle(draft: string, title: string, previous?: string): string {
  return !draft.trim() || draft === previous ? title : draft;
}
