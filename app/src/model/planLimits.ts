// What the person's plan holds: how many apps they can connect and how many bots they can keep on this computer. The
// server decides (`limits` in the connected accounts' list) and refuses an app too many itself; bots live on this
// computer, so their limit is only the window's word (docs/security-notes.md says so). A limit stops adding one more,
// never anything that exists: nothing is paused, hidden or deleted because of a plan. Pure.

/** null: no limit. */
export interface PlanLimits { apps: number | null; bots: number | null }

/** Signed out counts as Free. */
export const FREE_LIMITS: PlanLimits = { apps: 3, bots: 3 };

type Row = Record<string, unknown>;
const isRow = (value: unknown): value is Row => !!value && typeof value === "object" && !Array.isArray(value);
const isLimit = (value: unknown): value is number | null => value === null || (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1_000);

/** The limits in an answer; null when it doesn't say (an older server, or a plan it couldn't read just now). */
export function parseLimits(answer: unknown): PlanLimits | null {
  const limits = isRow(answer) ? answer.limits : null;
  return isRow(limits) && isLimit(limits.apps) && isLimit(limits.bots) ? { apps: limits.apps, bots: limits.bots } : null;
}

/** The last answer, kept with whose it was, so a paid person keeps their right offline. */
export const LIMITS_KEY = "vixentioPlanLimits";
export const storedLimits = (user: string, limits: PlanLimits) => JSON.stringify({ user, limits });
export function readLimits(stored: string | null, user: string | null): PlanLimits | null {
  try {
    const value = JSON.parse(stored ?? "null") as unknown;
    return user !== null && isRow(value) && value.user === user ? parseLimits(value) : null;
  } catch {
    return null;
  }
}

/** Why one more can't be added, in one calm line; null while there is room. */
export function fullLine(used: number, most: number | null, what: "apps" | "bots"): string | null {
  if (most === null || used < most) return null;
  const things = what === "apps" ? "apps connected" : "bots";
  return used === most ? `${used} of ${most} ${things} on Free.` : `${used} ${things}. Free holds ${most}; yours keep working.`;
}
