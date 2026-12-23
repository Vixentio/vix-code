import { Button } from "@vixentio/ui";
import { GitMerge } from "lucide-react";
import type { ReactNode } from "react";

import { afterWork, baseBranch, canSync, canWaitForBase, gettable, mergeWords, newsWords, type Named } from "../model/baseSync.ts";
import { syncsBaseHere } from "../model/engineFeatures.ts";
import { mergePlace } from "../model/mergeRequest.ts";
import { mergeOpen, writers, type Publication } from "../model/publication.ts";
import type { Request } from "../model/request.ts";
import { delivered, siteOf } from "../model/pushOnly.ts";
import { useStore } from "./useStore.ts";

const FILES_SHOWN = 8;

function Words({ words: [before, branch, after] }: { words: Named }) {
  return <>{before}{branch && <code className="selectable font-mono text-fg">{branch}</code>}{after}</>;
}

/** One fact about what was merged into a copy, its files and what can be done about it. */
export function MergeRow({ words, files, label, children }: { words: Named; files?: readonly string[]; label?: string; children?: ReactNode }) {
  const shown = files?.slice(0, FILES_SHOWN) ?? [];
  const more = (files?.length ?? 0) - shown.length;
  return (
    <div className="flex min-w-0 items-start gap-2 text-xs text-fg-secondary">
      <GitMerge size={13} aria-hidden className="mt-[5px] shrink-0 text-fg-tertiary" />
      <div className="flex min-h-6 min-w-0 flex-1 flex-wrap items-start gap-x-3 gap-y-1.5">
        <div className="min-w-0 flex-1 basis-56 leading-5">
          <p role="status" className="py-0.5"><Words words={words} /></p>
          {shown.length > 0 && (
            <ul aria-label={label} className="selectable font-mono">
              {shown.map((path) => <li key={path} className="truncate" title={path}>{path}</li>)}
              {more > 0 && <li className="font-sans text-fg-tertiary">and {more} more</li>}
            </ul>
          )}
        </div>
        {children && <span className="flex max-w-full shrink-0 flex-wrap gap-2">{children}</span>}
      </div>
    </div>
  );
}

/**
 * The base of a request that isn't published yet, in Review (`syncBaseV1`): what it has that the request hasn't and
 * the button that brings it in; then where the request stands, its conflicts for the lane's agent, and Undo while
 * nothing was built on it. Nothing at all when the base has no news.
 */
export function BaseSync({ request, publication, locked }: { request: Request; publication: Publication | undefined; locked: boolean }) {
  const [state, store] = useStore();
  const { id } = request;
  const { news, busy, error, files } = state.bases[id] ?? { moved: 0 };
  if (delivered(publication) || !syncsBaseHere(state.engine)) return null;
  const merge = publication?.merge;
  const said = news && !merge?.unfinished && !(publication && mergeOpen(publication)) ? newsWords(news) : null;
  if (!merge && !said && !error) return null;
  const off = locked || (!!busy && busy !== "looking");
  const get = () => void store.bases.get(id);
  const undo = () => void store.bases.undo(id);
  return (
    <section aria-label="Base branch" className="mt-3 flex min-w-0 flex-col gap-2 px-1">
      {merge && (
        <MergeRow words={mergeWords(merge, writers(request).length)} files={merge.conflicts} label="Files with conflict markers">
          {merge.unfinished ? (
            <Button size="sm" variant="primary" disabled={off} onClick={merge.unfinished === "sync" ? get : undo}>{busy === "getting" || busy === "undoing" ? "Finishing…" : "Finish"}</Button>
          ) : <>
            {merge.undo && <Button size="sm" variant="plain" disabled={off} onClick={undo}>{busy === "undoing" ? "Undoing…" : "Undo"}</Button>}
            {!!merge.conflicts.length && (
              <Button size="sm" variant="primary" disabled={off} onClick={() => void store.bases.resolve(id)}>{busy === "asking" ? "Sending…" : "Resolve with the agent"}</Button>
            )}
          </>}
        </MergeRow>
      )}
      {said && news && (
        <MergeRow words={said} files={news.files} label="Files both changed">
          {gettable(news) && (
            <Button size="sm" disabled={off} onClick={get}>{busy === "getting" ? "Getting…" : <>Get the latest <span className="max-w-40 truncate">{news.branch}</span></>}</Button>
          )}
        </MergeRow>
      )}
      {error && (
        <MergeRow words={[error, "", ""]} files={files} label="Files edited in the copy">
          {!merge?.unfinished && <Button size="sm" variant="plain" disabled={off || busy === "looking"} onClick={() => void store.bases.look(id)}>Check again</Button>}
        </MergeRow>
      )}
    </section>
  );
}

/**
 * The Git panel's way to the same base: the button, now or once the agents finish, and what came of it as Review says it.
 * A published request's base goes into its branch instead, from its pull request's page.
 */
export function LaneBase({ request, base, publishing }: { request: Request; base: string; publishing: boolean }) {
  const [state, store] = useStore();
  const { publication } = request;
  if (publication?.pullRequest) {
    const { url } = publication.pullRequest;
    if (mergePlace(url)) return <p>This request is published. Update its branch on GitLab.</p>;
    return <>
      <p>This request is published. Its branch is updated from the pull request.</p>
      <Button size="sm" variant="quiet" onClick={() => store.show({ kind: "pull", url, request: request.id })}>Open pull request</Button>
    </>;
  }
  if (publication?.pushed) return <p>This request is pushed. Update its branch on {siteOf(publication.pushed)}.</p>;
  const { news, busy, waiting, current } = state.bases[request.id] ?? { moved: 0 };
  const now = canSync(request), later = canWaitForBase(request);
  const open = !!publication && mergeOpen(publication);
  const getting = busy === "getting";
  return <>
    {waiting ? <WaitingBase request={request} /> : (now || later) && !open && !gettable(news) && (
      <Button size="sm" variant="quiet" className="max-w-full" disabled={publishing || !!busy} onClick={() => void store.bases.get(request.id)}>
        {getting ? "Getting…" : <><span className="shrink-0">Get the latest</span><span className="truncate">{baseBranch(request) ?? (base || "base")}</span>{later && <span className="shrink-0">{afterWork(request)}</span>}</>}
      </Button>
    )}
    {!now && !later && <p>Available once the request has a finished change.</p>}
    {current && <p role="status">This request already has the latest <code className="font-mono">{current}</code>.</p>}
    <BaseSync request={request} publication={publication} locked={publishing} />
  </>;
}

/** Over the composer while the request's agents work: the base comes in once they stop. */
export function WaitingBase({ request }: { request: Request }) {
  const [state, store] = useStore();
  if (!state.bases[request.id]?.waiting) return null;
  const branch = baseBranch(request);
  return (
    <div role="status" className="mb-2 flex min-h-8 min-w-0 items-center gap-2 pr-0.5 pl-3.5 text-xs text-fg-secondary">
      <GitMerge size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
      <span className="min-w-0 flex-1 break-words">
        <Words words={[branch ? "The latest " : "The latest base", branch ?? "", ` comes in ${afterWork(request)}.`]} />
      </span>
      <Button size="sm" variant="plain" className="shrink-0" onClick={() => store.bases.dontWait(request.id)}>Cancel</Button>
    </div>
  );
}
