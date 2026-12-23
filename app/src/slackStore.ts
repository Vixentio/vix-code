// The Slack app's state: each team's connection for Settings › Slack, which requests came from Slack, and a finished
// request's result on its way there. All of it goes through Rust's checked forms (src-tauri/src/slack.rs); nothing here
// connects or changes a workspace. Origins are read once for a project when its requests are listed, never polled, and a
// read that fails says nothing: a request without its mark is still the request. A result is sent only by the person's
// press, as the preview they read: a preview that no longer holds is replaced and read again, never sent for them.

import type { AccountSummary } from "./ipc.ts";
import type { Sharing } from "./model/cloud.ts";
import {
  needsOrigin, parseOrigin, parseOrigins, parsePreview, parseResult, parseSlackState, parseWorkUpdates, resultWords, staleResult, workId,
  type SlackOrigins, type SlackResult, type SlackState,
} from "./model/slack.ts";
import { notOnServer, peopleWords } from "./model/teamPeople.ts";
import type { WorkItem } from "./model/work.ts";

/** What was read this recently isn't read again when the page opens. */
export const SLACK_FRESH = 30_000;

export interface TeamSlack {
  loading: boolean;
  loadedAt: number | null;
  state: SlackState | null;
  /** Whether work updates go to a channel; null when the server didn't say. */
  updates: boolean | null;
  failure: string | null;
}

export interface SlackPageState {
  teams: Record<string, TeamSlack>;
  origins: SlackOrigins;
  /** Each opened, finished request's result and its sends, by the work's id. */
  results: Record<string, SlackResult>;
}

export const emptySlack: SlackPageState = { teams: {}, origins: {}, results: {} };
const noResult: SlackResult = { available: false, last: null, preview: null, busy: null, failure: null };
const noTeam: TeamSlack = { loading: false, loadedAt: null, state: null, updates: null, failure: null };

export interface SlackPorts {
  sharing?: Sharing;
  slack?: { state(share: string): Promise<unknown>; resultRead(work: string): Promise<unknown>; resultPreview(work: string): Promise<unknown>; resultSend(preview: string): Promise<unknown>; openConnections(team: string | null): Promise<void>; openThread(work: string): Promise<void> };
  now(): number;
}

type Context = { slack: SlackPageState; account: AccountSummary | null; localOnly: boolean; work: { items: WorkItem[] } };

export function createSlack(ports: SlackPorts, get: () => Context, put: (change: Partial<SlackPageState>) => void) {
  /** Requests already asked about, for the account they were asked with. */
  let account: string | null = null;
  let asked = new Set<string>();
  let opened = new Set<string>();
  let seen: WorkItem[] | null = null;
  let reading = false;
  /** This server has no `resultRead`: it isn't asked again for this account. */
  let noResults = false;

  const putTeam = (share: string, change: Partial<TeamSlack>) =>
    put({ teams: { ...get().slack.teams, [share]: { ...(get().slack.teams[share] ?? noTeam), ...change } } });

  /** Who's signed in, or null; another account starts over. */
  function signedIn(): string | null {
    const now = get();
    const user = now.account?.signedIn && !now.localOnly ? now.account.userId : null;
    if (user !== account) [account, asked, opened, seen, noResults] = [user, new Set(), new Set(), null, false];
    return user;
  }

  async function load(share: string, force = false) {
    const { slack, sharing } = ports;
    const before = get().slack.teams[share] ?? noTeam;
    const user = signedIn();
    if (!slack || !sharing || !user || before.loading) return;
    if (!force && before.loadedAt !== null && ports.now() - before.loadedAt < SLACK_FRESH) return;
    putTeam(share, { loading: true });
    try {
      const [state, updates] = await Promise.all([slack.state(share), sharing("teamNotifications", { share }).then(parseWorkUpdates, () => null)]);
      if (signedIn() === user) putTeam(share, { state: parseSlackState(state), updates, failure: null, loadedAt: ports.now() });
    } catch (error) {
      if (signedIn() === user) putTeam(share, { failure: peopleWords(error) });
    } finally {
      if (get().slack.teams[share]) putTeam(share, { loading: false });
    }
  }

  /** Marks the listed requests that came from Slack: one read per project with a request not asked about yet. */
  async function sync() {
    const user = signedIn();
    const { items } = get().work;
    if (!user || !ports.sharing || reading || items === seen) return;
    seen = items;
    reading = true;
    try {
      for (const { share, project, works } of needsOrigin(items, asked)) {
        for (const work of works) asked.add(work);
        const found = await ports.sharing("playbookList", { share, project }).then(parseOrigins, () => null);
        if (signedIn() !== user) return;
        if (!found) continue;
        const origins = { ...get().slack.origins };
        for (const work of works) origins[work] ??= null;
        for (const origin of found) origins[origin.work] = origin;
        put({ origins });
      }
    } finally {
      reading = false;
    }
    // Requests listed while it read.
    if (get().work.items !== seen) await sync();
  }

  /** An opened request the project's newest didn't hold: its own run says where it came from. */
  async function request(id: string) {
    const work = workId(id);
    const user = signedIn();
    if (!work || !user || !ports.sharing || get().slack.origins[work] || opened.has(work)) return;
    opened.add(work);
    const origin = await ports.sharing("playbookRunRead", { work }).then(parseOrigin, () => null);
    if (origin?.work === work && signedIn() === user) put({ origins: { ...get().slack.origins, [work]: origin } });
  }

  const reasonOf = (error: unknown) => (error && typeof error === "object" && "reason" in error ? (error as { reason: unknown }).reason : null);
  const putResult = (work: string, change: Partial<SlackResult>) =>
    put({ results: { ...get().slack.results, [work]: { ...(get().slack.results[work] ?? noResult), ...change } } });

  /** Whether a finished request's result can be sent, and its last send. A server without it, or no answer: no button. */
  async function result(id: string) {
    const work = workId(id);
    const user = signedIn();
    if (!work || !user || !ports.slack || noResults || get().slack.results[work]?.busy) return;
    const read = await ports.slack.resultRead(work).then(parseResult, (error) => { noResults ||= notOnServer(error); return null; });
    // A preview opened meanwhile keeps its own answer.
    if (signedIn() === user && !get().slack.results[work]?.busy) putResult(work, read ?? { available: false });
  }

  /** The exact message and where it goes. Posts nothing. */
  async function previewResult(id: string, why: string | null = null) {
    const work = workId(id);
    const user = signedIn();
    if (!work || !user || !ports.slack || get().slack.results[work]?.busy) return;
    putResult(work, { busy: "preview", preview: null, failure: null });
    let change: Partial<SlackResult>;
    try {
      const preview = parsePreview(await ports.slack.resultPreview(work));
      change = { preview, failure: preview ? why : "Vix Code can’t show this message exactly, so it can’t be sent from here." };
    } catch (error) {
      change = { failure: resultWords(reasonOf(error)) ?? peopleWords(error) };
    }
    if (signedIn() === user) putResult(work, { ...change, busy: null });
  }

  /** Posts the preview the person read, by its id. Vixentio posts it once however often this is asked. */
  async function sendResult(id: string) {
    const work = workId(id);
    const user = signedIn();
    const now = work ? get().slack.results[work] : undefined;
    if (!work || !user || !ports.slack || !now?.preview || now.preview.sent || now.busy) return;
    putResult(work, { busy: "send", failure: null });
    try {
      const { last } = parseResult(await ports.slack.resultSend(now.preview.id));
      if (signedIn() === user) putResult(work, { busy: null, preview: null, last: last ?? now.last });
    } catch (error) {
      if (signedIn() !== user) return;
      const reason = reasonOf(error);
      const known = resultWords(reason);
      putResult(work, { busy: null, failure: known ?? (reason === "offline" || reason === "server"
        ? "Vix Code can’t tell whether it was sent. Send it again: Vixentio never posts the same message twice." : peopleWords(error)) });
      if (staleResult(reason)) await previewResult(work, "Nothing was sent: the message changed. This is the new one.");
    }
  }

  /** Puts the preview away without sending. */
  function closeResult(id: string) {
    const work = workId(id);
    if (work && get().slack.results[work]?.busy !== "send") putResult(work, { preview: null, failure: null });
  }

  /** Runs one opener of Rust's; the failure in words, or null. */
  async function open(action: Promise<void> | undefined): Promise<string | null> {
    try {
      await action;
      return null;
    } catch (error) {
      const message = error && typeof error === "object" && "message" in error ? (error as { message: unknown }).message : null;
      return typeof message === "string" && message ? message : "Vix Code couldn’t open your browser.";
    }
  }

  return {
    load, sync, request, result, previewResult: (work: string) => previewResult(work), sendResult, closeResult,
    /** A team's Connections page on vixentio.ai, or the person's own. */
    openConnections: (team: string | null) => open(ports.slack?.openConnections(team)),
    /** The Slack thread a request came from: Rust builds the link from the request's id. */
    openThread: (work: string) => open(ports.slack?.openThread(work)),
  };
}
