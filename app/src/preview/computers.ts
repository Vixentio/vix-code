// Development only: running on another computer (computerStore.ts), `?preview=computers`. Acme's computers answer as Rust
// narrows them, each in another state: Jun's online, the person's own other Mac away, Mira's asleep, Maya's full.
//   (alone)               New request, on Jun's Mac, with words ready to send
//   &open=menu            the same with Run on open
//   &ask=waiting|asleep|starting|declined|failed|expired   the request sent, and where it stands. `waiting` starts by
//                         itself after a while (&auto=0 keeps it waiting); Cancel request works on it
//   &refuse=host_busy     the server refuses the request, with that code

import type { Store } from "../store.ts";
import { SHARE_ACME } from "./glance.ts";

const jun = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const ada = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const RUN = "cccc0000-cccc-4ccc-8ccc-000000000090";
const params = () => new URLSearchParams(location.search);
const on = () => params().get("preview") === "computers";

const STANDING: Record<string, Record<string, unknown>> = {
  waiting: {}, asleep: { hostLive: false, hostAsleep: true }, starting: { status: "accepted" },
  declined: { status: "declined", reason: "declined" }, failed: { status: "failed", reason: "not_cloned" }, expired: { status: "expired" },
};
let asked: Record<string, unknown> | null = null;
let at = 0;

function standing() {
  if (!asked) return null;
  const word = params().get("ask") ?? "waiting";
  const started = word === "waiting" && params().get("auto") !== "0" && asked.status === "queued" && Date.now() - at > 12_000;
  return { ...asked, ...(asked.status === "queued" ? STANDING[word] : {}), ...(started ? { status: "started", run: RUN } : {}) };
}

/** The scenario's `sharing` answers; undefined for any other action or scenario. */
export function previewComputers(action: string, body: Record<string, unknown>): unknown {
  if (!on()) return undefined;
  switch (action) {
    case "runRequestCreate": {
      const refuse = params().get("refuse");
      if (refuse) throw { reason: refuse, message: "Vixentio refused the request." };
      at = Date.now();
      asked = { id: body.request, work: body.work, host: body.host, hostName: body.host === jun ? "Jun Ortiz" : "Ada Park", device: body.device, deviceName: null,
        platform: "macOS", own: body.host === ada, hostLive: true, hostAsleep: false, status: "queued", reason: null, mode: body.mode, run: null,
        approvedAt: null, createdAt: new Date(at).toISOString(), expiresAt: new Date(at + 600_000).toISOString() };
      return { request: standing() };
    }
    case "runRequestList": return { requests: asked ? [standing()] : [] };
    case "runRequestCancel":
      asked = { ...asked, status: "cancelled", reason: "asker" };
      return { request: asked };
    case "runSnapshot": return { runs: standing()?.status === "started" ? [{ id: RUN, work: body.work, state: "running", backend: "claude-code", model: null,
      host: jun, hostName: "Jun Ortiz", hostKind: "mac", startedAt: new Date(at + 12_000).toISOString(), endedAt: null }] : [], protocol: { current: 1, minimum: 1 } };
    case "steerSnapshot": return { steering: { work: body.work, workRevision: 1, authority: { driver: ada, driverName: "Ada Park", canPropose: true, canDecide: true }, instructions: [] },
      protocol: { current: 1, minimum: 1 } };
    default: return undefined;
  }
}

export async function seedComputers(store: Store) {
  await store.loadTeams();
  store.show({ kind: "new" });
  const link = store.get().teamProjects.find((project) => project.share === SHARE_ACME);
  if (!link) return;
  await store.computers.load(link);
  // The window draws once the seed is done, so what a person presses comes after it.
  void press();
}

async function press() {
  const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
  const until = async <T extends Element>(find: () => T | null | undefined) => {
    for (let tries = 0; tries < 600; tries++) {
      const found = find();
      if (found) return found;
      await wait(50);
    }
    return null;
  };
  const menu = () => [...document.querySelectorAll<HTMLDetailsElement>("details")].find((each) => each.querySelector("[aria-label='Run on']"));
  // As a person does it: Run on, Jun's Mac, the words, Send.
  (await until(() => menu()?.querySelector("summary")))?.click();
  (await until(() => [...(menu()?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [])].find((each) => each.textContent?.includes("Jun’s Mac"))))?.click();
  const field = await until(() => document.querySelector<HTMLTextAreaElement>("textarea[aria-label='Request']"));
  if (field) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, "Limit the export endpoint to 10 requests a minute per team");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
  const send = await until(() => document.querySelector<HTMLButtonElement>("button[aria-label='Send']:enabled"));
  if (params().get("open") === "menu") menu()?.querySelector("summary")?.click();
  if (params().has("ask") || params().has("refuse")) send?.click();
}
