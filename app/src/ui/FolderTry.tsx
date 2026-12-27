import { Button, Menu, MenuItem } from "@vixentio/ui";
import { FolderInput } from "lucide-react";

import { laneFeature } from "../model/engineFeatures.ts";
import { stayedWords, tryWords } from "../model/folderTry.ts";
import { reviewable, writers } from "../model/publication.ts";
import type { Request } from "../model/request.ts";
import { withRemoved } from "../removeProject.ts";
import { useStore } from "./useStore.ts";

const FILES_SHOWN = 8;

/** In Review: puts the request's changes into the person's own folder, says so while they're there, and takes them out. */
export function FolderTryRow({ request, locked }: { request: Request; locked: boolean }) {
  const [state, store] = useStore();
  const { id, projectId } = request;
  const root = state.projects.find((project) => project.id === projectId)?.root;
  if (!laneFeature(state.engine, "folderTry") || request.cloud) return null;
  const { on, busy, error, files, stayed } = state.tries[projectId] ?? {};
  const own = !!on && writers(request).some((lane) => on.threads.includes(lane.threadId));
  if (!own && !reviewable(request)) return null;
  const listed = own ? on.left : files ?? stayed ?? [];
  const words = busy === "putting" ? "Putting the changes into your folder…" : busy === "takingOut" ? "Taking the changes out…"
    : error ?? (own ? tryWords(on) : on ? "Another request is being tried in this folder." : stayed ? stayedWords(stayed) : "Try these changes with your own dev server.");
  return (
    <section aria-label="Your folder" className="mt-3 flex min-w-0 items-start gap-2 px-1 text-xs text-fg-secondary">
      <FolderInput size={13} aria-hidden className="mt-[5px] shrink-0 text-fg-tertiary" />
      <div className="flex min-h-6 min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1 basis-56 leading-5">
          <p role="status" className="py-0.5">{words}</p>
          {listed.length > 0 && !busy && (
            <ul aria-label="Files you changed" className="selectable font-mono">
              {listed.slice(0, FILES_SHOWN).map((path) => <li key={path} className="truncate" title={path}>{path}</li>)}
              {listed.length > FILES_SHOWN && <li className="font-sans text-fg-tertiary">and {listed.length - FILES_SHOWN} more</li>}
            </ul>
          )}
        </div>
        {on ? <Button size="sm" disabled={!!busy} onClick={() => void store.tries.takeOut(projectId)}>Take out</Button>
          : <Button size="sm" disabled={!!busy || locked} title={`Copies the changed files into ${root ?? "the project’s folder"}. Git isn’t touched, and Take out undoes it.`}
              onClick={() => void store.tries.bring(id)}>Try in my folder</Button>}
      </div>
    </section>
  );
}

/** The status bar's plain line while a request's changes are in a folder of the person's, wherever they are in the app. */
export function FolderTryStatus() {
  const [state, store] = useStore();
  return Object.entries(state.tries).map(([id, { on, busy, error }]) => {
    if (!on) return null;
    // Its project can have been taken out of Vix Code meanwhile: the changes are still in the folder, and Take out works.
    const request = Object.values(withRemoved(state)).find((each) => !each.cloud && writers(each).some((lane) => on.threads.includes(lane.threadId)));
    const here = state.projects.find((project) => project.id === id), name = here?.name ?? request?.projectName ?? "a removed project";
    return (
      <Menu key={id} label={`${name}: a request’s changes are in ${here ? "your folder" : "a folder you removed from Vix Code"}`} place="above-right" width="w-64"
        triggerClassName="flex h-6 max-w-56 shrink-0 items-center gap-1.5 rounded-control px-1.5 text-warning hover:bg-hover"
        trigger={<><FolderInput size={13} aria-hidden className="shrink-0" /><span className="truncate">Trying in {name}</span></>}>
        <p className="px-2 py-1.5 text-xs leading-5 text-fg-secondary wrap-anywhere">{error ?? `${request ? `“${request.title}”` : "A request’s change"} is in ${here ? `your ${name} folder` : "a folder you removed from Vix Code"}.`}</p>
        {request && here && <MenuItem onClick={() => store.show({ kind: "thread", id: request.id, review: true })}>Open the request</MenuItem>}
        <MenuItem disabled={!!busy} onClick={() => void store.tries.takeOut(id)}>Take out</MenuItem>
      </Menu>
    );
  });
}
