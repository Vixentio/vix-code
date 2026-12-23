// Trying a request in the person's own folder (`folderTryV1`, model/folderTry.ts). It goes in when they ask, follows the
// request while its agents go on, and comes out when they ask. One request at a time for each project.

import type { Failure } from "./ipc.ts";
import { laneFeature } from "./model/engineFeatures.ts";
import type { TryState, Tries } from "./model/folderTry.ts";
import { reviewable, writers } from "./model/publication.ts";
import type { Request } from "./model/request.ts";
import type { Ports, State } from "./store.ts";

export function createTries(
  ports: Pick<Ports, "folderTry">,
  read: () => Pick<State, "requests" | "engine" | "tries">,
  set: (tries: Tries) => void,
  failureOf: (error: unknown) => Failure,
) {
  const calls = () => (laneFeature(read().engine, "folderTry") ? ports.folderTry : undefined);
  const put = (project: string, change: TryState) => set({ ...read().tries, [project]: { ...read().tries[project], ...change } });
  const threads = (request: Request) => writers(request).map((lane) => lane.threadId);
  /** Requests that changed again while their files were going in. */
  const again = new Set<string>();

  /** The request that is in its project's folder now. */
  const isIn = (request: Request) => {
    const on = read().tries[request.projectId]?.on;
    return !!on && writers(request).some((lane) => on.threads.includes(lane.threadId));
  };

  async function bring(id: string): Promise<void> {
    const request = read().requests[id];
    const api = calls();
    if (!request || !api || !reviewable(request)) return;
    const project = request.projectId;
    if (read().tries[project]?.busy) {
      again.add(id);
      return;
    }
    put(project, { busy: "putting", error: undefined, files: undefined, stayed: undefined });
    try {
      put(project, { on: await api.put(threads(request)), busy: undefined });
    } catch (error) {
      const { message, files } = failureOf(error);
      put(project, { busy: undefined, error: message, files });
    }
    if (again.delete(id) && isIn(request)) await bring(id);
  }

  return {
    /** When the engine is there: what it still has in the projects' folders. */
    async load() {
      const list = await calls()?.list().catch(() => null);
      if (!list) return;
      const kept = Object.entries(read().tries).filter(([, state]) => state.busy);
      set({ ...Object.fromEntries(list.map((on) => [on.project, { on }])), ...Object.fromEntries(kept) });
    },

    bring,

    /** The request's change moved: a turn ended, or something was taken back. Only a request that is in the folder. */
    async settled(id: string) {
      const request = read().requests[id];
      if (request && isIn(request)) await bring(id);
    },

    async takeOut(project: string) {
      const api = calls();
      if (!api || !read().tries[project]?.on || read().tries[project]?.busy) return;
      put(project, { busy: "takingOut", error: undefined, files: undefined });
      try {
        const { left } = await api.takeOut(project);
        put(project, { on: undefined, busy: undefined, stayed: left.length ? left : undefined });
      } catch (error) {
        put(project, { busy: undefined, error: failureOf(error).message });
      }
    },
  };
}
