// Development only: links that open a place, a project's worktrees and where its folder stands, over any preview.
// &link=new        a link brings words for an empty New request
// &link=offer      the same, beside a draft
// &link=missing    a link to a request that isn't on this computer
// &link=refused    one Vix Code doesn't open
// &worktrees=1     ?preview=settings&section=projects: a project's worktrees; &worktrees=none, &worktrees=failed
// &removing=1      the same page: Remove's question for acme-web
// &find=sleep      ?preview=settings: the settings a search finds; &pick=1 opens the first
// &ready=behind    a goal's New request: the branch is behind its remote; &ready=gone, &ready=plain (not a repository)

import { emit } from "@tauri-apps/api/event";

import type { Store } from "../store.ts";

const word = (name: string) => new URLSearchParams(location.search).get(name);
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const TEXT = "Refunds over €500 round down by a cent.\n\nFind where the amount is rounded, fix it and add a test with €500.01.";

let waiting: object | null = null;

export function previewPlaces(command: string, args: Record<string, unknown>): unknown {
  if (command === "link_take") {
    const answer = { scheme: "vixentio-code-dev", link: null, refused: false, ...waiting };
    waiting = null;
    return answer;
  }
  if (command === "projects_list" && word("worktrees")) {
    return ["acme-web", "acme-api"].map((name, at) => ({ id: `00000000-0000-4000-8000-00000000000${at + 1}`, name, root: `/Users/ada/code/${name}` }));
  }
  if (command === "project_worktrees") {
    if (word("worktrees") === "failed") throw { reason: "worktreesUnavailable", message: "Couldn't list this project's worktrees." };
    if (word("worktrees") === "none") return [];
    const tree = { locked: false, missing: false, changed: false };
    return [
      { ...tree, folder: "/Users/ada/code/acme-web refunds", branch: "refs/heads/fix/refund-rounding", head: "1f3a9c20", changed: true },
      { ...tree, folder: "/Users/ada/code/worktrees/checkout-redesign-with-a-long-folder-name-that-keeps-going/acme-web", branch: "refs/heads/checkout-redesign", head: "77b01e4d" },
      { ...tree, folder: "/Users/ada/code/acme-web-look", branch: null, head: "0c9d2b71" },
      { ...tree, folder: "/Volumes/Backup/acme-web", branch: "refs/heads/release", head: "a4410f0e", locked: true, missing: true, changed: null },
    ];
  }
  if (command === "project_ready") {
    const ready = word("ready");
    if (String(args.reference ?? "").startsWith("refs/remotes/")) return { folder: true, repository: true, upstream: null, behind: 0 };
    return { folder: ready !== "gone", repository: ready !== "gone" && ready !== "plain", upstream: "refs/remotes/origin/main", behind: ready === "behind" ? 14 : 0 };
  }
  return undefined;
}

/** A link comes, as Rust says it: the page is told, and takes it. */
export async function bring(link: object) {
  waiting = link;
  await emit("link://opened");
}

export async function seedPlaces(store: Store) {
  const link = word("link"), find = word("find");
  const press = word("worktrees") ? "Worktrees of acme-web" : word("removing") ? "Remove acme-web" : null;
  for (let i = 0; i < 100 && !store.get().loaded; i += 1) await later(50);
  for (let i = 0; press && i < 100; i += 1) {
    const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${press}"]`);
    if (button) { button.click(); return; }
    await later(50);
  }
  for (let i = 0; find && i < 100; i += 1) {
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Search settings"]');
    if (field) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, find);
      field.dispatchEvent(new Event("input", { bubbles: true }));
      if (word("pick")) { await later(100); document.querySelector<HTMLButtonElement>('ul[aria-label="Matching settings"] button')?.click(); }
      return;
    }
    await later(50);
  }
  if (!link) return;
  await later(600);
  if (link === "offer") {
    store.show({ kind: "terminal", id: "" });
    store.keepNewRequest("Rename the refund endpoint and keep the old one for a release.");
  }
  await bring(link === "missing" ? { link: { kind: "request", id: "00000000-0000-4000-8000-000000000009" } } : link === "refused" ? { refused: true } : { link: { kind: "new", text: TEXT } });
}
