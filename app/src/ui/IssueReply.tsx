// The issue a request came from, once the request has a result: Comment on the issue…, and Close the issue… once its
// pull request is merged. Each opens what will happen first (the exact words and the issue's address), and only the
// button there does it. A Linear issue has its own (LinearReply.tsx).

import { Button, Card } from "@vixentio/ui";
import { CircleCheck, CircleDot, MessageSquare } from "lucide-react";
import { useEffect, useRef } from "react";

import { mergePlace } from "../model/mergeRequest.ts";
import { hasResult, issueAddress, mayClose, replyProblem, writable, type PullState } from "../model/issueReply.ts";
import { issueLine } from "../model/issues.ts";
import type { Request } from "../model/request.ts";
import { siteOf } from "../model/pushOnly.ts";
import { LinearReply } from "./LinearReply.tsx";
import { useMergePage, usePullPage } from "./usePullPage.ts";
import { useStore } from "./useStore.ts";

const WORDS = "w-full resize-y rounded-control border border-hairline bg-surface-content px-3 py-2 text-[13px] leading-5 text-fg outline-none focus:border-control disabled:opacity-60";

export function IssueReply({ request, className = "" }: { request: Request; className?: string }) {
  const { issue } = request;
  if (!issue || !hasResult(request)) return null;
  return (
    <section aria-label="The issue this came from" className={`min-w-0 text-xs text-fg-secondary ${className}`}>
      <Reply request={request} />
    </section>
  );
}

function Reply({ request }: { request: Request }) {
  const [state, store] = useStore();
  const { id, issue } = request;
  const url = request.publication?.pullRequest?.url ?? null;
  const gitlab = !!url && !!mergePlace(url);
  const pull = usePullPage(gitlab ? null : url).page?.state;
  const merge = useMergePage(gitlab ? url : null).value?.state;
  const pullState: PullState = pull ?? merge ?? null;
  const reply = state.issueReplies[id];
  const card = useRef<HTMLDivElement>(null);
  const open = reply?.open ?? null;
  // What opens below the button takes the focus and comes into view whole.
  useEffect(() => {
    if (!open) return;
    card.current?.focus({ preventScroll: true });
    card.current?.scrollIntoView({ block: "nearest" });
  }, [open]);
  if (issue?.source === "linear") return <LinearReply id={id} issue={issue} pullState={pullState} words={WORDS} />;
  if (!writable(issue)) return null;
  const { busy = null, now = null, unsure = false, failure = null, text = "", commented = false } = reply ?? {};
  const closed = now?.open === false;
  const problem = replyProblem(text);
  const address = now?.url ?? issueAddress(issue);
  const again = (unsure || (!now && !!failure)) && !busy;
  return (
    <>
      <div className="flex min-h-7 min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <p className="flex min-w-0 flex-1 basis-56 items-center gap-2">
          {closed ? <CircleCheck size={13} aria-hidden className="shrink-0 text-fg-tertiary" /> : <CircleDot size={13} aria-hidden className="shrink-0 text-fg-tertiary" />}
          <span className="min-w-0 truncate" title={issueLine(issue)}>From <span className="font-mono">#{issue.number}</span> {issue.title}</span>
        </p>
        {!open && <div className="flex flex-wrap items-center gap-2">
          {(commented || closed) && <span role="status">{[commented && "You commented", closed && "Closed"].filter(Boolean).join(" · ")}</span>}
          <Button size="sm" title="Shows the words before anything is posted" onClick={() => void store.issueReplies.show(id, "comment", pullState)}>
            <MessageSquare size={12} aria-hidden />{commented ? "Comment again…" : "Comment on the issue…"}
          </Button>
          {mayClose(request, pullState) && !closed && <Button size="sm" onClick={() => void store.issueReplies.show(id, "close", pullState)}>Close the issue…</Button>}
        </div>}
      </div>
      {request.publication?.pushed && !closed && (
        <p className="mt-1 text-xs leading-5">Vix Code can’t see when a pull request on {siteOf(request.publication.pushed)} is merged. Close the issue yourself then.</p>
      )}
      {open && (
        <div ref={card} tabIndex={-1} role="group" aria-label={open === "comment" ? "Comment on the issue" : "Close the issue"} className="mt-2 outline-none"
          onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); store.issueReplies.cancel(id); } }}>
          <Card>
            <p className="text-[13px] font-medium text-fg">{open === "comment" ? `Comment on #${issue.number}` : `Close #${issue.number}?`}</p>
            <p className="selectable mt-1 font-mono text-[11px] wrap-anywhere">{address}</p>
            {open === "comment" ? (
              <textarea aria-label="The comment" rows={4} value={text} maxLength={20_000} disabled={busy === "sending" || unsure}
                className={`mt-3 ${WORDS}`} onChange={(event) => store.issueReplies.edit(id, event.target.value)} />
            ) : (
              <p className="mt-2 leading-5">{closed ? "It’s closed already." : "The change is merged. Closing tells everyone who follows the issue that it’s done."}</p>
            )}
            <p className="mt-2 leading-5">{open === "comment" ? "Posted as you. Everyone who can read the issue can read it." : closed ? "" : "Closed as you, without a comment."}
              {open === "comment" && closed && " The issue is closed already."}</p>
            {open === "comment" && problem && <p role="status" className="mt-2 text-warning">{problem}</p>}
            {failure && <p role="alert" className="mt-2 leading-5 text-danger">{failure}</p>}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {again ? <Button variant="primary" onClick={() => void store.issueReplies.look(id)}>Read the issue again</Button>
                : open === "comment" ? (
                  <Button variant="primary" disabled={!!busy || !now || !!problem} onClick={() => void store.issueReplies.post(id)}>
                    {busy === "sending" ? "Posting…" : busy === "reading" ? "Reading the issue…" : "Post comment"}
                  </Button>
                ) : !closed && (
                  <Button variant="primary" disabled={!!busy || !now} onClick={() => void store.issueReplies.close(id, pullState)}>
                    {busy === "sending" ? "Closing…" : busy === "reading" ? "Reading the issue…" : "Close the issue"}
                  </Button>
                )}
              {!unsure && <Button disabled={busy === "sending"} onClick={() => store.issueReplies.cancel(id)}>{open === "close" && closed ? "Done" : "Cancel"}</Button>}
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
