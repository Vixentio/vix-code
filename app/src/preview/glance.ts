// Development only: the team at a glance, as Rust hands it to the webview (`narrowed` in src-tauri/src/backend.rs).
// Acme's month and computers answer on every scenario that has a team in view (?preview=cloudplan, cloud, work):
//   &meter=limit   the owner set a monthly limit (the meter counts against it)
//   &meter=none    the server gave no figure (the meter is left out)
//   &computers=none  no one on the team shares a computer; &computers=open focuses the line so its list shows
// The Side project team (Team work's second group) answers no figure, so its header has no meter.
// ?preview=work&open=1 opens Acme's first request read-only, running on Jun's computer (&on=cloud|mine).

import { HERE } from "../model/computerNotes.ts";
import type { Store } from "../store.ts";

export const SHARE_ACME = "11111111-1111-4111-8111-111111111111";
export const SHARE_SIDE = "11111111-1111-4111-8111-111111111199";
const ada = "aaaa0000-aaaa-4aaa-8aaa-000000000001";
const jun = "aaaa0000-aaaa-4aaa-8aaa-000000000002";
const mira = "aaaa0000-aaaa-4aaa-8aaa-000000000004";
const device = (n: number) => `bbbb0000-bbbb-4bbb-8bbb-00000000000${n}`;

/** acme-web, acme-api and acme-docs (preview.ts). */
const ACME_PROJECTS = ["22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333", "44444444-4444-4444-8444-444444444444"];
const maya = "aaaa0000-aaaa-4aaa-8aaa-000000000003";
/** The device `host_state` answers for the Mac Vix Code runs on (preview.ts). */
const THIS_DEVICE = "99999999-9999-4999-8999-000000000001";
/** What a sharing computer offers for each of Acme's projects (preview.ts: acme-web, acme-api, acme-docs). */
const offers = { platform: "macOS", sharing: true, accepts: true, modes: ["alwaysAsk", "auto"], projects: ACME_PROJECTS };
const none = { monthUsedMilli: null, monthIncludedMilli: null, monthlyLimitMilli: null, month: null, resetsAt: null };

/** `&notes=1`, in any scenario: what the person wrote about this Mac and their Mac mini (computerNoteStore.ts). */
export function seedNotes(store: Store) {
  if (!new URLSearchParams(location.search).has("notes")) return;
  store.computerNotes.write(HERE, "Has the iOS simulator and the signing certificate");
  store.computerNotes.write(device(5), "Always on, good for long test runs");
}

const codex = { agent: "codex", models: [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra" }, { id: "gpt-6.2-sol", name: "GPT-6.2-Sol" }] };

/** `creditBalanceRead` and `teamProjectStatus`, narrowed; undefined for any other action. */
export function previewGlance(action: string, body: Record<string, unknown>): unknown {
  const params = new URLSearchParams(location.search);
  if (action === "creditBalanceRead") {
    if (body.share !== SHARE_ACME || params.get("meter") === "none") return { credits: none };
    return { credits: { monthUsedMilli: 1_840_000, monthIncludedMilli: 4_200_000,
      monthlyLimitMilli: params.get("meter") === "limit" ? 3_000_000 : null, month: "2026-12", resetsAt: "2027-01-01T00:00:00+00:00" } };
  }
  if (action === "devicesList") {
    if (params.get("notes") === "unread") throw { reason: "offline", message: "Vixentio couldn’t be reached." };
    return { devices: [{ device: THIS_DEVICE, name: "Ada’s MacBook Pro", platform: "macOS" }, { device: device(5), name: "Ada’s Mac mini", platform: "macOS" }] };
  }
  if (action === "teamProjectStatus") {
    if (body.share !== SHARE_ACME || params.get("computers") === "none") return { computers: [] };
    return { computers: [
      { user: ada, name: "Ada Park", device: params.get("preview") === "computers" ? THIS_DEVICE : device(1), deviceName: "Ada’s MacBook Pro", online: true, asleep: false, runningAgents: 1, maxAgents: 2, ...offers },
      ...(params.get("preview") === "computers" ? [
        { user: jun, name: "Jun Ortiz", device: device(2), deviceName: null, online: true, asleep: false, runningAgents: 0, maxAgents: 2, ...offers, agents: params.get("offers") === "one" ? [codex] : [{ agent: "claude-code", models: [{ id: "claude-opus-5-6", name: "Opus 5.6" }, { id: "claude-sonnet-5-6", name: "Sonnet 5.6" }] }, codex, { agent: "gemini", models: [] }] },
        { user: maya, name: "Maya Singh", device: device(4), deviceName: null, online: true, asleep: false, runningAgents: 2, maxAgents: 2, ...offers },
        { user: ada, name: "Ada Park", device: device(5), deviceName: "Ada’s Mac mini", online: false, asleep: false, runningAgents: 0, maxAgents: 2, ...offers, sharing: false, accepts: false },
      ] : [{ user: jun, name: "Jun Ortiz", device: device(2), deviceName: null, online: true, asleep: false, runningAgents: 2, maxAgents: 2, ...offers }]),
      { user: mira, name: "Mira Patel", device: device(3), deviceName: "Studio", online: false, asleep: true, runningAgents: 0, maxAgents: 2, ...offers, sharing: false },
    ] };
  }
  return undefined;
}

/** Where `?preview=work&open=1`'s request runs, for its handoff snapshot. */
export function previewRunHost(): Record<string, unknown> {
  const on = new URLSearchParams(location.search).get("on");
  if (on === "cloud") return { host: jun, hostName: "Jun Ortiz", hostKind: "cloud" };
  if (on === "mine") return { host: ada, hostName: "Ada Park", hostKind: "mac" };
  return { host: jun, hostName: "Jun Ortiz", hostKind: "mac" };
}

/** `&computers=open`: focus Usage's computers line so its list shows, as a person tabbing to it sees it. */
export function openComputers() {
  if (new URLSearchParams(location.search).get("computers") !== "open") return;
  setTimeout(() => document.querySelector<HTMLButtonElement>("footer button[aria-describedby]")?.focus(), 400);
}
