// Links that open a place in Vix Code (docs/links.md). A link can come from any web page or message, so opening one
// only navigates: it starts no agent, sends and answers nothing, changes no setting, adds no project and signs in to
// nothing. The hooks are all it can reach. A new request's words wait as an offer until New request takes them as a
// draft (ui/LinkedText.tsx), and never replace a draft unless the person says so.

import { linkTo, parseTaken, type CopiedPlace, type LinkPlace } from "./model/links.ts";
import type { WorkItem } from "./model/work.ts";
import type { RequestPrefill, State, View } from "./store.ts";
import { pullRequestRows } from "./ui/taskRows.ts";

export interface LinksPort {
  /** The link that waits, once, and this build's scheme. */
  take(): Promise<unknown>;
  copy(text: string): Promise<void>;
}

export interface LinksState {
  /** This build's scheme; "" until Rust says it. */
  scheme: string;
  /** Words a link brought for a new request, not taken yet. */
  offer: string | null;
  /** The words in New request came from a link, which it says until they're sent or cleared. */
  came: boolean;
  /** A link is leaving New request, so its words are kept: a link must not cost the person their draft. */
  leaving: boolean;
}
export const EMPTY_LINKS: LinksState = { scheme: "", offer: null, came: false, leaving: false };

const NOT_HERE: Record<Exclude<LinkPlace["kind"], "new" | "invitations">, string> = {
  request: "That request isn’t on this computer.",
  goal: "That goal isn’t on this computer.",
  project: "That project isn’t on this computer.",
  pull: "That pull request isn’t one of the requests on this computer.",
};

export function createLinks(ports: { links?: LinksPort; newID(): string }, read: () => State, set: (change: Partial<LinksState>) => void, hooks: {
  show(view: View): void;
  /** A teammate's request, as the team's list opens it. */
  work(item: WorkItem): void;
  loadWork(): Promise<unknown>;
  /** The team invitations addressed to the person, read again. */
  loadInvitations(): Promise<unknown>;
  pickProject(id: string): void;
  /** New request, fresh, with these words. */
  begin(prefill: RequestPrefill): void;
  say(words: string): void;
}) {
  /** A place on screen. New request, left for it, keeps its words (NewRequest.tsx asks `keeps` as it goes). */
  function leave(go: () => void) {
    if (read().view.kind === "new") set({ leaving: true });
    go();
  }

  async function open(place: LinkPlace) {
    const { kind } = place;
    switch (kind) {
      case "request": {
        const here = Object.values(read().requests).find((request) => request.id === place.id || request.cloud?.work?.toLowerCase() === place.id);
        if (here) return leave(() => hooks.show({ kind: "thread", id: here.id }));
        // One of the team's, which the person can already see under Team work.
        if (read().account?.signedIn && !read().work.loadedAt) await hooks.loadWork().catch(() => undefined);
        const item = read().account?.signedIn ? read().work.items.find((each) => each.id.toLowerCase() === place.id) : undefined;
        return item ? leave(() => hooks.work(item)) : hooks.say(NOT_HERE[kind]);
      }
      case "goal":
        return read().goals.list.some((goal) => goal.id === place.id) ? leave(() => hooks.show({ kind, id: place.id })) : hooks.say(NOT_HERE[kind]);
      case "project":
        if (!read().projects.some((project) => project.id === place.id)) return hooks.say(NOT_HERE[kind]);
        hooks.pickProject(place.id);
        return hooks.show({ kind: "new" });
      case "pull": {
        // Only one that a request here made: a link never has GitHub read anything else.
        const row = pullRequestRows(Object.values(read().requests), []).find((each) => each.url === place.url);
        const page = row?.open.kind === "pull" ? row.open : null;
        return page ? leave(() => hooks.show(page)) : hooks.say(NOT_HERE[kind]);
      }
      case "invitations":
        void hooks.loadInvitations();
        return leave(() => hooks.show({ kind: "settings", section: "account" }));
      case "new":
        if (place.text.trim()) set({ offer: place.text });
        // New request with words in it stays as it is; a draft kept beside a terminal comes back with it.
        if (read().view.kind !== "new") hooks.show({ kind });
    }
  }

  return {
    /** Opens the link that waits, if one does. At launch, and each time Rust says one came. */
    async take() {
      if (!ports.links) return;
      const { scheme, place, refused } = parseTaken(await ports.links.take().catch(() => null));
      if (scheme && scheme !== read().links.scheme) set({ scheme });
      if (place) await open(place);
      else if (refused) hooks.say("Vix Code can’t open that link.");
    },
    to: (place: CopiedPlace) => linkTo(read().links.scheme, place),
    async copy(place: CopiedPlace) {
      const link = linkTo(read().links.scheme, place);
      try {
        if (!link || !ports.links) throw null;
        await ports.links.copy(link);
      } catch {
        hooks.say("Couldn’t copy the link.");
      }
    },
    /** The offer is in the composer (`came`), or the person doesn't want it. */
    settle: (came = false) => set({ offer: null, ...(came ? { came } : {}) }),
    came: (came: boolean) => { if (came !== read().links.came) set({ came }); },
    /** The next thing to leave New request (a finding's press, BeforeStart.tsx) keeps its words too. */
    hold: () => set({ leaving: true }),
    /** Asked as New request leaves the screen: whether its words stay for when it's back. */
    keeps() {
      const { leaving } = read().links;
      if (leaving) set({ leaving: false });
      return leaving;
    },
    /** The person chose the link's words over their draft: a fresh New request, so a draft from To do or a goal stays
     *  what it was. */
    use() {
      const { offer } = read().links;
      if (offer === null) return;
      set({ offer: null });
      hooks.begin({ text: offer, project: null, bot: "", suggestion: `link:${ports.newID()}`, link: true });
    },
  };
}
