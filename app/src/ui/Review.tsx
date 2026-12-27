import { Checkbox } from "@vixentio/ui/affect/checkbox-clean";
import { Button, OBJECT, PaneTabs, Select, StatusDot, type PaneTab } from "@vixentio/ui";
import { ChevronDown, CornerDownLeft, ExternalLink, GitBranch, GitPullRequest, ListChecks, Pencil, RefreshCw } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { keptReverts, pendingRevert } from "../checkpointStore.ts";
import { hostName, isHost } from "../model/codeHost.ts";
import { toCheck } from "../model/leftOut.ts";
import { followUpsHere, laneFeature, publishBaseHere, publishOnWindows } from "../model/engineFeatures.ts";
import { allPublished, changedOutcome, followUpDue, followUpReady, followUpWords, joinOpen, listedFiles, mergeOpen, replacesWords, takesFollowUp, updateHelps, writers, type Publication } from "../model/publication.ts";
import { baseLine, chosenBase, offersBaseChoice } from "../model/publishBase.ts";
import { moveOffer } from "../model/pullStack.ts";
import { mergePlace, pullName, pullTitle } from "../model/mergeRequest.ts";
import { delivered, pushOnlyHost, siteName, siteOf } from "../model/pushOnly.ts";
import { isScratch } from "../model/projectGroups.ts";
import { beingPlanned, needsYouItems, type Lane, type Request } from "../model/request.ts";
import { taskTitle } from "../model/requestTasks.ts";
import { openThreads, reviewSteer } from "../model/pullPage.ts";
import { laneNow, pullLane } from "../model/shipIt.ts";
import { PullOrder, startedFrom, StartNext } from "./PullOrder.tsx";
import { usePullPage, usePullStack } from "./usePullPage.ts";
import { Attribution } from "./Attribution.tsx";
import { AcrossStrip } from "./Across.tsx";
import { BaseSync } from "./BaseSync.tsx";
import { FolderTryRow } from "./FolderTry.tsx";
import { IssueReply } from "./IssueReply.tsx";
import { LaneConflictChoices, LaneJoins } from "./LaneConflicts.tsx";
import { DiffPanel } from "./DiffPanel.tsx";
import { ProofSection } from "./ProofSection.tsx";
import { PublishRecoveryCard } from "./HostRequestCard.tsx";
import { Markdown } from "./Markdown.tsx";
import { Split } from "./Split.tsx";
import { LocalReviewNote, useLocalReview } from "./LocalReview.tsx";
import { LocalTeamReview } from "./TeamReview.tsx";
import { Question } from "./Asks.tsx";
import { useStore } from "./useStore.ts";

type Props = { request: Request; publication: Publication };
/** The window's own controls at the ends of the top row: `leading` (the app menu while the sidebar is hidden) on the
 *  first strip, `actions` (Thread, the request's menu) on the last. Review's strips are the window's top row, so the
 *  window's terminals and browser tabs stand `beside` the first one's own. */
export type Frame = { leading?: ReactNode; actions?: ReactNode; beside?: { tabs: PaneTab<string>[]; choose: (value: string) => void } };

export function Review({ request, publication, leading, actions, beside }: Props & Frame) {
  return (
    <Split direction="horizontal" label="Resize pull request and changes">
      <PullRequest request={request} publication={publication} leading={leading} beside={beside} />
      <Changes key={request.followed} request={request} publication={publication} actions={actions} />
    </Split>
  );
}

/** Brings the newest base into the agents' copies, where what doesn't fit is marked for them. */
function UpdateTheBranch({ id }: { id: string }) {
  const [, store] = useStore(), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const update = async () => {
    setBusy(true); setProblem(null);
    try {
      if ((await store.updateBranch(id)).state !== "merged") setProblem("There is nothing newer to bring in.");
    } catch (error) { setProblem((error as { message?: string })?.message || "The branch couldn’t be updated. Try again."); }
    setBusy(false);
  };
  return <>
    <Button variant="primary" disabled={busy} onClick={() => void update()}>{busy ? "Updating the branch…" : "Update the branch"}</Button>
    {problem && <p role="alert" className="basis-full text-xs text-warning">{problem}</p>}
  </>;
}

function PullRequest({ request, publication, leading, beside }: Props & Frame) {
  const [state, store] = useStore();
  const reverted = writers(request).some(lane => pendingRevert(state.checkpoints[lane.threadId]));
  // An engine with `revertFileV1` publishes what is left after a revert; an older one waits for the agent's next turn.
  const waits = reverted && !laneFeature(state.engine, "revertFile");
  const kept = writers(request).flatMap(lane => keptReverts(state.checkpoints[lane.threadId]));
  const made = delivered(publication);
  const nothing = !made && !writers(request).length;
  const { id } = request;
  const { status, title, body, draft, preflight, pullRequest, pushed, conflicts, error, requiredChecks } = publication;
  const branch = made?.branch ?? publication.branch;
  const busy = status === "checking" || status === "recovering" || status === "publishing";
  const locked = status === "publishing" || !!made;
  const [editingBody, setEditingBody] = useState(false);
  const questions = needsYouItems(request).filter((item) => item.kind === "permission");
  const blocker = preflight?.blocker;
  // The engine withholds Publish here (Windows): the diff and the draft stay; Publish says why, calmly.
  const withheld = status === "unavailable";
  const wheel = writers(request).some((lane) => !!lane.thread?.task && !lane.thread.cloud);
  // A follow-up round on the published request (`publishFollowUpV1`): once it finishes, its own preflight lists what
  // changed since the pull request's last commit, and Add to pull request publishes that as one commit.
  const followUp = !!made && !!publication.followUp;
  const due = followUpDue(request);
  useEffect(() => {
    if (due) void store.checkPublish(id);
  }, [due, id, store]);
  // The newest base before Publish (`syncBaseV1`): not while the copies move to it, nor with a conflict marker left.
  // Nor while one agent's change isn't settled in another's copy (`laneConflictsV1`), published or not.
  const joins = joinOpen(publication.joins);
  const settling = store.laneConflicts.changing(id);
  const unsettled = settling || joins || (!made && (mergeOpen(publication) || store.bases.changing(id)));
  // Its own folder, when it can go on GitHub from here (never the scratch folder, which holds nothing of the person's).
  const project = state.projects.find((each) => each.id === request.projectId && !isScratch(each));
  const pairs = !!state.laneConflicts[id]?.found?.conflicts.length;
  const joinError = state.laneConflicts[id]?.error;
  const review = useLocalReview(request);
  // What comes of the person's newest message belongs to this work too.
  const planned = beingPlanned(request);
  const addable = !planned && (followUpReady(publication) && !settling && !questions.length && !reverted && !review.held);
  const words = followUpWords(publication);
  const replaced = replacesWords(publication);
  // Words that aren't rewritten when a file is left out: the title, and a description the person wrote.
  const hints = locked || nothing ? [] : toCheck(title, request.described?.body === undefined ? null : request.described.leftOut ?? [],
    changedOutcome(request, Object.fromEntries(request.lanes.map((lane) => [lane.threadId, state.checkpoints[lane.threadId]?.turns])), listedFiles(publication)));
  // Where the pull request goes (`publishBaseRefV1`): a request started from another branch or a pull request offers
  // the engine's branches, its own pick first. Said until it's published; chosen only from the list.
  const takesBase = publishBaseHere(state.engine);
  const into = made ? null : baseLine(publication.bases, publication.base, request.startPoint, takesBase);
  const choosing = !made && offersBaseChoice(publication.bases, takesBase);
  // Once published, GitHub says what it builds on and what builds on it.
  const { value: stack } = usePullStack(pullRequest?.url, startedFrom(request));
  const stackMove = stack && moveOffer(stack);
  // On GitLab it's a merge request, opened through glab (`gitlabPublishV1`).
  const gitlab = pullRequest ? !!mergePlace(pullRequest.url) : preflight?.codeHost === "gitlab";
  const noun = gitlab ? "merge request" : "pull request", Noun = gitlab ? "Merge request" : "Pull request";
  // On Bitbucket and Azure DevOps Publish pushes the branch, and the person opens the pull request (`pushOnlyPublishV1`).
  const pushOnly = pushOnlyHost(preflight?.codeHost);
  const site = pushed ? siteOf(pushed) : !made && pushOnly ? siteName(pushOnly) : null;
  const pane = site ? (pushed ? "Pushed branch" : "Publish") : Noun;
  // A company's own GitHub is named; github.com is what everyone expects.
  const host = preflight?.remoteHost && preflight.remoteHost !== "github.com" && isHost(preflight.remoteHost) ? preflight.remoteHost : null;
  return (
    <section aria-label={pane} className="flex h-full flex-col">
      {/* A pane's strip, as the changes beside it have: what this pane is (its number once published), its state at the
          right end. */}
      <PaneTabs label={pane} value="pr" onChange={(tab) => beside?.choose(tab)} drag leading={leading}
        tabs={[{ value: "pr", label: pullRequest ? pullTitle(pullRequest) : pane, icon: site ? <GitBranch size={14} aria-hidden /> : <GitPullRequest size={14} aria-hidden /> }, ...beside?.tabs ?? []]}
        trailing={<div className="px-1 text-xs" role="status">
          {nothing && <StatusDot tone="waiting" word="Nothing to publish" />}
          {status === "ready" && !nothing && !reverted && unsettled && (publication.merge?.conflicts.length || publication.joins?.some((join) => join.conflicts.length) ? <StatusDot tone="needs-you" word="Conflicts left" />
            : publication.merge?.unfinished || joins ? <StatusDot tone="needs-you" word="Needs you" /> : <StatusDot tone="running" word="Working…" />)}
          {status === "ready" && !nothing && !reverted && !unsettled && (!followUp || followUpReady(publication)) && (review.held && review.loaded
            ? <StatusDot tone="waiting" word="Waits for review" /> : <StatusDot tone="review" word="Ready to publish" />)}
          {status === "ready" && !reverted && followUp && !unsettled && !followUpReady(publication) && (publication.merge?.conflicts.length
            ? <StatusDot tone="needs-you" word="Conflicts left" /> : <StatusDot tone="done" word="Up to date" />)}
          {status === "published" && (followUp ? <StatusDot tone="running" word="Follow-up" /> : <StatusDot tone="done" word={pushed ? "Pushed" : "Published"} />)}
          {(status === "checking" || status === "recovering") && !nothing && <StatusDot tone="waiting" word="Checking…" />}
          {status === "publishing" && <StatusDot tone="running" word="Publishing…" />}
          {(status === "failed" || status === "blocked") && !nothing && <StatusDot tone="needs-you" word="Needs you" />}
        </div>} />
      <AcrossStrip request={request} review />
      <div className="flex min-h-0 flex-1 flex-col px-6">
      <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1 py-5 wrap-anywhere">
        {branch && (
          <div className="flex min-w-0 items-center gap-1.5 px-1 text-fg-tertiary">
            <GitBranch size={13} aria-hidden className="shrink-0" /><code className="selectable truncate font-mono text-[11px]" title={branch}>{branch}</code>
            {host && <span className="shrink-0 font-mono text-[11px]" title={site ? `Pushes to ${site}` : gitlab ? "Publishes to GitLab here" : "Publishes to this GitHub Enterprise host"}>{host}</span>}
          </div>
        )}

        {replaced && <p role="status" className="mt-2 px-1 text-xs leading-5 text-fg-secondary">{replaced}</p>}
        {into && (
          <div className="mt-2 px-1">
            {choosing && (
              <div className="flex min-w-0 items-center gap-2">
                <label htmlFor={`publish-base-${id}`} className="shrink-0 text-xs text-fg-tertiary">Into</label>
                <Select id={`publish-base-${id}`} label={`Branch the ${noun} goes into`} size="sm" mono width="min-w-44"
                  className="max-w-full" title={into.into} disabled={busy || locked}
                  value={chosenBase(publication.bases, publication.base)!}
                  options={publication.bases!.map((base) => ({ value: base, label: base }))}
                  onChange={(base) => store.choosePublishBase(id, base)} />
              </div>
            )}
            <p className={`${choosing ? "mt-1.5" : ""} min-w-0 text-xs text-fg-secondary`}>
              {site ? "For a pull request into " : `Opens a ${noun} into `}<code className="selectable font-mono">{into.into}</code>
              {into.stackedOn !== null && <> (stacked on #{into.stackedOn})</>}
            </p>
          </div>
        )}

        {pullRequest && stack && <div className="mt-2 px-1">
          <PullOrder stack={stack} />
          {stackMove && <p className="mt-1 text-xs leading-5 text-fg-secondary wrap-anywhere">Open the pull request to move it to {stackMove.to}.</p>}
          <StartNext stack={stack} request={request} />
        </div>}

        <BaseSync request={request} publication={publication} locked={busy || settling} />
        <FolderTryRow request={request} locked={busy || settling} />
        <LaneJoins request={request} publication={publication} locked={busy || store.bases.changing(id)} />
        {joinError && <p role="alert" className="selectable mt-2 px-1 text-xs text-warning">{joinError}{!!state.laneConflicts[id]?.files?.length && ` ${state.laneConflicts[id]!.files!.slice(0, 5).join(", ")}`}</p>}

        {/* The title and the description are one object, as the composer is: what GitHub will show. */}
        <div className={`${OBJECT} ${branch || into ? "mt-3" : ""} transition-colors duration-150 focus-within:border-control`}>
          {locked ? (
            <div className="px-4 pt-3.5 pb-4">
              <h2 className="selectable title-section">{title}</h2>
              <Markdown className="selectable mt-2" text={body} />
            </div>
          ) : (
            <>
              <label className="group flex items-center gap-2 border-b border-hairline px-4">
                <input aria-label={`${Noun} title`} value={title} maxLength={256} placeholder={`${Noun} title`} required
                  className="h-11 min-w-0 flex-1 bg-transparent title-section outline-none placeholder:text-fg-tertiary"
                  onChange={(event) => store.editPublication(id, { title: event.target.value })} />
                <Pencil aria-hidden className="shrink-0 text-fg-tertiary group-hover:text-fg" size={13} />
              </label>
              {/* Read as it will read on GitHub; the raw Markdown shows only while the person edits it. */}
              {body.trim() && !editingBody ? (
                <div className="px-4 pt-3 pb-2">
                  <Markdown className="selectable" text={body} />
                  <Button variant="plain" size="sm" className="-ml-2 mt-2" onClick={() => setEditingBody(true)}>
                    <Pencil size={12} />Edit description
                  </Button>
                </div>
              ) : (
                <div className="px-4 pt-3 pb-2">
                  <div className="grid leading-5">
                    {/* Size the field to the full description, including trailing blank lines, in the WebView too. */}
                    <div aria-hidden className="invisible col-start-1 row-start-1 whitespace-pre-wrap">{body + " "}</div>
                    <textarea aria-label={`${Noun} description`} value={body} placeholder="Describe the changes" rows={4}
                      autoFocus={editingBody}
                      maxLength={20_000} onChange={(event) => store.editPublication(id, { body: event.target.value })}
                      className="col-start-1 row-start-1 w-full resize-none bg-transparent outline-none placeholder:text-fg-tertiary" />
                  </div>
                  {editingBody && <Button variant="plain" size="sm" className="-ml-2 mt-2" onClick={() => setEditingBody(false)}>Done</Button>}
                </div>
              )}
            </>
          )}
        </div>
        {hints.map((hint) => <p key={hint} role="status" className="mt-2 px-1 text-xs leading-5 text-fg-secondary wrap-anywhere">{hint}</p>)}
        {site && <p className="mt-2 px-1 text-xs leading-5 text-fg-secondary">
          The title names the commit. Vix Code can’t send the description to {site}, so copy what you need into the pull request there.
        </p>}
        {!withheld && (
          <div className="mt-4 flex min-h-8 min-w-0 items-center gap-2 px-1 text-[13px]">
            <ListChecks size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
            <h2 className="shrink-0 text-fg">Checks</h2>
            <span className="min-w-0 truncate text-xs text-fg-secondary">
              {site ? `Shown on ${site}` : status === "checking" ? "Checking…" : requiredChecks?.length
                ? `Required on ${host ?? "GitHub"} · ` + requiredChecks.join(", ") : gitlab ? "Shown on the merge request" : "No checks reported"}
            </span>
          </div>
        )}
        <Attribution request={request} publication={publication} />
        <IssueReply request={request} className="mt-4 px-1" />
        {request.localTeam?.status === "shared" && <LocalTeamReview request={request} followed={review.covered} />}
      </div>

      {nothing && <p role="status" className="py-2 text-xs text-fg-secondary">There’s nothing left to publish. Every change in this request was taken back.</p>}
      {kept.length > 0 && <p role="status" className="py-2 text-xs text-fg-secondary wrap-anywhere">
        {/* Bounded: a long list says how many more. */}
        You reverted part of {kept.slice(0, 3).join(", ")}{kept.length > 3 && ` and ${kept.length - 3} more`} before this update, then the {kept.length === 1 ? "file" : "files"} changed again. Publish has the agent’s version. Ask the agent to update {kept.length === 1 ? "it" : "them"} if you want something else.
      </p>}
      {waits && <p role="status" className="py-2 text-xs text-warning">
        The agent’s copy has a revert. Publish still has the previous change. Ask the agent to update the affected files before publishing.
      </p>}
      {(blocker || (error && !withheld)) && !nothing && (
        // Set off from the scrolling draft above it by a hairline, so a cut line there reads as the scroll's edge.
        <div className="max-h-[50%] overflow-auto border-t border-hairline pt-2 pb-4 wrap-anywhere">
          {blocker && <PublishRecoveryCard quiet holdup={blocker} preflight={preflight} busy={busy}
            onCreate={project && store.newProject.available ? () => store.newProject.openForGitHub(project, id) : undefined}
            onRecover={(action) => void store.recoverPublish(id, action)} onCheck={() => void store.checkPublish(id)} />}
          {error && <p role="alert" className="selectable mt-5 text-warning">{error}</p>}
          {publication.reason === "integrationConflict" && pairs ? <LaneConflictChoices request={request} locked={busy || store.bases.changing(id)} /> : conflicts && <>
            <p className="mt-2 text-xs text-fg-secondary">{publication.reason === "conflictMarkers" || publication.reason === "newestBaseConflict" ? "Ask the agent to finish them, or edit the files in its copy."
              : "Open a copy to compare the changes."}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {writers(request).map(lane => <Button key={lane.threadId} size="sm" onClick={() => void store.openCopy(lane.threadId, "editor")}>
                <ExternalLink size={13} />Open {lane.name}’s copy
              </Button>)}
            </div>
          </>}
          {!!conflicts?.length && !(publication.reason === "integrationConflict" && pairs) && (
            <ul className="selectable mt-2 font-mono text-xs text-fg-secondary">
              {conflicts.map((path, index) => <li key={index}>{path}</li>)}
            </ul>
          )}
          {status === "failed" && !blocker && <div className="mt-3 flex flex-wrap gap-2">
            {updateHelps(publication) && <UpdateTheBranch id={id} />}
            <Button onClick={() => void store.checkPublish(id)}><RefreshCw size={13} />Check again</Button>
          </div>}
        </div>
      )}
      {questions.length > 0 && (
        <ul className="max-h-[45%] overflow-auto pb-4 wrap-anywhere">
          {questions.map((question, i) =>
            <li key={question.id} className={`${OBJECT} mt-3 p-3`} aria-label="Permission question"><Question question={question} name={question.laneName} cloudQuestion={null} shortcuts={i === 0} stopping={false} /></li>)}
        </ul>
      )}
      {status === "ready" && !nothing && !questions.length && !reverted && (!followUp || followUpReady(publication)) && <LocalReviewNote request={request} view={review} />}
      <footer className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-hairline py-5">
        {withheld && <p className={`mr-auto min-w-0 text-fg-secondary ${error ? "basis-full" : "flex-1"}`}>{error ?? publishOnWindows(wheel)}</p>}
        {withheld && error && <Button variant="plain" onClick={() => void store.checkPublish(id)}><RefreshCw size={13} />Check again</Button>}
        {!locked && !withheld && !site && (
          <Checkbox className="mr-auto text-fg-secondary hover:text-fg" checked={draft} onChange={(event) => store.editPublication(id, { draft: event.target.checked })} label="Create as draft" />
        )}
        {planned && <p role="status" className="mr-auto min-w-0 text-fg-secondary">Publish waits for the plan of your newest message.</p>}
        {pullRequest ? <>
          {words && <p role="status" className="min-w-0 basis-full text-fg-secondary">{words}</p>}
          {!!publication.merge?.conflicts.length && !conflicts && (
            <ul aria-label="Files with conflict markers" className="selectable min-w-0 basis-full font-mono text-xs text-fg-secondary">
              {publication.merge.conflicts.map((path) => <li key={path} className="truncate" title={path}>{path}</li>)}
            </ul>
          )}
          <Button variant="plain" title={pullRequest.url} onClick={() => void store.openPullRequest(id)}>
            <ExternalLink size={14} />On {hostName(pullRequest.url)}
          </Button>
          <Button variant={followUp ? "quiet" : "primary"} onClick={() => store.show({ kind: "pull", url: pullRequest.url, request: id })}>
            <GitPullRequest size={14} />Open {pullName(pullRequest)}
          </Button>
          {followUp && (
            <Button variant={addable ? "primary" : "quiet"} disabled={!addable} onClick={() => void store.publish(id)}>
              <GitPullRequest size={14} />Add to {noun}
            </Button>
          )}
        </> : pushed ? <>
          <p role="status" className="min-w-0 basis-full text-fg-secondary">{words && `${words} `}{followUp
            ? `Vix Code can’t see whether its pull request was merged on ${site}.`
            : <>The branch is on {site}. Open the pull request there{site === "Bitbucket" && <>, into <code className="selectable font-mono">{pushed.base}</code></>}. Vix Code can’t see it, so checks, comments, merging, stacking and Keep it moving aren’t available here.</>}</p>
          <Button variant={followUp ? "quiet" : "primary"} title={pushed.url} onClick={() => void store.openPullRequest(id)}>
            <ExternalLink size={14} />Open the pull request page on {site}
          </Button>
          {followUp && (
            <Button variant={addable ? "primary" : "quiet"} disabled={!addable} onClick={() => void store.publish(id)}>
              <GitBranch size={14} />Add to branch
            </Button>
          )}
        </> : (
          <Button variant={status === "ready" && !planned && !nothing && !questions.length && !unsettled && !review.held ? "primary" : "quiet"}
            disabled={planned || nothing || reverted || unsettled || review.held || status !== "ready" || !title.trim() || !!questions.length}
            onClick={() => void store.publish(id)}>
            {site ? <><GitBranch size={14} />Push the branch to {site}</> : <><GitPullRequest size={14} />Publish {noun}</>}
          </Button>
        )}
      </footer>
      </div>
    </section>
  );
}

function Changes({ request, publication, actions }: Props & { actions?: ReactNode }) {
  const [state, store] = useStore();
  const [whole, setWhole] = useState(false);
  // A lane whose every change was reverted stays while that can be undone.
  const wrote = writers(request);
  const lanes = request.lanes.filter((lane) => wrote.includes(lane) || (!lane.gone && !!state.checkpoints[lane.threadId]?.turns?.reverted?.length));
  const selected = lanes.find((lane) => lane.threadId === request.followed) ?? lanes[0];
  const { files, truncated } = publication;
  const combined = wrote.length > 1 && files !== undefined;
  const comparing = !whole && selected && state.checkpoints[selected.threadId]?.scope === "base";
  const scope = { whole, onWhole: setWhole, lane: selected?.thread && !selected.thread.cloud ? selected.threadId : null };
  const many = lanes.length > 4;
  // An agent on its own is named after its program, which says nothing in a list with others: what it was asked does.
  const called = (lane: Lane) => (/(?:^|-)main$/u.test(lane.id) ? taskTitle(request, lane) : lane.name);
  const choose = (threadId: string) => { setWhole(false); store.follow(request.id, threadId); };
  const pullUrl = publication.pullRequest?.url ?? null;
  const { page } = usePullPage(pullUrl);
  // On another base the same files read differently: proof and diff are read again.
  const read = `${selected?.threadId}:${state.bases[request.id]?.moved ?? 0}:${state.laneConflicts[request.id]?.moved ?? 0}`;
  return (
    <section className="flex h-full flex-col @container" aria-label="Changes by agent">
      {/* A pane's strip: one tab per agent that wrote (its mark and name), the request's file count at the right. In a
          narrow pane the agents' names keep the room: the count hides and Thread shows only its arrow. A conversation that
          went on has more agents than tabs with readable names fit: then it's one list. */}
      {selected && (
        <PaneTabs label="Changes by agent" value={selected.threadId} onChange={choose}
          leading={many && (
            <span className="flex min-w-0 items-center pl-2.5">
              <Select label="Whose changes" value={selected.threadId} onChange={choose} width="w-64"
                triggerClassName="flex h-7 min-w-0 items-center gap-1.5 rounded-control px-2 text-[13px] font-medium text-fg hover:bg-hover"
                trigger={<><span className="min-w-0 truncate">{called(selected)}</span><span className="shrink-0 font-normal text-fg-tertiary tabular-nums">{lanes.indexOf(selected) + 1} of {lanes.length}</span><ChevronDown size={12} aria-hidden className="shrink-0" /></>}
                options={lanes.map((lane) => ({ value: lane.threadId, label: called(lane) }))} />
            </span>
          )}
          tabs={many ? [] : lanes.map((lane) => ({
            value: lane.threadId,
            label: lane.name,
            title: lane.thread?.task ? `${lane.name} · ${lane.thread.task.files} ${lane.thread.task.files === 1 ? "file" : "files"}` : lane.name,
          }))}
          drag trailing={<>
            {!comparing && files && !truncated && wrote.length > 0 && <span className="px-1 text-xs whitespace-nowrap text-fg-secondary @max-[520px]:hidden">{files.length} {files.length === 1 ? "file" : "files"}</span>}
            {actions}
          </>} />
      )}
      {page && pullUrl && <ReviewCommentsBar request={request} url={pullUrl} />}
      {selected && <ProofSection key={`proof:${read}`} request={request} lane={selected} />}
      {/* Keep the same scope row mounted across the integration so arrow keys retain focus. */}
      {combined && whole ? (
        <DiffPanel key={read} requestId={request.id} integration={{ files, truncated: !!truncated }} whole={scope} review={page?.threads} />
      ) : selected?.thread && <DiffPanel key={read} thread={selected.thread} whole={combined ? scope : undefined} review={page?.threads} />}
    </section>
  );
}

/** Over a published change: how many of GitHub's review comments are open (drawn on their lines below), sent to the
 *  agent as one batch when it can take instructions. */
function ReviewCommentsBar({ request, url }: { request: Request; url: string }) {
  const [state, store] = useStore();
  const { page } = usePullPage(url);
  const [sent, setSent] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const open = page ? openThreads(page) : [];
  if (!page || !open.length) return null;
  const lane = pullLane(request, url);
  const agent = lane && laneNow(lane, takesFollowUp(request, lane, followUpsHere(state.engine)), allPublished(request)).canSteer ? lane : null;
  const message = reviewSteer(page, open, state.asks);
  async function send() {
    if (!agent || !message || sent === "sending") return;
    setSent("sending");
    setSent(await store.steer(agent.threadId, message, undefined, "app") ? "sent" : "failed");
  }
  return (
    <div className="flex min-h-9 shrink-0 items-center gap-2 border-b border-hairline px-3 text-xs text-fg-secondary">
      <span className="min-w-0 flex-1 truncate">{open.length === 1 ? "1 open review comment" : `${open.length} open review comments`} on {hostName(url)}, shown on their lines</span>
      {sent === "failed" && <span role="status" className="text-danger">Couldn’t send</span>}
      {sent === "sent" ? <span role="status">Sent to the agent</span> : agent && (
        <Button size="sm" variant="quiet" disabled={sent === "sending"} onClick={() => void send()}>
          <CornerDownLeft size={12} />{sent === "sending" ? "Sending…" : "Send to the agent"}
        </Button>
      )}
      <Button size="sm" variant="plain" onClick={() => store.show({ kind: "pull", url, request: request.id })}>Open</Button>
    </div>
  );
}
