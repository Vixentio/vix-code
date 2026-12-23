import { Button, OBJECT, PaneTabs, StatusDot, type Tone as StatusTone } from "@vixentio/ui";
import { Cloud, ExternalLink, Globe, GitPullRequest, RefreshCw, Square } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { CLOUD_CHANGE_WORDS, cloudReviewState, isPullRequestLink, type CloudChange, type CloudReviewState } from "../model/cloudReview.ts";
import { laneResult } from "../model/continueHere.ts";
import { REVIEW_ON_WEB } from "../model/cloudWords.ts";
import { cloudReviewLanes } from "../model/publication.ts";
import { laneAgent, type Lane, type Request } from "../model/request.ts";
import type { Thread } from "../model/thread.ts";
import { ProductMark } from "./AgentMarks.tsx";
import { CloudPreview } from "./CloudPreview.tsx";
import { ContinueHere } from "./ContinueHere.tsx";
import { DiffPanel } from "./DiffPanel.tsx";
import { requestTitle, stopControl } from "./selectors.ts";
import { Split } from "./Split.tsx";
import { WaitingForReview } from "./TeamReview.tsx";
import { useStore } from "./useStore.ts";

const STATUS: Record<CloudReviewState["kind"], { word: string; tone: StatusTone }> = {
  ready: { word: "Ready to publish", tone: "review" },
  teamReview: { word: "Waiting for the team’s review", tone: "waiting" },
  notYours: { word: "Waiting on the web", tone: "waiting" },
  publishing: { word: "Publishing…", tone: "running" },
  published: { word: "Published", tone: "done" },
  working: { word: "Working on it again", tone: "running" },
  ended: { word: "Ended", tone: "draft" },
};

/** Review for a request's cloud lanes: what the agent did, its change when the server lets this person read it, and Publish. */
/** `leading` and `actions`: the window's own controls at the ends of the top row, as Review takes them. */
export function CloudReview({ request, leading, actions }: { request: Request; leading?: ReactNode; actions?: ReactNode }) {
  const [state, store] = useStore();
  const lanes = cloudReviewLanes(request);
  const lane = lanes.find((candidate) => candidate.threadId === request.followed) ?? lanes[0];
  if (!lane?.thread?.cloud) return null;
  const saved = state.cloudChanges[lane.thread.id];
  const counts = changeCounts(saved?.run === lane.thread.cloud.run ? saved.change : undefined, lane.thread);
  return (
    <Split direction="horizontal" label="Resize result and changes">
      <Result key={lane.threadId} request={request} lane={lane} thread={lane.thread} leading={leading} />
      <section className="flex h-full flex-col" aria-label="Changes by agent">
        {/* As local Review draws it: a pane's strip with one tab per agent (its mark and name). */}
        <PaneTabs label="Changes by agent" value={lane.threadId} onChange={(threadId) => store.follow(request.id, threadId)}
          tabs={lanes.map((candidate) => ({ value: candidate.threadId, label: candidate.name, icon: <ProductMark kind={laneAgent(candidate)} size={14} /> }))}
          drag trailing={<>
            {counts && <span className="px-1 text-xs text-fg-secondary">{counts.files} {counts.files === 1 ? "file" : "files"}</span>}
            {actions}
          </>} />
        <Change key={lane.threadId} thread={lane.thread} />
      </section>
    </Split>
  );
}

function changeCounts(change: CloudChange | undefined, thread: Thread) {
  if (change?.kind === "shown") {
    return { files: change.files.length + change.hidden, added: change.files.reduce((sum, f) => sum + (f.added ?? 0), 0),
      removed: change.files.reduce((sum, f) => sum + (f.removed ?? 0), 0) };
  }
  if (change?.kind === "unavailable" && change.counts) return change.counts;
  return thread.task?.files ? { files: thread.task.files, added: null, removed: null } : null;
}

function Result({ request, lane, thread, leading }: { request: Request; lane: Lane; thread: Thread; leading?: ReactNode }) {
  const [state, store] = useStore();
  const [busy, setBusy] = useState(false);
  const cloud = thread.cloud!;
  const review = cloudReviewState(thread);
  const change = state.cloudChanges[thread.id]?.run === cloud.run ? state.cloudChanges[thread.id]!.change : undefined;
  const counts = changeCounts(change, thread);
  const summary = thread.items.findLast((item) => item.kind === "agent")?.text.trim();
  const delivery = state.cloudDeliveries[thread.id];
  const pullRequest = cloud.pullRequest;
  const stop = stopControl(thread);
  // Without a review Board the review is asked for on the web: that asks something of this person.
  // Published, but GitHub didn't open the pull request: that waits on this person (the web retries it).
  const status = review.kind === "teamReview" && review.board ? { word: "Review on the web", tone: "needs-you" as const }
    : review.kind === "published" && !pullRequest && delivery === "failed" ? { word: "Needs you", tone: "needs-you" as const }
    : STATUS[review.kind];
  const act = (action: () => Promise<unknown>) => { setBusy(true); void action().finally(() => setBusy(false)); };
  const onWeb = (primary: boolean) => (
    <Button variant={primary ? "primary" : "quiet"} onClick={() => void store.openOnWeb(cloud.work)}>
      <Globe size={14} />Open on the web
    </Button>
  );

  useEffect(() => {
    if (review.kind === "published" && !pullRequest) void store.followPullRequest(thread.id);
  }, [review.kind, pullRequest, store, thread.id]);

  return (
    <section aria-label="Result" className="flex h-full flex-col">
      {/* The same anatomy as a local request's Review: a pane's strip with its state, its facts, the change as an object. */}
      <PaneTabs label="Pull request" value="pr" onChange={() => {}} drag leading={leading}
        tabs={[{ value: "pr", label: "Pull request", icon: <GitPullRequest size={14} aria-hidden /> }]}
        trailing={<div className="px-1 text-xs" role="status"><StatusDot tone={status.tone} word={status.word} /></div>} />
      <div className="flex min-h-0 flex-1 flex-col px-6">
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-5 wrap-anywhere">
        <p className="flex min-w-0 flex-wrap items-center gap-x-1.5 px-1 text-xs text-fg-tertiary">
          <span>{lane.name}</span><span aria-hidden>·</span>
          <span className="inline-flex items-center gap-1"><Cloud size={12} aria-hidden />Cloud</span>
          {counts && <><span aria-hidden>·</span><span>{counts.files} {counts.files === 1 ? "file" : "files"}</span></>}
          {counts?.added != null && <><span aria-hidden>·</span><span className="font-mono text-[11px]"><span className="text-success">+{counts.added}</span> <span className="text-danger">−{counts.removed}</span></span></>}
        </p>
        <div className={`${OBJECT} mt-3 px-4 pt-3.5 pb-4`}>
          <h2 className="selectable title-section">{requestTitle(request)}</h2>
          {summary && <p className="selectable mt-2 whitespace-pre-wrap text-fg-secondary">{summary}</p>}
        </div>
        <CloudPreview key={cloud.run} cloud={cloud} className="mt-3 px-1" />
        {thread.cloudError && <p role="alert" className="mt-5 text-warning">{thread.cloudError}</p>}
      </div>
      {/* What Publish does, or why it waits, sits with the actions it explains, quietly, as the mockups treat a state. */}
      <div role="status" className="pb-4 text-xs leading-[18px] text-fg-secondary wrap-anywhere">
          {review.kind === "ready" && <p>{pullRequest
            ? `Publish adds this change to pull request #${pullRequest.number} as one more commit, never by force.`
            : "Publish pushes this change to a new branch and opens a pull request into the default branch."}</p>}
          {review.kind === "teamReview" && (review.board
            ? <><p className="text-fg">{REVIEW_ON_WEB.asked}.</p><p className="mt-1.5">{REVIEW_ON_WEB.detail}</p></>
            : <p>Your team reviews this change before it’s published. The review is decided on the web.</p>)}
          {review.kind === "teamReview" && review.requested && <p className="mt-1.5">You asked to publish it once the team approves.</p>}
          {review.kind === "notYours" && <p>The person who started this run publishes it.</p>}
          {review.kind === "publishing" && <p>The cloud host is pushing the branch. The run ends when it’s done.</p>}
          {review.kind === "published" && (pullRequest ? (
            isPullRequestLink(pullRequest.url) ? null
              : <p className="selectable">Pull request #{pullRequest.number}: <code className="font-mono">{pullRequest.url}</code></p>
          ) : delivery === "failed" ? <p>GitHub didn’t open the pull request. Open the request on the web to try again.</p>
            : delivery === "stack" ? <p>The agents’ changes were published as several pull requests, one on top of the other. Open the request on the web to see them.
              Keep it moving can’t add to them: they were reviewed together, and a new commit in one would leave the others behind.</p>
            : delivery === "checking" ? <p>Looking for the pull request…</p>
            : <p>The branch is pushed. The pull request isn’t open yet.</p>)}
          {review.kind === "working" && <p>The agent is working on this result again.</p>}
      </div>
      <ContinueHere className="pb-4" result={laneResult(request, thread, state.work.items)} />
      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-hairline py-5">
        {stop && review.kind !== "published" && (
          <Button variant="quiet" className="mr-auto" disabled={thread.stopping || busy} onClick={() => void store.stop(thread.id)}>
            <Square size={10} fill="currentColor" />{stop}
          </Button>
        )}
        {(review.kind === "teamReview" || review.kind === "publishing") && review.canWithdraw && (
          <Button variant="quiet" disabled={busy || thread.stopping} onClick={() => act(() => store.withdrawCloudPublish(thread.id))}>
            {review.kind === "publishing" ? "Cancel Publish" : "Don’t publish when approved"}
          </Button>
        )}
        {review.kind === "ready" && <>
          {onWeb(false)}
          <Button variant="primary" disabled={busy || thread.stopping} onClick={() => act(() => store.publishCloud(thread.id))}>
            <GitPullRequest size={14} />{busy ? "Publishing…" : pullRequest ? "Publish the commit" : "Publish pull request"}
          </Button>
        </>}
        {review.kind === "teamReview" && <WaitingForReview work={cloud.work} team={request.cloud?.teamTitle} />}
        {(review.kind === "teamReview" || review.kind === "notYours") && onWeb(true)}
        {review.kind === "publishing" && onWeb(false)}
        {review.kind === "published" && (pullRequest && isPullRequestLink(pullRequest.url) ? (
          <Button variant="primary" title={pullRequest.url} onClick={() => void store.openCloudPullRequest(thread.id)}>
            <ExternalLink size={14} />Open pull request #{pullRequest.number}
          </Button>
        ) : <>
          {!pullRequest && delivery !== "failed" && delivery !== "stack" && (
            <Button disabled={delivery === "checking"} onClick={() => void store.followPullRequest(thread.id, 1)}>
              <RefreshCw size={13} />Check again
            </Button>
          )}
          {onWeb(!pullRequest)}
        </>)}
      </footer>
      </div>
    </section>
  );
}

function Change({ thread }: { thread: Thread }) {
  const [state, store] = useStore();
  const cloud = thread.cloud!;
  const attention = thread.task?.attention ?? null;
  const saved = state.cloudChanges[thread.id];
  const change = saved?.run === cloud.run ? saved.change : undefined;
  const ready = cloudReviewState(thread).kind === "ready";

  // Read again when the run or its hold changes (a refinement makes a newer change).
  useEffect(() => {
    void store.loadCloudChange(thread.id);
  }, [store, thread.id, cloud.run, attention]);

  if (change?.kind === "shown") {
    if (!change.files.length) return <p className="px-5 py-3 text-xs text-fg-secondary">No files changed.</p>;
    return <DiffPanel key={cloud.run} cloud={change} commentTo={thread.id} />;
  }
  const line = !change || change.kind === "loading" ? "Reading the change…"
    : change.kind === "failed" ? CLOUD_CHANGE_WORDS.failed : CLOUD_CHANGE_WORDS[change.reason];
  return (
    <p role="status" className="px-5 py-3 text-xs text-fg-secondary">
      {line}{ready && change && change.kind !== "loading" ? " You can still publish it." : ""}
    </p>
  );
}
