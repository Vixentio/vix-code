// What a request's agents made together, as one running app (`finishedAppV1`). Each agent works in a copy of its own, with
// its own dev server. Once all of them finished, the engine puts their work together in one copy with one server, and the
// agents' own servers and the pages at them go. With one agent, its own copy is the app.

import type { Failure } from "./ipc.ts";
import { devServerTab } from "./model/browser.ts";
import { laneFeature } from "./model/engineFeatures.ts";
import { reviewable, writers } from "./model/publication.ts";
import { racing } from "./model/race.ts";
import type { Request } from "./model/request.ts";
import type { Ports, State } from "./store.ts";

export interface FinishedApp {
  /** What its server goes by, where a lane has its thread's id. */
  id: string;
  /** The agents' work it was made of: another once one of them goes on. */
  of: string;
  /** Being put together. */
  busy?: boolean;
  error?: string;
}

/** The agents' work as it is now: another once one of them is told more, or something is taken back. */
const version = (request: Request) => writers(request).map(({ threadId, thread }) =>
  [threadId, thread?.items.filter((item) => item.kind === "you").length, thread?.task?.added, thread?.task?.removed].join(":")).join(" ");

/** Finished work that is in no single copy: more than one agent changed something. */
export const together = (request: Request): boolean => reviewable(request) && !racing(request) && writers(request).length > 1;

export function createFinishedApps(
  ports: Pick<Ports, "finishedApp" | "newID">,
  read: () => Pick<State, "requests" | "engine" | "apps" | "environments" | "browser">,
  set: (apps: State["apps"]) => void,
  hooks: {
    /** Its server's states are to be shown from now on. */
    adopt(app: string): void;
    archive(app: string): Promise<void>;
    /** `fresh`: the server just started, so a page that is open already shows an older one. */
    openPage(app: string, port: number, fresh: boolean): Promise<void>;
    closePage(thread: string, tab: number): Promise<void>;
  },
  failureOf: (error: unknown) => Failure,
) {
  const api = () => (laneFeature(read().engine, "finishedApp") ? ports.finishedApp : undefined);
  const put = (request: string, app: FinishedApp) => set({ ...read().apps, [request]: app });
  const env = (thread: string) => read().environments.lanes[thread];
  const live = (thread: string) => ["starting", "running"].includes(env(thread)?.state ?? "");
  /** Apps whose page opens once their server answers. */
  const opening = new Set<string>();

  /** The pages at an agent's own dev server, which is about to stop. */
  function pagesOf(thread: string): number[] {
    const port = env(thread)?.port;
    const lane = read().browser.lanes[thread];
    if (!port || !lane) return [];
    return lane.tabs.filter((tab) => devServerTab({ ...lane, tabs: [tab], active: tab.id }, port) !== null).map((tab) => tab.id);
  }

  async function run(request: Request, open: boolean): Promise<void> {
    const call = api();
    const before = read().apps[request.id];
    if (!call || !together(request) || before?.busy) return;
    const app: FinishedApp = { id: before?.id ?? ports.newID(), of: version(request), busy: true };
    const threads = writers(request).map((lane) => lane.threadId);
    const pages = request.lanes.flatMap(({ threadId }) => pagesOf(threadId).map((tab) => ({ thread: threadId, tab })));
    if (open || pages.length || pagesOf(app.id).length) opening.add(app.id);
    hooks.adopt(app.id);
    put(request.id, app);
    try {
      await call.run(app.id, request.projectId, threads, request.lanes.filter((lane) => lane.thread && !lane.thread.cloud).map((lane) => lane.threadId));
      put(request.id, { ...app, busy: undefined });
      await Promise.all(pages.map(({ thread, tab }) => hooks.closePage(thread, tab)));
    } catch (error) {
      opening.delete(app.id);
      const { message, reason, files } = failureOf(error);
      put(request.id, { ...app, busy: undefined, error: reason === "baseConflict"
        ? `Two agents changed the same lines${files?.length ? ` in ${files.slice(0, 3).join(", ")}` : ""}. Settle it in Review, then try the app.` : message });
    }
  }

  return {
    owns: (id: string): boolean => Object.values(read().apps).some((app) => app.id === id),
    /** An agent's turn ended. When it was the last one, and the agents ran the app while they worked, the finished one
     *  takes over from theirs. Once for each version of the work. */
    async settled(id: string) {
      const request = read().requests[id];
      if (!request || !together(request)) return;
      const app = read().apps[id];
      if (app?.of === version(request) || !(request.lanes.some((lane) => live(lane.threadId)) || (app && live(app.id)))) return;
      await run(request, false);
    },
    /** Its server's state changed: the page opens when it answers. */
    async moved(app: string) {
      const now = env(app);
      if (now?.state === "failed" || now?.state === "stopped") opening.delete(app);
      if (now?.state === "running" && opening.delete(app)) await hooks.openPage(app, now.port, true);
    },
    /** Try it: the page of the finished app, started first when it isn't running or the agents went on since. */
    async tryIt(id: string) {
      const request = read().requests[id];
      if (!request) return;
      const app = read().apps[id];
      if (app && app.of === version(request) && env(app.id)?.state === "running") return hooks.openPage(app.id, env(app.id)!.port, false);
      if (app && live(app.id) && app.of === version(request)) return void opening.add(app.id);
      await run(request, true);
    },
    /** The request was published or went away. */
    async forget(id: string) {
      const app = read().apps[id];
      if (!app) return;
      const { [id]: _, ...rest } = read().apps;
      opening.delete(app.id);
      set(rest);
      await hooks.archive(app.id);
    },
  };
}
