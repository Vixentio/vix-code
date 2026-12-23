import { Button } from "@vixentio/ui";
import { ArrowLeft, FileText, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { COMMENT_MAX, inOrder, type PageComment, type TeamPage } from "../model/teamPages.ts";
import { ago } from "../model/words.ts";
import { EmptyState } from "./EmptyState.tsx";
import { useStore } from "./useStore.ts";

// Pages the person's teams shared (docs/team-pages.md): the list, and one page with what people said about it. The page
// itself is never drawn here: it opens in the locked preview window. Titles, names and comments are people's words,
// shown as text.

const COLUMN = "mx-auto w-full max-w-[720px] px-6 pt-8 pb-12";
const FIELD = "w-full rounded-control border border-hairline bg-surface-content px-2 py-1.5 text-[13px] leading-5 text-fg outline-none placeholder:text-fg-tertiary focus:border-control disabled:opacity-50";
const comments = (open: number) => (open ? `${open} open comment${open === 1 ? "" : "s"}` : "");

export function TeamPages() {
  const [state, store] = useStore();
  const { teams } = state.teamPages;
  useEffect(() => { void store.teamPages.probe(store.get().teamProjects); }, [store]);
  const groups = Object.entries(teams).map(([share, { pages }]) => ({ share, pages, title: state.teamProjects.find((each) => each.share === share)?.teamTitle ?? "Your team" }));
  const any = groups.some((group) => group.pages.length);
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={COLUMN}>
        <h1 className="title-pane">Team pages</h1>
        <p className="mt-1 text-fg-secondary">Reports, plans and mock-ups people shared from their agents’ work.</p>
        {!any && <EmptyState className="mt-16" icon={FileText} title="No pages yet">
          When an agent makes an HTML file, open it in the request’s changes and choose “Share this page with the team…”.
        </EmptyState>}
        {groups.filter((group) => group.pages.length).map((group) => (
          <section key={group.share} className="mt-6" aria-label={group.title}>
            {groups.length > 1 && <h2 className="mb-1 text-xs font-medium text-fg-secondary">{group.title}</h2>}
            <ul className="divide-y divide-hairline border-y border-hairline">
              {group.pages.map((page) => (
                <li key={page.id}>
                  <button type="button" onClick={() => store.show({ kind: "page", id: page.id })} className="flex w-full items-baseline gap-3 px-1 py-2.5 text-left hover:bg-hover">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{page.title}</span>
                      <span className="block truncate text-xs text-fg-secondary">{page.projectName ? `${page.projectName} · ` : ""}{page.publisherName} · {ago(page.sharedAt)}{page.version > 1 ? ` · version ${page.version}` : ""}</span>
                    </span>
                    <span className="shrink-0 text-xs text-fg-secondary">{comments(page.open)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

export function TeamPageView({ id }: { id: string }) {
  const [state, store] = useStore();
  const view = state.teamPages.open[id];
  const [draft, setDraft] = useState("");
  const [removing, setRemoving] = useState(false);
  const signedIn = !!state.account?.signedIn;
  useEffect(() => { if (signedIn) void store.teamPages.load(id); }, [signedIn, id, store]);
  const read = view?.read;
  const page = read?.page;
  const target = page ? store.teamPages.target(page) : null;
  const back = () => store.show({ kind: "pages" });
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className={COLUMN}>
        <button type="button" onClick={back} className="flex items-center gap-1 rounded-control text-xs text-fg-secondary hover:text-fg"><ArrowLeft size={12} />Team pages</button>
        {!page ? <p className="mt-6 text-fg-secondary" role={view?.failure ? "alert" : "status"}>{!signedIn ? "Sign in to see your team’s pages." : view?.failure ?? "Reading the page…"}</p> : <>
          <header className="mt-3 flex flex-wrap items-start gap-x-3 gap-y-2">
            <div className="min-w-0 flex-1">
              <h1 className="title-pane break-words">{page.title}</h1>
              <p className="mt-1 text-fg-secondary">Shared by {page.publisherName} {ago(page.sharedAt)}{page.projectName ? ` · ${page.projectName}` : ""} · version {page.version}</p>
            </div>
            <Button size="sm" variant="plain" aria-label="Refresh" title="Refresh" disabled={view?.loading} onClick={() => void store.teamPages.load(id)}>
              <RefreshCw size={13} className={view?.loading ? "motion-safe:animate-spin" : ""} />
            </Button>
            <Button variant="primary" disabled={!read?.html} onClick={() => void store.teamPages.show(id)}>Open page</Button>
          </header>
          <p className="mt-3 text-xs text-fg-secondary">
            It opens in a window of its own, without scripts or the network. {page.publisherName}’s agent or {page.publisherName} made it, not Vixentio: it never needs your password.
          </p>
          {view?.failure && <p role="alert" className="mt-3 text-danger">{view.failure}</p>}
          <h2 className="mt-8 text-xs font-medium text-fg-secondary">Comments</h2>
          {!read!.comments.length && <p className="mt-2 text-fg-secondary">Nobody has said anything yet.</p>}
          <ul className="mt-1 divide-y divide-hairline">
            {inOrder(read!.comments).map((comment) => <Comment key={comment.id} page={page} comment={comment} busy={!!view?.busy} target={target} sending={view?.sending?.comment === comment.id ? view.sending.words : null} />)}
          </ul>
          {view?.said && <p role="status" className="mt-3 text-fg-secondary">{view.said}</p>}
          {page.canComment ? (
            <form className="relative mt-4" onSubmit={(event) => { event.preventDefault(); void store.teamPages.comment(id, draft).then((sent) => { if (sent) setDraft(""); }); }}>
              <label htmlFor="page-comment" className="sr-only">Your comment</label>
              <textarea id="page-comment" rows={3} value={draft} maxLength={COMMENT_MAX} disabled={view?.busy} onChange={(event) => setDraft(event.target.value)}
                placeholder={`Say something about version ${page.version}`} className={FIELD} />
              {view?.error && <p role="alert" className="mt-1 text-danger">{view.error}</p>}
              <div className="mt-2 flex items-center justify-between gap-3">
                <p className="text-xs text-fg-tertiary">Your team sees it. Agents get it only when someone sends it to them.</p>
                <Button type="submit" disabled={view?.busy || !draft.trim()}>Comment</Button>
              </div>
            </form>
          ) : <p className="mt-4 text-xs text-fg-secondary">Viewers can read comments but not write them.{view?.error ? ` ${view.error}` : ""}</p>}
          {page.canRemove && (
            <div className="mt-10 flex flex-wrap items-center gap-3 border-t border-hairline pt-4 text-xs text-fg-secondary">
              {removing ? <>
                <span className="min-w-0 flex-1">Remove this page and its comments for everyone? This can’t be undone. The file it came from stays.</span>
                <Button size="sm" onClick={() => setRemoving(false)}>Keep</Button>
                <Button size="sm" variant="danger" disabled={view?.busy} onClick={() => void store.teamPages.remove(id).then((gone) => { if (gone) back(); })}>Remove</Button>
              </> : <Button size="sm" onClick={() => setRemoving(true)}>Remove from the team…</Button>}
            </div>
          )}
        </>}
      </div>
    </div>
  );
}

function Comment({ page, comment, busy, target, sending }: { page: TeamPage; comment: PageComment; busy: boolean; target: "here" | "team" | null; sending: string | null }) {
  const [, store] = useStore();
  const pages = store.teamPages;
  return (
    <li className="py-3">
      <p className="text-xs text-fg-secondary">
        <span className="font-medium text-fg">{comment.authorName ?? "Someone who left"}</span> · {ago(comment.createdAt)} · {comment.version === page.version ? "this version" : `about version ${comment.version}`}
        {comment.resolved && ` · resolved${comment.resolvedByName ? ` by ${comment.resolvedByName}` : ""}`}
      </p>
      <p className={`selectable mt-1 break-words whitespace-pre-wrap ${comment.resolved ? "text-fg-secondary" : ""}`}>{comment.body}</p>
      {sending !== null ? (
        <div className="mt-2">
          <label htmlFor={`send-${comment.id}`} className="text-xs text-fg-secondary">What the agent will be told. Change it if you like.</label>
          <textarea id={`send-${comment.id}`} autoFocus rows={10} value={sending} maxLength={4_000} disabled={busy} onChange={(event) => pages.edit(page.id, event.target.value)} className={`mt-1 ${FIELD}`} />
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" disabled={busy} onClick={() => pages.edit(page.id, null)}>Cancel</Button>
            <Button size="sm" variant="primary" disabled={busy || !sending.trim()} onClick={() => void pages.propose(page.id)}>Send to the agent</Button>
          </div>
        </div>
      ) : (page.canComment || comment.canRemove) && (
        <div className="mt-1.5 flex flex-wrap gap-1">
          {target && !comment.resolved && <Button size="sm" disabled={busy} onClick={() => pages.send(page.id, comment)}>Send to the agent…</Button>}
          {page.canComment && <Button size="sm" variant="plain" disabled={busy} onClick={() => void pages.resolve(page.id, comment.id, !comment.resolved)}>{comment.resolved ? "Reopen" : "Resolve"}</Button>}
          {comment.canRemove && <Button size="sm" variant="plain" disabled={busy} onClick={() => void pages.removeComment(page.id, comment.id)}>Remove</Button>}
        </div>
      )}
    </li>
  );
}
