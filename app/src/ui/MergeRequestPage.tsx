import { Button, DIALOG, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { ExternalLink, GitMerge, RefreshCw } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { gitlab } from "../ipc.ts";
import { hostName } from "../model/codeHost.ts";
import { replyProblem } from "../model/issueReply.ts";
import { mayMerge, type MergePage } from "../model/mergeRequest.ts";
import { mergeHeadState, mergeTalkOf, peopleOf, talkCount } from "../model/pullTalk.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { PullLoading } from "./PageLoading.tsx";
import { ByLine, ChecksRow, Description, PullFace, PullShell, StatusRow, useSend } from "./PullParts.tsx";
import { Conversation, PeopleSection, TalkBox } from "./PullTalk.tsx";
import { SettingsGroup } from "./SettingsRows.tsx";
import { useMergePage } from "./usePullPage.ts";

// A GitLab merge request inside Vix Code (6.15), laid out as a pull request's page is (PullRequestPage.tsx): its
// description, pipeline, people and discussions, and merging, read with the person's glab (merge_request.rs). Everything
// GitLab says is content, drawn only through the safe Markdown components. A comment, a reply and a review request go out
// on the person's press alone. Sending work to an agent stays on GitLab.

/** A pipeline whose jobs don't say it all. */
const PIPELINE_WORDS: Partial<Record<MergePage["pipeline"], string>> = { manual: "Waits for a job someone starts", unknown: "The pipeline’s state couldn’t be read" };

export function MergeRequestPage({ url }: { url: string }) {
  const { value: page, error, loading, refresh } = useMergePage(url);
  const [asking, setAsking] = useState(false);
  const open = useSend();
  const host = hostName(url);
  const people = useMemo(() => (page ? peopleOf({ author: page.author, conversation: [], threads: page.discussions ?? [], reviewers: page.reviewers }) : []), [page]);
  const items = useMemo(() => (page ? mergeTalkOf(page) : []), [page]);
  const tools = <>
    <Button variant="plain" aria-label="Read the merge request again" title="Read the merge request again" disabled={loading} onClick={() => void refresh()}>
      <RefreshCw size={14} aria-hidden className={loading ? "animate-spin motion-reduce:animate-none" : ""} />
    </Button>
    <Button variant="plain" title={url} onClick={() => void open.run(() => gitlab.open(url))}><ExternalLink size={14} aria-hidden />On {host}</Button>
  </>;
  const notice = <>
    {error && (
      <p role={page ? "status" : "alert"} className="flex shrink-0 items-center gap-2 border-b border-hairline px-6 py-2 text-xs text-fg-secondary">
        {page ? "Couldn’t read the merge request again. This is what it said last." : error.message}
        <Button size="sm" variant="plain" onClick={() => void refresh()}>Try again</Button>
      </p>
    )}
    {open.status.state === "failed" && <p role="alert" className="shrink-0 border-b border-hairline px-6 py-2 text-xs text-danger">{open.status.error}</p>}
  </>;
  if (!page) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <header className={`flex shrink-0 items-center gap-3 px-6 pt-3 pb-4 ${error ? "border-b border-hairline" : ""}`}>
          <h2 className="title-page min-w-0 flex-1">Merge request</h2><div className="-mr-2 flex shrink-0 items-center">{tools}</div>
        </header>
        {notice}
        {!error && <PullLoading label="Reading the merge request…" />}
      </div>
    );
  }
  const live = page.state === "open" || page.state === "draft";
  const author = people.find((person) => person.author);
  const post = async (body: string, send: () => Promise<void>) => {
    const problem = replyProblem(body);
    if (problem) throw { message: problem };
    await send();
    await refresh();
  };
  return <>
    <PullShell state={mergeHeadState(page)} mark={`!${page.number} · ${host}`} title={page.title} tools={tools} notice={notice} count={talkCount(items)}
      by={<ByLine author={page.author} face={author && <PullFace {...author} />} base={page.base} head={page.head}
        verb={live ? "wants to merge into" : page.state === "merged" ? "got this merged into" : "wanted to merge into"} />}
      action={live && <>
        <Button variant="primary" className="h-8!" disabled={!mayMerge(page)} onClick={() => setAsking(true)}><GitMerge size={14} aria-hidden />Merge</Button>
        {page.blocked && <p className="text-xs text-fg-secondary">{page.blocked}</p>}
      </>}
      talk={<>
        <PeopleSection people={people} ask={live ? {
          label: "GitLab people to ask for a review", place: "username", after: refresh,
          // GitLab may have kept some of them, so the list is read again after a refusal too.
          send: async (names) => { try { await gitlab.requestReviewers(page.url, names); } catch (failure) { await refresh(); throw failure; } },
        } : null} />
        <Conversation talk={{
          items, viewer: null, bots: [],
          reply: live ? { place: (to) => `${page.url} ${to}`, send: (to, body) => post(body, () => gitlab.reply(page.url, to, body)) } : null,
        }} note={!page.discussions ? "Couldn’t read the comments." : page.moreDiscussions ? "The oldest 100. GitLab may have newer ones." : undefined}
          box={live && <TalkBox place={page.url} label="Comment on the merge request" host={host} onSend={(body) => post(body, () => gitlab.comment(page.url, body))} />} />
      </>}>
      <Description body={page.body} />
      <SettingsGroup title="Pipeline">
        {!page.jobs ? <StatusRow sign="quiet" title="Couldn’t read its jobs" />
          : <ChecksRow checks={page.pipeline === "none" ? [] : page.jobs} empty={page.pipeline === "none" ? "No pipeline ran on this merge request." : PIPELINE_WORDS[page.pipeline] ?? "The pipeline has no jobs."}
            detail={PIPELINE_WORDS[page.pipeline]} row={(job) => ({ note: job.note })} />}
      </SettingsGroup>
    </PullShell>
    {asking && mayMerge(page) && <Sheet page={page} host={host} onClose={() => setAsking(false)} refresh={refresh} />}
  </>;
}

function Sheet({ page, host, onClose, refresh }: { page: MergePage; host: string; onClose: () => void; refresh: () => Promise<void> }) {
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const merge = useSend();
  const busy = merge.status.state === "sending";
  const close = () => { if (!busy) onClose(); };
  const go = () => merge.run(async () => {
    await gitlab.merge(page.url, page.headSha!);
    await refresh();
    onClose();
  });
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="merge-title" aria-describedby="merge-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}
        className={`absolute top-[18vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <p className="truncate text-xs text-fg-tertiary">!{page.number} · {page.title}</p>
        <h2 id="merge-title" className={`mt-1 ${SHEET_TITLE}`}>Merge into <code className="font-mono">{page.base}</code>?</h2>
        <div id="merge-body" className={`mt-3 space-y-2 ${SHEET_TEXT}`}>
          <p>{host} merges it the way this merge request is set up there, squashing and removing its branch included.</p>
          <p>Vix Code checks the merge request again first and never bypasses the project’s rules.</p>
        </div>
        {merge.status.state === "failed" && <p role="alert" className="mt-4 text-danger">{merge.status.error}</p>}
        <div className={SHEET_ACTIONS}>
          <Button autoFocus disabled={busy} onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void go()}><GitMerge size={14} />{busy ? "Merging…" : `Merge into ${page.base}`}</Button>
        </div>
      </div>
    </div>
  );
}
