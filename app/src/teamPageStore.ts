// Pages shared with a team (model/teamPages.ts, docs/team-pages.md): the sheet that shares an HTML file of a lane's copy
// ("Share this page with the team…"), each team's list, and one page with its comments. The server decides who may each
// time. One without pages, or with them switched off, answers so and nothing here offers them. What the sheet shows is
// what's sent: the page without its scripts and anything outside it, checked for passwords and keys by the engine.
// Which request and file a shared page came from stays on this computer.

import type { Failure } from "./ipc.ts";
import { secretName, textOff, type SecretFinding } from "./model/attachments.ts";
import { checkOutgoing, type Sharing, type TeamProject } from "./model/cloud.ts";
import { guidance, steering } from "./model/cloudWatch.ts";
import { workOfRequest } from "./model/follow.ts";
import { PAGE_BYTES, pageHtml, type PageHtml } from "./model/pageHtml.ts";
import { commentWords, pageRefusal, parsePage, parsePageList, parsePageRead, TITLE_MAX, type PageComment, type PageRead, type TeamPage } from "./model/teamPages.ts";
import { shareTeam } from "./shareStore.ts";
import type { State } from "./store.ts";

export interface PagePort {
  file(thread: string, path: string): Promise<string>;
  open(title: string, html: string): Promise<void>;
}

export interface PageSheet {
  thread: string;
  path: string;
  to: { share: string; project: string; team: string; name: string } | null;
  title: string;
  /** What will be shared, exactly; null while it's read, or when it can't be (`problem`). */
  html: PageHtml | null;
  problem: string | null;
  /** Possible passwords and keys, and where: nothing is shared while there are any. */
  secrets: string[];
  /** The page this file was shared as before: its id and the version it's at. */
  before: { id: string; version: number } | null;
  busy: boolean;
  error: string | null;
  shared: TeamPage | null;
}

export interface OpenPage {
  read: PageRead | null;
  loading: boolean;
  failure: string | null;
  busy: boolean;
  error: string | null;
  /** The words of a comment about to go to a teammate's agent, as the person left them. */
  sending: { comment: string; words: string } | null;
  said: string | null;
}
const BLANK: OpenPage = { read: null, loading: false, failure: null, busy: false, error: null, sending: null, said: null };

export interface TeamPagesState {
  /** The teams whose server keeps pages. */
  teams: Readonly<Record<string, { pages: TeamPage[]; canShare: boolean }>>;
  open: Readonly<Record<string, OpenPage>>;
  sheet: PageSheet | null;
}
export const EMPTY_TEAM_PAGES: TeamPagesState = { teams: {}, open: {}, sheet: null };

export interface PagePorts {
  teamPage?: PagePort;
  scan?(text: string): Promise<SecretFinding[]>;
  sharing?: Sharing;
  preferences?: Pick<Storage, "getItem" | "setItem">;
  newID(): string;
  /** Makes a page safe to share and show; the tests' own where there is no document to read it with. */
  preparePage?: typeof pageHtml;
}

interface Origin { share: string; request: string; thread: string; path: string }
const ORIGINS = "vixcode.teamPages";
const UNCHECKED = "Vix Code couldn’t check this page for passwords and keys, so it can’t be shared.";
const fileName = (path: string) => path.split("/").pop() ?? path;
const reasonOf = (error: unknown) => String((error as { reason?: unknown } | null)?.reason ?? "");

export function createTeamPages(
  ports: PagePorts,
  read: () => State,
  set: (change: Partial<TeamPagesState>) => void,
  failureOf: (error: unknown) => Failure,
  /** Puts words in a lane's message box and opens it; nothing is sent. */
  write: (request: string, thread: string, words: string) => void,
) {
  let turn = 0;
  const prepare = ports.preparePage ?? pageHtml;
  const state = () => read().teamPages;
  const user = () => { const { account, localOnly } = read(); return account?.signedIn && !localOnly ? account.userId : null; };
  const call = async (action: string, body: Record<string, unknown>) => {
    if (!ports.sharing) throw { reason: "unknown_action" };
    return ports.sharing(action, body);
  };

  /** Where each page shared from here came from, by page. */
  function origins(): Record<string, Origin> {
    try {
      const kept = JSON.parse(ports.preferences?.getItem(ORIGINS) ?? "{}") as Record<string, Origin>;
      return kept && typeof kept === "object" && !Array.isArray(kept) ? kept : {};
    } catch { return {}; }
  }
  function keep(id: string, origin: Origin) {
    try { ports.preferences?.setItem(ORIGINS, JSON.stringify(Object.fromEntries([...Object.entries(origins()).filter(([each]) => each !== id), [id, origin]].slice(-200)))); }
    catch { /* Sharing the same file again makes another page. */ }
  }

  /** The request here a page came from, and its lane: comments on it go in that lane's message box. */
  function here(page: TeamPage): { request: string; thread: string } | null {
    const { requests } = read();
    const origin = origins()[page.id];
    const request = (origin && requests[origin.request]) ?? Object.values(requests).find((each) => page.work && workOfRequest(each) === page.work);
    if (!request || request.cloud) return null;
    const lane = request.lanes.find((each) => each.threadId === origin?.thread) ?? request.lanes[0];
    return lane && !lane.gone ? { request: request.id, thread: lane.threadId } : null;
  }

  async function list(share: string) {
    const who = user();
    if (!who) return;
    try {
      const answer = parsePageList(await call("pageList", { share }));
      if (user() === who && answer) set({ teams: { ...state().teams, [share]: answer } });
    } catch (error) {
      if (user() !== who || !["unknown_action", "invalid_action", "notAllowed", "pages_unavailable", "share_not_found", "team_not_found"].includes(reasonOf(error))) return;
      const { [share]: _gone, ...teams } = state().teams;
      set({ teams });
    }
  }

  const patch = (id: string, change: Partial<OpenPage>) => set({ open: { ...state().open, [id]: { ...BLANK, ...state().open[id], ...change } } });
  const place = (id: string, answer: unknown) => {
    const next = parsePageRead(answer);
    if (!next || next.page.id !== id) throw { reason: "invalid_answer" };
    const kept = state().open[id]?.read;
    patch(id, { read: { ...next, html: next.html ?? (kept?.page.version === next.page.version ? kept.html : null) }, failure: null });
    const team = state().teams[next.page.share];
    if (team) set({ teams: { ...state().teams, [next.page.share]: { ...team, pages: team.pages.map((each) => (each.id === id ? next.page : each)) } } });
  };
  async function load(id: string) {
    const who = user();
    if (!who || state().open[id]?.loading) return;
    patch(id, { loading: true });
    try {
      const answer = await call("pageRead", { page: id });
      if (user() === who) place(id, answer);
    } catch (error) {
      // Someone taken out of the team, or a page that's gone: nothing of it stays on screen.
      if (user() === who) patch(id, { failure: pageRefusal(error), ...(reasonOf(error) === "page_not_found" ? { read: null } : {}) });
    } finally {
      if (user() === who) patch(id, { loading: false });
    }
  }
  async function change(id: string, action: string, body: Record<string, unknown>): Promise<boolean> {
    if (state().open[id]?.busy) return false;
    patch(id, { busy: true, error: null, said: null });
    try { place(id, await call(action, body)); return true; }
    catch (error) { patch(id, { error: pageRefusal(error) }); return false; }
    finally { patch(id, { busy: false }); }
  }

  const sheet = () => state().sheet;
  const patchSheet = (change: Partial<PageSheet>) => { const now = sheet(); if (now) set({ sheet: { ...now, ...change } }); };

  return {
    /** The team a request's project is shared with, when its server keeps pages and this person may share one. */
    offered(request: { projectId: string }, projects: readonly TeamProject[]) {
      const { to } = shareTeam(request, projects);
      return to && ports.teamPage && state().teams[to.share]?.canShare ? to : null;
    },
    probe: (links: readonly TeamProject[]) => Promise.all([...new Set(links.map((each) => each.share))].slice(0, 20).map(list)).then(() => undefined),
    list,
    load,

    /** "Share this page with the team…": reads the file as it is now and shows what would be shared. */
    async start(request: string, thread: string, path: string) {
      const state = read(), local = state.requests[request];
      if (!ports.teamPage || !local) return;
      const { to, why } = shareTeam(local, state.teamProjects);
      const mine = ++turn;
      const current = () => mine === turn && sheet() !== null;
      set({ sheet: { thread, path, to, title: fileName(path).slice(0, TITLE_MAX), html: null, problem: to ? null : why, secrets: [], before: null, busy: false, error: null, shared: null } });
      if (!to) return;
      if (textOff(state.engine.features?.attachmentSecrets) || !ports.scan) return patchSheet({ problem: UNCHECKED });
      try {
        const html = prepare(await ports.teamPage.file(thread, path));
        if (!current()) return;
        if (!html) return patchSheet({ problem: "Without its scripts there’s nothing to see on this page, so it can’t be shared. Ask the agent for a page that needs no scripts." });
        if (html.bytes > PAGE_BYTES) return patchSheet({ problem: `This page is ${Math.ceil(html.bytes / 1000).toLocaleString("en")} KB without its scripts. A shared page can be up to ${PAGE_BYTES / 1000} KB; large pictures inside it are usually why.` });
        let secrets: string[];
        try { secrets = (await ports.scan(html.html)).slice(0, 20).map((each) => `${secretName(each.kind)}${each.line ? `, line ${each.line}` : ""}`); }
        catch { return current() && patchSheet({ problem: UNCHECKED }); }
        const known = Object.entries(origins()).reverse().find(([, each]) => each.share === to.share && each.request === request && each.path === path)?.[0];
        let before: PageSheet["before"] = null;
        if (known) {
          try { const answer = parsePageRead(await call("pageRead", { page: known })); if (answer?.page.canUpdate) before = { id: known, version: answer.page.version }; }
          catch (error) { if (reasonOf(error) !== "page_not_found") throw error; }
        }
        if (current()) patchSheet({ html, secrets, before, ...(html.title ? { title: html.title } : {}) });
      } catch (error) {
        if (current()) patchSheet({ problem: reasonOf(error) === "invalidInput" ? failureOf(error).message : pageRefusal(error) });
      }
    },
    rename: (title: string) => patchSheet({ title: title.slice(0, TITLE_MAX) }),
    close() { if (!sheet()?.busy) { turn += 1; set({ sheet: null }); } },
    /** The page as teammates will see it, in the preview window. */
    async preview() {
      const now = sheet();
      if (!now?.html || !ports.teamPage) return;
      patchSheet({ error: null });
      try { await ports.teamPage.open(now.title, now.html.html); } catch (error) { patchSheet({ error: failureOf(error).message }); }
    },
    async share() {
      const now = sheet();
      const title = now?.title.trim();
      if (!now?.html || !now.to || !title || now.secrets.length || now.busy || now.shared) return;
      const owner = Object.values(read().requests).find((request) => request.lanes.some((lane) => lane.threadId === now.thread));
      const id = now.before?.id ?? ports.newID().toLowerCase();
      const work = owner && (owner.cloud?.share ?? owner.localTeam?.share) === now.to.share ? workOfRequest(owner) : null;
      patchSheet({ busy: true, error: null });
      try {
        checkOutgoing(title);
        const page = parsePage(await call("pagePublish", { page: id, share: now.to.share, project: now.to.project, ...(work ? { work } : {}), title, html: now.html.html, expected: now.before?.version ?? 0 }));
        if (!page) throw { reason: "invalid_answer" };
        if (owner) keep(id, { share: now.to.share, request: owner.id, thread: now.thread, path: now.path });
        patchSheet({ shared: page });
        void list(now.to.share);
      } catch (error) { patchSheet({ error: pageRefusal(error) }); }
      finally { patchSheet({ busy: false }); }
    },

    /** A shared page, made safe again here whatever its sender's app did, in the preview window. */
    async show(id: string) {
      const page = state().open[id]?.read;
      const html = page?.html ? prepare(page.html) : null;
      if (!page || !ports.teamPage) return;
      if (!html) return patch(id, { error: "This page can’t be shown here." });
      patch(id, { error: null });
      try { await ports.teamPage.open(page.page.title, html.html); } catch (error) { patch(id, { error: failureOf(error).message }); }
    },
    async comment(id: string, words: string): Promise<boolean> {
      const page = state().open[id]?.read?.page;
      const body = words.trim();
      if (!page || !body) return false;
      try { checkOutgoing(body); } catch (error) { patch(id, { error: pageRefusal(error) }); return false; }
      return change(id, "pageComment", { page: id, comment: ports.newID(), version: page.version, body });
    },
    resolve: (id: string, comment: string, resolved: boolean) => change(id, "pageCommentResolve", { comment, resolved }),
    removeComment: (id: string, comment: string) => change(id, "pageCommentRemove", { comment }),
    async remove(id: string): Promise<boolean> {
      const page = state().open[id]?.read?.page;
      if (!page || state().open[id]?.busy) return false;
      patch(id, { busy: true, error: null });
      try {
        await call("pageRemove", { page: id });
        const { [id]: _gone, ...open } = state().open;
        set({ open });
        void list(page.share);
        return true;
      } catch (error) { patch(id, { error: pageRefusal(error), busy: false }); return false; }
    },

    /** Whose agent a comment on this page can go to: a request here, a teammate's (the team's request), or nobody. */
    target(page: TeamPage): "here" | "team" | null { return here(page) ? "here" : page.work && page.canComment ? "team" : null; },
    /** "Send to the agent": here, the words land in that request's message box; elsewhere they're shown to edit first. */
    send(id: string, comment: PageComment) {
      const page = state().open[id]?.read?.page;
      if (!page) return;
      const words = commentWords(page, comment);
      const local = here(page);
      if (local) write(local.request, local.thread, words);
      else if (page.work) patch(id, { sending: { comment: comment.id, words }, said: null, error: null });
    },
    edit: (id: string, words: string | null) => { const now = state().open[id]?.sending; if (now) patch(id, { sending: words === null ? null : { ...now, words: words.slice(0, 4_000) } }); },
    /** As guidance on the team's request, by the server's own rules: the person driving it decides unless that's you. */
    async propose(id: string) {
      const { read: open, sending, busy } = state().open[id] ?? BLANK;
      const work = open?.page.work;
      if (!work || !sending?.words.trim() || busy) return;
      patch(id, { busy: true, error: null });
      try {
        const now = steering(await call("steerSnapshot", { work }), work);
        let decides = false;
        await guidance(() => ({ work, agent: null, steering: now }), () => ports.newID(), async (action, body) => { await call(action, body); decides = !!now?.canDecide; }).propose(sending.words);
        patch(id, { sending: null, said: decides ? "Sent to the agent." : "Sent. The person driving the request decides whether the agent gets it." });
      } catch (error) { patch(id, { error: pageRefusal(error) }); }
      finally { patch(id, { busy: false }); }
    },
  };
}
