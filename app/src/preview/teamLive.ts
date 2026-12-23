// Development only: the team, live, and "Assigned to you", over `?preview=work` with `&live=1`. Rust's commands answer
// as Rust would: `team_live` says each team's topic joined, then a teammate's run hint comes in; `assigned_read` has
// Jun's "assigned to you" until it's read; the `chat` function's `workCards` says what each running request's agent
// does and where; `workSnapshot` and `workSetResponsibility` keep the request's owners.
//   &live=1          Team work: Jun's run editing on his Mac, a restricted one checking in the cloud, the export request
//                    waiting on its agent; the chart request's next step is yours (Jun gave it), the reports one's
//                    outcome is yours. Add &page=needsyou (Needs you) or &page=activity (the bell), or &open=running to
//                    open the chart request (who does what under its words).
//   &live=refused    the same, on a server without the team topic: its join refused, polling carries on.
//   &attach=composer on an opened request: a pasted screenshot in the guidance box, then Attach picks a notes file,
//                    which guidance refuses.
import { emit } from "@tauri-apps/api/event";

import type { Store } from "../store.ts";
import { pasteScreenshot } from "./attachments.ts";

const params = () => new URLSearchParams(globalThis.location?.search ?? "");
export const liveMode = () => (params().get("preview") === "work" ? params().get("live") : null);

const ada = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const jun = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const mira = "aaaa0000-aaaa-4aaa-8aaa-000000000004";
const workID = (i: number) => `dddd0000-aaaa-4aaa-8aaa-00000000000${i}`;
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const iso = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();

/** The owners each row of Team work carries in this preview (by its place in the list), and its revision. */
const owners: Record<number, Record<string, unknown>> = {
  0: { nextActionOwner: ada, nextActionOwnerName: "Ada Park", nextAction: "Check the tooltip in dark mode", outcomeOwner: jun, outcomeOwnerName: "Jun Ortiz" },
  1: { outcomeOwner: ada, outcomeOwnerName: "Ada Park" },
};
const revisions = new Map<string, number>();
let unread = true;

/** The extra fields a Team work row gets while `&live` is on. */
export function liveRow(index: number): Record<string, unknown> {
  if (!liveMode()) return {};
  const id = workID(index);
  return { ...(owners[index] ?? {}), revision: revisions.get(id) ?? 3 };
}

/** Rust's team commands while `&live` is on, or undefined for anything else. */
export function previewTeamLive(command: string, args: Record<string, unknown>): unknown {
  const mode = liveMode();
  if (!mode) return undefined;
  switch (command) {
    case "team_live": {
      const input = args.input as { shares?: string[] } | null;
      if (!input?.shares) return null;
      void (async () => {
        await later(150);
        for (const share of input.shares!) void emit("team-live", { kind: "status", share, live: mode !== "refused" });
        if (mode === "refused") return;
        await later(500);
        void emit("team-live", { kind: "run", share: input.shares![0], work: workID(0), run: "cccc0000-cccc-4ccc-8ccc-000000000001", project: null, state: "running" });
      })();
      return null;
    }
    case "assigned_read":
      return { notifications: unread ? [{ id: "eeee0000-eeee-4eee-8eee-000000000001", share: "11111111-1111-4111-8111-111111111111",
        work: workID(0), actorName: "Jun Ortiz", detail: "Revenue chart uses the new tokens", createdAt: iso(4) }] : [] };
    case "assigned_seen":
      unread = false;
      return null;
    case "guidance_picture_upload":
      // The preview can't read the upload's headers, so it can't answer the picture's id: nothing is sent from here.
      return Promise.reject({ reason: "storage_unavailable", message: "Pictures aren't uploaded in the preview." });
    default:
      return undefined;
  }
}

/** The `chat` function's live cards, and the request's owners on `sharing`, while `&live` is on. */
export function previewLiveBackend(fn: unknown, body: Record<string, unknown>): unknown {
  const mode = liveMode();
  if (!mode) return undefined;
  const action = String(body.action ?? "");
  if (fn === "chat" && action === "workCards") {
    const cards: Record<string, unknown> = {
      [workID(0)]: { agentState: "editing", driverName: "Jun Ortiz", run: { active: true, hostKind: "mac", hostName: "Jun Ortiz", startedAt: iso(9) } },
      [workID(5)]: { agentState: "checking", driverName: "Jun Ortiz", run: { active: true, hostKind: "cloud", startedAt: iso(12) } },
      [workID(2)]: { agentState: "waiting", driverName: "Mira Patel", run: { active: true, hostKind: "mac", hostName: "Mira Patel", startedAt: iso(30) } },
    };
    const works = Array.isArray(body.works) ? body.works.map(String) : [];
    return { cards: works.flatMap((work) => cards[work] ? [{ work, state: "in_progress", ...cards[work] as object }] : []) };
  }
  if (fn !== "sharing") return undefined;
  const index = Number(String(body.work ?? "").slice(-1));
  const id = workID(index);
  const row = () => ({ id, share: "11111111-1111-4111-8111-111111111111", title: "Revenue chart uses the new tokens", state: "in_progress",
    revision: revisions.get(id) ?? 3, ...(owners[index] ?? {}) });
  if (action === "workSnapshot") return { work: row(), protocol: { current: 1, minimum: 1 } };
  if (action === "workSetResponsibility") {
    const names: Record<string, string> = { [ada]: "Ada Park", [jun]: "Jun Ortiz", [mira]: "Mira Patel", "aaaa0000-aaaa-4aaa-8aaa-000000000003": "Maya Singh" };
    const next = body.nextActionOwner ? String(body.nextActionOwner) : null;
    const outcome = body.outcomeOwner ? String(body.outcomeOwner) : null;
    owners[index] = { ...(owners[index] ?? {}), nextActionOwner: next, nextActionOwnerName: next ? names[next] : null,
      outcomeOwner: outcome, outcomeOwnerName: outcome ? names[outcome] : null };
    revisions.set(id, (revisions.get(id) ?? 3) + 1);
    return { work: row(), protocol: { current: 1, minimum: 1 } };
  }
  return undefined;
}

/** `&attach=composer` on an opened team request: a pasted screenshot, then Attach (a notes file guidance refuses). */
export async function seedLive(store: Store) {
  if (!liveMode() || params().get("attach") !== "composer") return;
  for (let i = 0; i < 80 && store.get().view.kind !== "shared"; i += 1) await later(50);
  let field: HTMLTextAreaElement | null = null;
  for (let i = 0; i < 80 && !field; i += 1) {
    field = document.querySelector<HTMLTextAreaElement>("section[aria-label='Team request'] textarea");
    if (!field) await later(50);
  }
  if (!field) return;
  await later(300);
  await pasteScreenshot(field);
  await later(300);
  document.querySelector<HTMLButtonElement>("section[aria-label='Team request'] button[aria-label='Attach files']")?.click();
}
