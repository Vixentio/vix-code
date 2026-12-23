// Team memory's state: each team project's memory, read through `sharing` (`memoryRead`, Rust's checked form in
// src-tauri/src/backend.rs), a person's decisions on its items and their own facts and rules. The server decides who
// may each time and answers the item as it now is; the page shows that answer at once and reads again in the
// background. An older server without team memory answers `unknown_action`: the page and its sidebar row are left out.
// Counts for the sidebar come from a short read (`limit: 1`) of each linked team project when the team's projects load.

import type { AccountSummary } from "./ipc.ts";
import type { Sharing, TeamProject } from "./model/cloud.ts";
import { members } from "./model/team.ts";
import {
  draftProblem, memoryNotOnServer, memoryWords, parseMemoryFeature, parseMemoryItem, parseTeamMemory, proposeBody, withItem,
  type MemoryDecision, type MemoryDraft, type TeamMemory,
} from "./model/teamMemory.ts";

/** At most this many linked team projects are counted for the sidebar, one short read each. */
export const MEMORY_PROBES = 20;
/** A page read this recently isn't read again when it opens. */
export const MEMORY_FRESH = 20_000;

export interface MemoryPage {
  loading: boolean;
  loadedAt: number | null;
  memory: TeamMemory | null;
  /** A sentence when the memory couldn't be read. */
  failure: string | null;
  /** Team members' names by user id, for who wrote and decided each item. */
  names: Record<string, string>;
  /** The item (or "propose") a control is working on. */
  pending: string | null;
  /** The last control's refusal, on the item (or "propose") it was for. */
  problem: { id: string; words: string } | null;
}

export interface TeamMemoryState {
  pages: Record<string, MemoryPage>;
  /** What waits and what's saved in each linked team project, from the short reads. */
  counts: Record<string, { asked: number; saved: number }>;
  /** False once the server said it has no team memory; null until it has said anything. */
  available: boolean | null;
  /** Whether team memory is on for this account (the server's staged rollout): read with a page, and off once a
   *  proposal is refused with `feature_off`; null while nothing says. */
  feature: boolean | null;
}

export const emptyTeamMemory: TeamMemoryState = { pages: {}, counts: {}, available: null, feature: null };

export const memoryKey = (share: string, project: string) => `${share}:${project}`;

const refusedAs = (error: unknown) => (error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : error);

const emptyPage: MemoryPage = { loading: false, loadedAt: null, memory: null, failure: null, names: {}, pending: null, problem: null };

type Context = { teamMemory: TeamMemoryState; account: AccountSummary | null; teamProjects: TeamProject[] };

export function createTeamMemory(
  ports: { sharing?: Sharing; newID(): string; now(): number; memoryFeature?: () => Promise<unknown> },
  get: () => Context,
  patch: (change: Partial<TeamMemoryState>) => void,
) {
  const page = (key: string): MemoryPage => get().teamMemory.pages[key] ?? emptyPage;
  const put = (key: string, change: Partial<MemoryPage>) =>
    patch({ pages: { ...get().teamMemory.pages, [key]: { ...page(key), ...change } } });
  const count = (key: string, memory: TeamMemory) =>
    patch({ counts: { ...get().teamMemory.counts, [key]: memory.counts }, available: true });

  async function load(share: string, project: string, force = false) {
    const call = ports.sharing;
    const { account } = get();
    if (!call || !account?.signedIn) return;
    const key = memoryKey(share, project);
    const before = page(key);
    if (before.loading || (!force && before.loadedAt !== null && ports.now() - before.loadedAt < MEMORY_FRESH)) return;
    put(key, { loading: true });
    const asksFeature = !!ports.memoryFeature && (force || get().teamMemory.feature === null);
    const [read, team, feature] = await Promise.allSettled([
      call("memoryRead", { share, project, limit: 500 }),
      call("teamMembers", { share }),
      asksFeature ? ports.memoryFeature!() : Promise.resolve(undefined),
    ]);
    if (get().account !== account) return;
    // A failed or unclear read keeps what was known.
    const on = asksFeature && feature.status === "fulfilled" ? parseMemoryFeature(feature.value) : null;
    if (on !== null) patch({ feature: on });
    const names = team.status === "fulfilled" ? Object.fromEntries(members(team.value).map((m) => [m.user, m.name])) : page(key).names;
    if (read.status === "fulfilled") {
      const memory = parseTeamMemory(read.value);
      put(key, { loading: false, loadedAt: ports.now(), memory, failure: null, names });
      count(key, memory);
    } else {
      if (memoryNotOnServer(read.reason)) patch({ available: false });
      put(key, { loading: false, failure: memoryWords(read.reason), names });
    }
  }

  /** The sidebar's counts: one short read of each linked team project this computer has a folder for. */
  async function probe(links: readonly TeamProject[]) {
    const call = ports.sharing;
    const { account } = get();
    if (!call || !account?.signedIn) return;
    const linked = links.filter((link) => link.localProjectIds?.length).slice(0, MEMORY_PROBES);
    await Promise.all(linked.map(async (link) => {
      try {
        const memory = parseTeamMemory(await call("memoryRead", { share: link.share, project: link.project, limit: 1 }));
        if (get().account === account) count(memoryKey(link.share, link.project), memory);
      } catch (error) {
        if (get().account === account && memoryNotOnServer(error)) patch({ available: false });
      }
    }));
  }

  /** One control at a time on a page: its answer shown at once, then the page read again for what it moved. */
  async function control(share: string, project: string, id: string, work: (call: Sharing) => Promise<unknown>): Promise<boolean> {
    const call = ports.sharing;
    const { account } = get();
    const key = memoryKey(share, project);
    if (!call || !account?.signedIn || page(key).pending) return false;
    put(key, { pending: id, problem: null });
    try {
      const changed = parseMemoryItem(await work(call));
      if (get().account !== account) return false;
      const memory = page(key).memory;
      put(key, { pending: null, memory: memory && changed ? { ...memory, items: withItem(memory.items, changed) } : memory });
      void load(share, project, true);
      return true;
    } catch (error) {
      if (get().account !== account) return false;
      put(key, { pending: null, problem: { id, words: memoryWords(error) } });
      if (refusedAs(error) === "feature_off") patch({ feature: false });
      return false;
    }
  }

  return {
    load,
    probe,
    /** Save (with the person's edited words), refuse, retire, bring back, or withdraw their own proposal. */
    decide(share: string, project: string, item: string, decision: MemoryDecision, text?: string) {
      const words = text?.replace(/\s+/g, " ").trim();
      return control(share, project, item, (call) => call("memoryDecide", { item, decision, ...(decision === "save" && words ? { text: words } : {}) }));
    },
    /** A person's own fact or rule (or a change of a saved one): the owner's is saved, an editor's waits for an approver.
     *  `item`: its id, for one who keeps it. */
    propose(share: string, project: string, draft: MemoryDraft, item = ports.newID()) {
      const problem = draftProblem(draft);
      if (problem) {
        put(memoryKey(share, project), { problem: { id: "propose", words: problem } });
        return Promise.resolve(false);
      }
      return control(share, project, "propose", (call) => call("memoryPropose", proposeBody(draft, item, share, project)));
    },
    clearProblem(share: string, project: string) {
      put(memoryKey(share, project), { problem: null });
    },
  };
}
