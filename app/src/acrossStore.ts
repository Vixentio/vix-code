// The pull requests of one change across repositories name each other in their descriptions (model/across.ts). Each is
// published by itself; once two have numbers the person can add a line for each other one to each description. Only on
// their press: it tells one repository's readers the other's name, and one may be public where the other isn't. A
// failure is said on the request; the publish stays as it is.

import type { Failure } from "./ipc.ts";
import { linkable, LINKS_GITHUB_ONLY, linksOwed, partViews } from "./model/across.ts";
import type { Request } from "./model/request.ts";
import type { Ports, State } from "./store.ts";

export function createAcross(
  ports: Pick<Ports, "github">,
  read: () => Pick<State, "requests" | "acrossLinking">,
  set: (acrossLinking: Record<string, boolean>) => void,
  save: (request: Request) => void,
  failureOf: (error: unknown) => Failure,
) {
  const again = new Set<string>();

  async function add(id: string) {
    const request = read().requests[id];
    const url = request?.publication?.pullRequest?.url;
    const owed = request ? linksOwed(request, read().requests) : [];
    if (!url || !owed.length) return;
    let linkError: string | undefined;
    if (!ports.github?.link) linkError = "Links can’t be added here.";
    else if (!linkable([url, ...owed])) linkError = LINKS_GITHUB_ONLY;
    else {
      try {
        await ports.github.link(url, owed);
      } catch (error) {
        linkError = failureOf(error).message;
      }
    }
    // The request may have moved on meanwhile: only its links change.
    const current = read().requests[id];
    if (!current?.across) return;
    const { linkError: _old, linked = [], ...across } = current.across;
    const now = linkError === undefined ? [...linked, ...owed] : linked;
    save({ ...current, across: { ...across, ...(now.length ? { linked: now } : {}), ...(linkError === undefined ? {} : { linkError }) } });
  }

  return {
    /** Adds what is missing to every published part's description, one after the other. */
    async link(id: string) {
      const request = read().requests[id];
      const key = request?.across?.parts[0]?.request;
      if (!request || !key) return;
      // Another part published meanwhile: once more when this pass ends.
      if (read().acrossLinking[key]) return void again.add(key);
      set({ ...read().acrossLinking, [key]: true });
      do {
        again.delete(key);
        for (const view of partViews(request, read().requests)) await add(view.part.request);
      } while (again.has(key));
      const { [key]: _done, ...rest } = read().acrossLinking;
      set(rest);
    },
  };
}
