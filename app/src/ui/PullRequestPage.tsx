import { Button, DIALOG, ICON_TRIGGER, Menu, MenuItem, OBJECT, SCRIM, Select, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE, StatusDot, type Tone } from "@vixentio/ui";
import { AppWindow, ArrowLeft, CornerDownLeft, Ellipsis, ExternalLink, GitMerge, GitPullRequestDraft, Link, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { github, publishing, type Failure } from "../ipc.ts";
import { hostName, otherHost } from "../model/codeHost.ts";
import {
  allowedMethods, autoMergeReadiness, baseName, branchAction, checkSteer, mergeReadiness, METHOD_WORDS, openThreads, preferredMethod,
  reviewSteer, type CheckLog, type MergeMethod, type PageCheck, type PullPage,
} from "../model/pullPage.ts";
import { headState, kindOf, peopleOf, talkCount, talkOf, type Person } from "../model/pullTalk.ts";
import { queueReadiness, queueWords } from "../model/mergeQueue.ts";
import { buildOn, carriedWords, landing, moveOffer, orderNote } from "../model/pullStack.ts";
import type { FollowUpOffer } from "../model/cloudRounds.ts";
import { CLOUD_ROUNDS_OFF, CLOUD_WATCH, cloudRoundsWords, laneNow, mostRounds, pullLane, ROUND_LIMIT, shipEnded, watchedOnly, type Ship, type ShipRound, type ShipSettings } from "../model/shipIt.ts";
import { followUpsHere, updatesBranchHere } from "../model/engineFeatures.ts";
import { allPublished, reviewable, takesFollowUp } from "../model/publication.ts";
import { laneResult } from "../model/continueHere.ts";
import { DEPLOYMENT_WORDS, opens, type Deployment } from "../model/deployments.ts";
import type { Request } from "../model/request.ts";
import { laneView } from "../terminal/laneView.ts";
import { ContinueHere } from "./ContinueHere.tsx";
import { useDialogFocus } from "./dialogFocus.ts";
import { ArchiveOffer } from "./GitPanel.tsx";
import { IssueReply } from "./IssueReply.tsx";
import { Markdown, useCopy } from "./Markdown.tsx";
import { PullLoading } from "./PageLoading.tsx";
import { PullOrder, startedFrom, StartNext } from "./PullOrder.tsx";
import { ByLine, ChecksRow, Description, Faces, Failed, Lines, PullFace, PullShell, SizeBar, StatusRow, useSend } from "./PullParts.tsx";
import { Conversation, PeopleSection, TalkBox } from "./PullTalk.tsx";
import { rightPanel } from "./rightPanel.ts";
import { Setting, SettingFold, SettingsGroup, SettingSwitch } from "./SettingsRows.tsx";
import { forgetPullPage, rememberLower, useDeployments, useFaces, useMergeQueue, usePullPage, usePullStack } from "./usePullPage.ts";
import { useStore } from "./useStore.ts";

// A published pull request inside Vix Code (gap matrix 6.5 to 6.9, 6.12): what it is and whether it can merge in the head,
// the description, what stops it, its size and Keep it moving at the left, its people and the conversation at the right.
// Everything GitHub says is content: drawn only through the safe Markdown components. Every action goes through Rust's
// fixed gh commands (pull_request.rs); merging is asked once, on a sheet that names the base branch, and Rust checks again
// before it runs.

const words = (failure: unknown) => (failure as Failure | null)?.message || "Something went wrong.";

const PHASE_WORDS: Record<Ship["phase"], string> = {
  paused: "Paused", publishing: "Publishing", watching: "Watching", working: "Working", waiting: "Waiting", ready: "Ready", merging: "Merging", merged: "Merged", stopped: "Stopped",
};
const code = (name: string) => <code className="font-mono wrap-anywhere">{name}</code>;
const live = (page: Pick<PullPage, "state">) => page.state === "open" || page.state === "draft";

export function PullRequestPage({ url, request }: { url: string; request: string | null }) {
  const [state, store] = useStore();
  const { page, error, loading, refresh: readPage } = usePullPage(url);
  const faces = useFaces(page);
  const owner = request ? state.requests[request] : undefined;
  const order = usePullStack(url, startedFrom(owner));
  const refresh = async () => { await Promise.all([readPage(), order.refresh()]); };
  const lane = owner ? pullLane(owner, url) : undefined;
  const followUp = !!lane && takesFollowUp(owner, lane, followUpsHere(state.engine));
  const now = laneNow(lane, followUp, allPublished(owner));
  useEffect(() => {
    if (page) store.ships.seen(page);
  }, [page, store]);
  // Archive after merge (Settings › Workspaces): the request this page came from, once it shows merged.
  const merged = page?.state === "merged";
  useEffect(() => { if (merged && owner) store.workspaces.merged(owner.id); }, [merged, owner?.id, store]);
  const after = async () => {
    forgetPullPage(url);
    await refresh();
  };
  const steer = (text: string) => (lane ? store.steer(lane.threadId, text, undefined, "app") : Promise.resolve(false));
  const agent = lane && now.canSteer ? lane.name : null;
  // Only a pull request this computer published: its lanes' copies are here, and its follow-ups are Vix Code's own.
  const mine = owner && !owner.cloud && owner.publication?.pullRequest?.url === url && updatesBranchHere(state.engine) ? owner : null;
  // One way to merge for the whole page: the button, auto-merge and Keep it moving, which keeps it while it's on.
  const ship = state.ships[url];
  const shipped = ship && !shipEnded(ship) ? ship : null;
  const [picked, setPicked] = useState<MergeMethod | null>(null);
  const method = page ? preferredMethod(page, shipped ? shipped.settings.method : picked) : null;
  const setMethod = (next: MergeMethod) => {
    setPicked(next);
    if (shipped) store.ships.settings(url, { ...shipped.settings, method: next });
  };
  const people = useMemo(() => (page ? peopleOf(page) : []), [page]);
  const items = useMemo(() => (page ? talkOf(page) : []), [page]);

  const link = owner ? store.links.to({ kind: "pull", url }) : null;
  const copied = useCopy(link ?? "");
  const signedOut = error?.reason === "ghSignedOut";
  const host = hostName(url);
  const tools = <>
    {owner && <Button variant="plain" onClick={() => store.show({ kind: "thread", id: owner.id })}><ArrowLeft size={14} aria-hidden />The request</Button>}
    <Button variant="plain" aria-label="Read the pull request again" title="Read the pull request again" disabled={loading} onClick={() => void refresh()}>
      <RefreshCw size={14} aria-hidden className={loading ? "animate-spin motion-reduce:animate-none" : ""} />
    </Button>
    {link && <Button variant="plain" title="Copy a link that opens this page in Vix Code" onClick={copied.copy}><Link size={14} aria-hidden />{copied.copied ? "Copied" : "Copy link"}</Button>}
    <Button variant="plain" title={url} onClick={() => void publishing.open(url).catch(() => undefined)}><ExternalLink size={14} aria-hidden />On {host}</Button>
  </>;
  const notice = error && (
    <p role={page ? "status" : "alert"} className="flex shrink-0 items-center gap-2 border-b border-hairline px-6 py-2 text-xs text-fg-secondary">
      {signedOut ? `Sign in to ${host} with gh to see this pull request.` : page ? "Couldn’t read the pull request again. This is what it said last." : `Couldn’t read this pull request from ${host}.`}
      <Button size="sm" variant="plain" onClick={() => void refresh()}>Try again</Button>
    </p>
  );
  if (!page) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <header className={`flex shrink-0 items-center gap-3 px-6 pt-3 pb-4 ${error ? "border-b border-hairline" : ""}`}>
          <h2 className="title-page min-w-0 flex-1">Pull request</h2><div className="-mr-2 flex shrink-0 items-center">{tools}</div>
        </header>
        {notice}
        {!error && <PullLoading label="Reading the pull request…" />}
      </div>
    );
  }
  const author = people.find((person) => person.author);
  const commits = page.commits ? `${page.commits.count === 1 ? "1 commit" : `${page.commits.count} commits`} ` : "";
  const by = page.state === "merged" && page.mergedBy
    ? <ByLine author={page.mergedBy} face={<PullFace name={page.mergedBy} {...kindOf(page, page.mergedBy)} />} verb={`merged ${commits || "this "}into`} base={page.base} head={page.head} />
    : <ByLine author={page.author} face={author && <PullFace {...author} />} verb={live(page) ? `wants to merge ${commits}into` : page.state === "merged" ? "got this merged into" : `wanted to merge ${commits}into`} base={page.base} head={page.head} />;
  const open = openThreads(page);
  const message = reviewSteer(page, open, state.asks);
  return (
    <Faces value={faces}>
      <PullShell state={headState(page)} mark={`#${page.number}${otherHost(url) ? ` · ${host}` : ""}`} title={page.title} at={page.mergedAt ?? page.closedAt ?? page.createdAt}
        by={by} tools={tools} notice={notice} count={talkCount(items)}
        action={<MergeAction page={page} method={method} setMethod={setMethod} after={after} />}
        talk={<>
          <PeopleSection people={people} ask={live(page) ? {
            label: "GitHub people or teams to ask for a review", place: "login, organization/team", send: (names) => github.requestReviewers(page.url, names), after,
          } : null} />
          <Conversation talk={{
            items, viewer: page.viewer ?? null, bots: page.bots ?? [],
            reply: live(page) ? { place: (to) => `${page.url} ${to}`, send: async (to, body) => { await github.reply(page.url, Number(to), body); await after(); } } : null,
          }} action={open.length > 0 && <>
            <span className="text-xs text-fg-tertiary tabular-nums">{open.length} open on the code</span>
            {agent && message && <SendButton label="Send to the agent" title="Send the open comments to the agent" send={() => steer(message)} />}
          </>}
            box={live(page) && <TalkBox place={page.url} label="Comment on the pull request" host={host} onSend={async (body) => { await github.comment(page.url, body); await after(); }} />} />
        </>}>
        {page.state === "merged" && owner && <MergedNote request={owner.id} number={page.number} />}
        <Description body={page.body} />
        <StatusSection page={page} people={people} mine={mine} agent={agent} steer={steer} method={method} after={after} />
        <ChangesSection page={page} owner={owner ?? null} />
        <DeploymentsSection page={page} thread={owner && lane && !lane.thread?.cloud ? lane.threadId : null} />
        <OrderSection page={page} order={order} request={owner ?? null} mine={mine} after={after} />
        {live(page) && (owner ? <KeepMoving page={page} owner={owner} agent={agent} why={now.why} followUp={followUp} mine={mine} method={method} />
          : <p className="mt-9 text-xs text-fg-tertiary">No request on this computer published this, so no agent can be sent its comments or failing checks.</p>)}
        {owner && <IssueSection request={owner} />}
      </PullShell>
    </Faces>
  );
}

/** The issue its request came from: a comment there, and closing it once this is merged. */
export function IssueSection({ request }: { request: Request }) {
  return request.issue ? <SettingsGroup title="Issue"><div className="px-4 py-3"><IssueReply request={request} /></div></SettingsGroup> : null;
}

function MergedNote({ request, number }: { request: string; number: number }) {
  return (
    <div className={`${OBJECT} mb-7 px-4 py-3`}>
      <p>The agents’ copies of the project on this computer aren’t needed any more.</p>
      <ArchiveOffer request={request} number={number} />
    </div>
  );
}

// MARK: Merge

/** The one thing to do next, always at the head's right: merging, or why it can't. */
function MergeAction({ page, method, setMethod, after }: { page: PullPage; method: MergeMethod | null; setMethod: (method: MergeMethod) => void; after: () => Promise<void> }) {
  const methods = allowedMethods(page);
  const [asking, setAsking] = useState(false);
  const edit = useSend();
  const leave = useSend();
  const queue = useMergeQueue(live(page) ? page.url : null);
  const line = queue.value?.on ? queue.value : null;
  if (!live(page)) return null;
  const readiness = line ? queueReadiness(page) : mergeReadiness(page);
  const busy = edit.status.state === "sending";
  const change = (action: "ready" | "draft") => void edit.run(async () => {
    await github.change(page.url, page.headSha, action);
    await after();
  });
  if (page.state === "draft") return <>
    <Button variant="primary" className="h-8!" disabled={busy} onClick={() => change("ready")}>Mark ready for review</Button>
    <Failed send={edit} />
  </>;
  const more = (
    <Menu label="Pull request actions" trigger={<Ellipsis size={16} aria-hidden />} triggerClassName={ICON_TRIGGER} place="below-right" width="w-48">
      <MenuItem disabled={busy} onClick={() => change("draft")}><GitPullRequestDraft size={14} aria-hidden className="text-fg-tertiary" />Convert to draft</MenuItem>
    </Menu>
  );
  return <>
    {line?.queued ? (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusDot tone={queueWords(line.queued).tone} word={queueWords(line.queued).word} />
        {line.queued.place !== null && <span className="text-xs text-fg-tertiary tabular-nums">Place {line.queued.place}</span>}
        <Button className="h-8!" disabled={leave.status.state === "sending"} onClick={() => void leave.run(async () => {
          await github.queueRemove(page.url);
          await Promise.all([queue.refresh(), after()]);
        })}>Take out of the queue</Button>
        {more}
      </div>
    ) : (
      <div className="flex flex-wrap items-center gap-2">
        {!line && methods.length > 0 && (
          <Select label="How to merge" size="md" width="min-w-44" value={method!} onChange={(next) => setMethod(next as MergeMethod)}
            options={methods.map((each) => ({ value: each, label: METHOD_WORDS[each].label }))} />
        )}
        <Button variant={landing(page) ? "quiet" : "primary"} className="h-8!" disabled={!readiness.ready || (!line && !method) || (!queue.value && !queue.error)} onClick={() => setAsking(true)}>
          <GitMerge size={14} aria-hidden />{line ? "Add to the merge queue" : "Merge"}
        </Button>
        {more}
      </div>
    )}
    {!line?.queued && readiness.reason && <p className="text-xs text-fg-secondary">{readiness.reason}</p>}
    <Failed send={leave} /><Failed send={edit} />
    {asking && (line || method) && <MergeSheet page={page} method={line ? null : method} onClose={() => setAsking(false)}
      after={async () => { await Promise.all([queue.refresh(), after()]); }} />}
  </>;
}

/** Asks once before merging, or before adding to the base's merge queue (`method` null: the queue has its own way). */
function MergeSheet({ page, method, onClose, after }: { page: PullPage; method: MergeMethod | null; onClose: () => void; after: () => Promise<void> }) {
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const merge = useSend();
  const base = baseName(page);
  const lands = landing(page);
  const busy = merge.status.state === "sending";
  const close = () => { if (!busy) onClose(); };
  const go = () => merge.run(async () => {
    if (method) await github.merge(page.url, method, page.headSha);
    else await github.queueAdd(page.url, page.headSha);
    await after();
    onClose();
  });
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="merge-title" aria-describedby="merge-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}
        className={`absolute top-[18vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <p className="truncate text-xs text-fg-tertiary">#{page.number} · {page.title}</p>
        <h2 id="merge-title" className={`mt-1 ${SHEET_TITLE}`}>{method ? "Merge into" : "Add to the merge queue for"} <code className="font-mono">{base}</code>?</h2>
        <div id="merge-body" className={`mt-3 space-y-2 ${SHEET_TEXT}`}>
          {lands && <p className="text-warning wrap-anywhere">{lands}</p>}
          {method ? <p>{METHOD_WORDS[method].label}: {METHOD_WORDS[method].title.toLowerCase()}.</p>
            : <p>GitHub merges it by itself when its turn comes and the checks pass. You can take it out until then.</p>}
          <p>GitHub checks the pull request again first. Vix Code never bypasses its rules, and the branch stays on GitHub.</p>
        </div>
        {merge.status.state === "failed" && <p role="alert" className="mt-4 text-danger">{merge.status.error}</p>}
        <div className={SHEET_ACTIONS}>
          <Button autoFocus disabled={busy} onClick={close}>Cancel</Button>
          <Button variant="primary" disabled={busy} onClick={() => void go()}><GitMerge size={14} />{method ? busy ? "Merging…" : `Merge into ${base}` : busy ? "Adding…" : "Add to the merge queue"}</Button>
        </div>
      </div>
    </div>
  );
}

// MARK: What stops it

/** Everything that decides whether it can merge, a row each: the checks, the review, the branch, and merging by itself. */
function StatusSection({ page, people, mine, agent, steer, method, after }: {
  page: PullPage; people: readonly Person[]; mine: Request | null; agent: string | null; steer: (text: string) => Promise<boolean>; method: MergeMethod | null; after: () => Promise<void>;
}) {
  const [state] = useStore();
  const ship = state.ships[page.url];
  const moving = !!ship && !shipEnded(ship) && ship.phase !== "paused";
  const lands = landing(page);
  return (
    <SettingsGroup title={live(page) ? "Before it merges" : "Checks and review"}>
      {live(page) && lands && <StatusRow sign="warn" title="Goes into another branch" detail={<span className="text-warning">{lands}</span>} />}
      <ChecksRow checks={page.checks} empty={page.checksUnknown ? "Couldn’t read the checks." : "No checks ran on this pull request."}
        detail={page.checksUnknown ? "Some checks couldn’t be read." : undefined}
        row={(check) => ({ action: check.result === "failing" && <FailingCheck page={page} check={check} agent={agent} steer={steer} /> })} />
      <ReviewRow page={page} people={people} />
      {live(page) && <BranchRow page={page} mine={mine} moving={moving} after={after} />}
      {live(page) && <AutoMergeRow page={page} method={method} after={after} />}
    </SettingsGroup>
  );
}

const listed = (names: readonly string[]) => (names.length > 3 ? `${names.slice(0, 2).join(", ")} and ${names.length - 2} more` : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0] ?? "");

function ReviewRow({ page, people }: { page: PullPage; people: readonly Person[] }) {
  const by = (decision: Person["decision"]) => people.filter((person) => person.decision === decision);
  const [approved, against, waiting] = [by("approved"), by("changes"), by("waiting")];
  const open = openThreads(page).length;
  const faces = (list: readonly Person[]) => list.length > 0 && <span className="flex gap-2.5 pr-1">{list.slice(0, 5).map((person) => <PullFace key={person.name} {...person} />)}</span>;
  const more = [waiting.length > 0 && against.length + approved.length > 0 && `Waiting for ${listed(waiting.map((person) => person.name))}`, open > 0 && `${open} open ${open === 1 ? "comment" : "comments"} on the code`]
    .filter(Boolean).join(" · ") || null;
  if (page.review === "changesRequested" || against.length) {
    const names = against.map((person) => person.name);
    return <StatusRow sign="bad" title={names.length ? `${listed(names)} ${names.length === 1 ? "wants" : "want"} changes` : "Changes were requested"} detail={more} action={faces([...against, ...approved])} />;
  }
  if (page.review === "required") return <StatusRow sign="wait" title="Needs an approving review" detail={waiting.length ? `Waiting for ${listed(waiting.map((person) => person.name))}` : more} action={faces([...approved, ...waiting])} />;
  if (page.review === "approved" || approved.length) return <StatusRow sign="good" title={approved.length ? `Approved by ${listed(approved.map((person) => person.name))}` : "Approved"} detail={more} action={faces(approved)} />;
  if (waiting.length) return <StatusRow sign="wait" title={`Waiting for ${listed(waiting.map((person) => person.name))}`} detail={more} action={faces(waiting)} />;
  return <StatusRow sign="quiet" title="No review yet" detail={more} />;
}

/** The branch against its base: in step, behind, or in conflict, and what brings them together. */
function BranchRow({ page, mine, moving, after }: { page: PullPage; mine: Request | null; moving: boolean; after: () => Promise<void> }) {
  const [, store] = useStore();
  const edit = useSend();
  const visit = useSend();
  const [updated, setUpdated] = useState<string>();
  const base = baseName(page);
  const needs = branchAction(page);
  if (needs === "update") {
    if (mine) return <BringBaseIn sign="warn" title={`Behind ${base}`} page={page} request={mine} label="Update branch" moving={moving} after={after}
      detail={<>Merges the newest {code(base)} into this branch and pushes it as one commit.</>} />;
    const accepted = updated === page.headSha;
    return (
      <StatusRow sign="warn" title={`Behind ${base}`}
        detail={<span role="status">{accepted ? "GitHub accepted the update. Waiting for the new commit." : <>Update branch merges {code(base)} into this branch on GitHub.</>}</span>}
        action={<Button disabled={edit.status.state === "sending" || accepted} onClick={() => void edit.run(async () => {
          await github.change(page.url, page.headSha, "update");
          setUpdated(page.headSha);
          await after();
        })}>Update branch</Button>}>
        <Failed send={edit} className="px-4 pb-3 pl-[52px]" />
      </StatusRow>
    );
  }
  if (needs !== "conflict") {
    return page.mergeable === "mergeable" ? <StatusRow sign="good" title={`No conflicts with ${base}`} /> : <StatusRow sign="quiet" title={`GitHub is still comparing it with ${base}`} />;
  }
  const merge = mine?.publication?.merge;
  // Laid out in the lane's copy: the files with markers are Vix Code's own reading, not GitHub's guess.
  const files = merge?.conflicts.length ? merge.conflicts : merge ? null : page.conflictFiles;
  const list = files && files.length > 0 && (
    <div className="px-4 pb-3 pl-[52px]">
      <p className="text-xs text-fg-tertiary">{merge ? "Conflict markers left" : "Changed on both sides since the branch started"}</p>
      <ul className="mt-1 space-y-0.5">
        {files.map((file) => <li key={file} className="truncate font-mono text-xs text-fg-secondary" title={file}>{file}</li>)}
      </ul>
    </div>
  );
  if (mine && merge && !merge.conflicts.length) {
    return <StatusRow sign="good" title="Conflicts resolved" detail={<>The newest {code(base)} is merged into the agent’s copy, and no conflict marker is left.</>}
      action={<Button onClick={() => void store.review(mine.id)}>Open Review to publish it</Button>} />;
  }
  if (mine) {
    return <BringBaseIn sign="bad" title={`Conflicts with ${base}`} page={page} request={mine} label="Resolve with the agent" moving={moving} after={after}
      detail={merge ? <>The newest {code(base)} is merged into the agent’s copy. These files still have conflict markers.</>
        : <>Merges the newest {code(base)} into the agent’s copy, and the agent edits these files. Nothing is pushed until you publish.</>}>{list}</BringBaseIn>;
  }
  return (
    <StatusRow sign="bad" title={`Conflicts with ${base}`} detail="Vix Code can’t resolve this one by itself."
      action={<Button onClick={() => void visit.run(() => publishing.open(page.url))}><ExternalLink size={13} aria-hidden />Open on {hostName(page.url)}</Button>}>
      <Failed send={visit} className="px-4 pb-3 pl-[52px]" />{list}
    </StatusRow>
  );
}

/** One press of "Resolve with the agent" or "Update branch" (`ships.bringBaseIn`), and what came of it. */
function BringBaseIn({ sign, title, detail, page, request, label, moving, after, children }: {
  sign: "warn" | "bad" | "edit"; title: string; detail: ReactNode; page: PullPage; request: Request; label: string; moving: boolean; after: () => Promise<void>; children?: ReactNode;
}) {
  const [, store] = useStore();
  const bring = useSend();
  const [told, setTold] = useState<{ words: string; review: boolean; head: string } | null>(null);
  const busy = bring.status.state === "sending";
  // Words about the last commit say nothing about the next one.
  const said = told && (told.head === page.headSha || !busy) ? told : null;
  const blocked = moving ? "Keep it moving does this by itself." : !busy && !reviewable(request) ? "Wait for the agents to finish first." : null;
  return (
    <StatusRow sign={sign} title={title} detail={detail} action={<>
      {said?.review && <Button variant="plain" onClick={() => void store.review(request.id)}>Open Review</Button>}
      <Button disabled={busy || !!blocked} onClick={() => void bring.run(async () => {
        setTold(null);
        setTold({ ...await store.ships.bringBaseIn(page, request.id), head: page.headSha });
        await after();
      })}>{busy ? `Merging ${baseName(page)}…` : label}</Button>
    </>}>
      {((blocked && !said) || said || bring.status.state === "failed") && <div className="px-4 pb-3 pl-[52px] text-xs leading-5">
        {blocked && !said && <p className="text-fg-tertiary">{blocked}</p>}
        {said && <p role="status" className="text-fg-secondary">{said.words}</p>}
        <Failed send={bring} />
      </div>}
      {children}
    </StatusRow>
  );
}

function AutoMergeRow({ page, method, after }: { page: PullPage; method: MergeMethod | null; after: () => Promise<void> }) {
  const auto = useSend();
  const queue = useMergeQueue(page.url);
  const line = queue.value?.on ? queue.value : null;
  const ready = autoMergeReadiness(page);
  if (line?.queued && !page.autoMerge) return null;
  const toggle = () => void auto.run(async () => {
    if (page.autoMerge) await github.disableAutoMerge(page.url);
    else if (method) await github.merge(page.url, method, page.headSha, true);
    await after();
  });
  const base = baseName(page);
  const how = page.autoMerge?.method ?? method;
  return <>
    <Setting label="Auto-merge"
      detail={page.autoMerge || ready.ready ? `GitHub ${line ? `adds it to ${base}’s merge queue` : `merges it into ${base}`} once its checks and rules pass${how && !line ? `: ${METHOD_WORDS[how].label.toLowerCase()}` : ""}.` : ready.reason}>
      <SettingSwitch label="Auto-merge" on={!!page.autoMerge} disabled={auto.status.state === "sending" || (!page.autoMerge && (!ready.ready || !method))} onChange={toggle} />
    </Setting>
    {auto.status.state === "failed" && <Failed send={auto} className="border-t-0! px-4 pb-3" />}
  </>;
}

/** What can be done about a failing check: read its log here, and send it to the agent. */
function FailingCheck({ page, check, agent, steer }: { page: PullPage; check: PageCheck; agent: string | null; steer: (text: string) => Promise<boolean> }) {
  const [{ asks }] = useStore();
  const [log, setLog] = useState<CheckLog | null>(null);
  const [open, setOpen] = useState(false);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  async function showLog() {
    if (open) return setOpen(false);
    setOpen(true);
    if (log || check.job === null) return;
    setReading(true);
    setProblem(null);
    try {
      setLog(await github.checkLog(page.url, check.job));
    } catch (error) {
      setProblem(words(error));
    } finally {
      setReading(false);
    }
  }
  const fence = "`".repeat(Math.max(3, 1 + Math.max(0, ...[...(log?.text ?? "").matchAll(/`{3,}/g)].map((m) => m[0].length))));
  return <>
    {check.job !== null && <Button size="sm" variant="plain" aria-expanded={open} onClick={() => void showLog()}>{open ? "Hide log" : "Show log"}</Button>}
    {agent && <SendButton label="Send to the agent" title={`Send “${check.name}” to the agent`} send={() => steer(checkSteer(page, check, log, asks))} />}
    {open && (
      <div className="w-full pb-2">
        {reading && <p role="status" className="text-xs text-fg-tertiary">Reading the log…</p>}
        {problem && <p role="alert" className="text-xs text-danger">{problem}</p>}
        {log && <>
          <p className="mb-1 text-xs text-fg-tertiary">{log.truncated ? "The end of the failed steps’ log" : "The failed steps’ log"}, with anything that looks like a secret hidden.</p>
          <div className="max-h-80 overflow-auto"><Markdown text={`${fence}\n${log.text || "(empty)"}\n${fence}`} /></div>
        </>}
      </div>
    )}
  </>;
}

function SendButton({ label, title, send }: { label: string; title?: string; send: () => Promise<boolean> }) {
  const sender = useSend();
  if (sender.status.state === "sent") return <span role="status" className="text-xs text-fg-secondary">Sent to the agent</span>;
  return <>
    {sender.status.state === "failed" && <span role="status" className="text-xs text-danger">{sender.status.error}</span>}
    <Button size="sm" title={title} disabled={sender.status.state === "sending"}
      onClick={() => void sender.run(send, "Couldn’t send it to the agent.")}>
      <CornerDownLeft size={12} />{sender.status.state === "sending" ? "Sending…" : label}
    </Button>
  </>;
}

// MARK: Changes

const FILES_SHOWN = 5;

/** How big it is and where: the largest files, each beside the others. */
function ChangesSection({ page, owner }: { page: PullPage; owner: Request | null }) {
  const [, store] = useStore();
  const { changes } = page;
  if (!changes?.count) return null;
  const files = changes.files.slice(0, FILES_SHOWN);
  const most = Math.max(...files.map((file) => file.added + file.removed), 1);
  const rest = changes.count - files.length;
  return (
    <SettingsGroup title="Changes" note={changes.count === 1 ? "1 file" : `${changes.count} files`}
      action={owner && <Button size="sm" onClick={() => void store.review(owner.id)}>Show changes</Button>}>
      <div className="px-4 py-3.5">
        <div className="flex items-center gap-3"><SizeBar added={changes.added} removed={changes.removed} className="min-w-0 flex-1" /><Lines added={changes.added} removed={changes.removed} /></div>
        <ul aria-label="The largest files" className="mt-3 space-y-1">
          {files.map((file) => {
            const cut = file.path.lastIndexOf("/") + 1;
            return (
              <li key={file.path} className="flex min-h-6 items-center gap-3">
                <span className="flex min-w-0 flex-1 font-mono text-xs" title={file.path}>
                  <span className="min-w-0 shrink truncate text-fg-tertiary">{file.path.slice(0, cut)}</span><span className={`max-w-full shrink-0 truncate ${file.change === "removed" ? "text-fg-secondary line-through" : "text-fg"}`}>{file.path.slice(cut)}</span>
                </span>
                <SizeBar added={file.added} removed={file.removed} most={most} className="w-20 shrink-0 @max-[640px]:hidden" />
                <span className="w-24 shrink-0 text-right"><Lines added={file.added} removed={file.removed} /></span>
              </li>
            );
          })}
        </ul>
        {rest > 0 && <p className="mt-1.5 text-xs text-fg-tertiary">and {rest} more</p>}
      </div>
    </SettingsGroup>
  );
}

// MARK: Order

/** What it builds on and what builds on it, and the move once the lower one ended: one press, naming both branches. */
function OrderSection({ page, order, request, mine, after }: {
  page: PullPage; order: ReturnType<typeof usePullStack>; request: Request | null; mine: Request | null; after: () => Promise<void>;
}) {
  const [state] = useStore();
  const move = useSend();
  const { value: stack, refresh } = order;
  // The page is read more often: when it moved on, the order is read again.
  const behind = !!stack && (stack.state !== page.state || stack.base !== page.base || stack.headSha !== page.headSha);
  useEffect(() => { if (behind) void refresh(); }, [behind, page.state, page.base, page.headSha, refresh]);
  if (!stack) {
    return order.error && !order.loading ? <p role="status" className="mt-9 text-xs text-fg-tertiary">Couldn’t read what this builds on.</p> : null;
  }
  const offer = moveOffer(stack);
  const carried = carriedWords(stack);
  const next = request && <StartNext stack={stack} request={request} />;
  // Alone, there is no order to show: only the way on.
  if (!stack.below && !stack.above.length && !orderNote(stack) && !carried) return request && buildOn(stack) ? <div className="mt-7">{next}</div> : null;
  const busy = move.status.state === "sending";
  const ship = state.ships[page.url];
  return (
    <SettingsGroup title="Order">
      <div className="px-4 py-3">
        <PullOrder stack={stack} />
        {offer && (
          <Button variant="primary" className="mt-2 max-w-full" disabled={busy} title={`Move this pull request from ${offer.from} to ${offer.to}`}
            onClick={() => void move.run(async () => {
              await github.retarget(page.url, stack.headSha!, offer.from, offer.to);
              rememberLower(page.url, offer.lower);
              await after();
            })}>
            {busy ? "Moving…" : <span className="min-w-0 truncate">Move from <code className="font-mono">{offer.from}</code> to <code className="font-mono">{offer.to}</code></span>}
          </Button>
        )}
        <Failed send={move} className="mt-1" />
        {next}
      </div>
      {carried && (mine && !branchAction(page) ? (
        <BringBaseIn sign="edit" title={`Still lists the changes of #${stack.started?.number}`} detail={carried} page={page} request={mine} label={`Merge the newest ${baseName(page)} in`}
          moving={!!ship && !shipEnded(ship) && ship.phase !== "paused"} after={after} />
      ) : <StatusRow sign="edit" title={`Still lists the changes of #${stack.started?.number}`} detail={carried} />)}
    </SettingsGroup>
  );
}

// MARK: Deployments

/** What GitHub reports deployed from the newest commit, by whatever deployed it. Nothing deployed: nothing said. */
function DeploymentsSection({ page, thread }: { page: PullPage; thread: string | null }) {
  const { value, error, loading, refresh } = useDeployments(page.url);
  // The page is read apart from this: a newer commit's deployments are read as soon as the page shows it.
  const behind = !!value && value.sha !== page.headSha;
  useEffect(() => { if (behind) void refresh(); }, [behind, page.headSha, refresh]);
  if (error && !value) {
    return <p role="status" className="mt-9 flex items-center gap-2 text-xs text-fg-tertiary">Couldn’t read the deployments.
      <Button size="sm" variant="plain" disabled={loading} onClick={() => void refresh()}>Try again</Button></p>;
  }
  if (!value?.list.length || behind) return null;
  return (
    <SettingsGroup title="Deployments" note={<span className="font-mono" title="The newest commit">{value.sha.slice(0, 7)}</span>}>
      {value.list.map((deployment) => <DeploymentRow key={deployment.id} url={page.url} deployment={deployment} thread={thread} />)}
    </SettingsGroup>
  );
}

function DeploymentRow({ url, deployment, thread }: { url: string; deployment: Deployment; thread: string | null }) {
  const open = useSend();
  const word = DEPLOYMENT_WORDS[deployment.state];
  return (
    <StatusRow sign={<StatusDot tone={word.tone} word={word.word} wordClassName="sr-only" />} title={deployment.environment}
      // The whole host, wrapped: a cut one could hide whose it is.
      detail={<>{word.word}{deployment.host && <> · <span className="font-mono">{deployment.host}</span></>}</>}
      action={opens(deployment) && (
        <Button disabled={open.status.state === "sending"} title={`Open ${deployment.host} in the browser window`}
          onClick={() => void open.run(() => github.openDeployment(url, deployment.id, thread))}><AppWindow size={13} aria-hidden />Open</Button>
      )}>
      <Failed send={open} className="px-4 pb-3 pl-[52px]" />
    </StatusRow>
  );
}

// MARK: Keep it moving

function KeepMoving({ page, owner, agent, why, followUp, mine, method }: {
  page: PullPage; owner: Request; agent: string | null; why: string | null; followUp: boolean; mine: Request | null; method: MergeMethod | null;
}) {
  const [state, store] = useStore();
  const request = owner.id;
  const ship = state.ships[page.url];
  const paused = ship?.phase === "paused";
  const running = !!ship && !shipEnded(ship);
  const on = running && !paused;
  const [local, setLocal] = useState<ShipSettings>({ mergeWhenReady: false, method, publishRounds: followUp });
  const settings = running ? ship.settings : { ...local, method };
  const pushes = !!settings.publishRounds;
  const change = (next: ShipSettings) => {
    setLocal({ ...next, mergeWhenReady: running ? false : next.mergeWhenReady });
    if (running) store.ships.settings(page.url, next);
  };
  const stop = () => {
    store.ships.stop(page.url);
    setLocal({ ...settings, mergeWhenReady: false });
  };
  const toggle = () => {
    if (on) stop();
    else {
      store.ships.start(page.url, request, settings, page.headSha);
      setLocal({ ...settings, mergeWhenReady: false });
    }
  };
  const fromCloud = watchedOnly(owner, page.url);
  const cloudRounds = fromCloud && !!settings.cloudRounds;
  const watched = fromCloud && !cloudRounds;
  // Asked once a page: whether the server lets a cloud run add to this pull request.
  const [offer, setOffer] = useState<FollowUpOffer | null>(null);
  useEffect(() => {
    if (!fromCloud) return;
    let gone = false;
    void store.ships.cloudOffer(page.url, request).then((answer) => { if (!gone) setOffer(answer); });
    return () => { gone = true; };
  }, [fromCloud, request, page.url, store]);
  const cloud = fromCloud ? pullLane(owner, page.url)?.thread : undefined;
  const tone: Tone = !ship ? "waiting" : ship.phase === "stopped" || paused ? "needs-you" : ship.phase === "ready" || ship.phase === "merged" ? "done"
    : ["working", "publishing", "merging"].includes(ship.phase) ? "running" : "waiting";
  const label = watched ? "Watch it until it can merge" : cloudRounds ? "Fix what’s open with cloud runs" : pushes ? "Fix what’s open and push it" : "Fix what’s open, then wait for me in Review";
  const who = agent ?? "The agent";
  const rounds = mostRounds(settings);
  return (
    <SettingsGroup title="Keep it moving">
      <Setting label={label}
        detail={watched ? "Says what’s still open, or that it’s ready to merge. It costs no Vix."
          : cloudRounds ? cloudRoundsWords(settings)
          : pushes ? <>{who} fixes it, and Vix Code pushes the commit to {code(page.head ?? "this branch")}. Never by force, and never to another branch.</> : `${who} fixes it, and you publish the fix.`}
        more={watched ? (offer && !offer.why ? CLOUD_ROUNDS_OFF : CLOUD_WATCH) : cloudRounds ? undefined
          : `It starts when a check fails${mine ? `, someone who can push here comments on a line, or ${baseName(page)} moves on` : " or someone who can push here comments on a line"}. Quitting pauses it.`}>
        {paused ? <span className="flex items-center gap-2">
          <Button onClick={() => store.ships.resume(page.url)}>Continue</Button>
          <Button variant="plain" onClick={stop}>Turn off</Button>
        </span> : <SettingSwitch label={label} on={on} onChange={toggle} />}
      </Setting>
      {!agent && !ship && !watched && why && <p className="px-4 py-3 text-xs leading-5 text-warning">{why}</p>}
      {ship && (
        <div className="flex min-h-11 items-center gap-3 px-4 py-2" role="status">
          <span className="flex size-6 shrink-0 items-center justify-center"><StatusDot tone={tone} word={PHASE_WORDS[ship.phase]} wordClassName="sr-only" /></span>
          <span className="min-w-0 flex-1 wrap-anywhere">{ship.words}</span>
          {ship.phase === "stopped" && <Button size="sm" variant="plain" onClick={stop}>Dismiss</Button>}
        </div>
      )}
      {fromCloud && ((offer && !offer.why) || cloudRounds) && (
        <Setting label="Let cloud runs fix what’s open" detail="Your team pays Vix for each one.">
          <SettingSwitch label="Let cloud runs fix what’s open" on={cloudRounds} onChange={(next) => change({ ...settings, cloudRounds: next })} />
        </Setting>
      )}
      {watched && offer?.why && <p className="px-4 py-3 text-xs leading-5 text-fg-tertiary">Cloud runs can’t fix this one. {offer.why}</p>}
      <SettingFold label="Options" value={<span className="text-xs text-fg-tertiary">{[!watched && (rounds === 1 ? "1 round" : `${rounds} rounds`), settings.mergeWhenReady && "merges when ready"].filter(Boolean).join(" · ")}</span>}>
        <div className="divide-y divide-hairline border-t border-hairline">
          {!watched && <Setting label="Stop after">
            <Select label="Rounds before it stops" size="md" width="min-w-28" value={String(rounds)}
              options={Array.from({ length: ROUND_LIMIT }, (_, index) => ({ value: String(index + 1), label: index ? `${index + 1} rounds` : "1 round" }))}
              onChange={(next) => change({ ...settings, rounds: Number(next) })} />
          </Setting>}
          {(followUp || pushes || cloudRounds) && !watched && (
            <Setting label="Wait for me in Review before each push">
              <SettingSwitch label="Wait for me in Review before each push" on={!pushes} onChange={(next) => change({ ...settings, publishRounds: !next })} />
            </Setting>
          )}
          <Setting label="Merge when ready" detail={<>Vix Code merges it into {code(baseName(page))} when nothing is open any more.</>}>
            <SettingSwitch label="Merge when ready" on={settings.mergeWhenReady} disabled={!allowedMethods(page).length} onChange={(next) => change({ ...settings, mergeWhenReady: next })} />
          </Setting>
        </div>
      </SettingFold>
      {cloud && <ContinueHere className="px-4 py-3" result={laneResult(owner, cloud, state.work.items)} />}
      {!!ship?.history.length && (
        <SettingFold label="Rounds" value={<span className="text-xs text-fg-tertiary tabular-nums">{ship.history.length}</span>}>
          <ol aria-label="Rounds" className="divide-y divide-hairline border-t border-hairline px-4">
            {ship.history.map((round, index) => <RoundRow key={index} number={index + 1} round={round} request={ship.request} />)}
          </ol>
        </SettingFold>
      )}
    </SettingsGroup>
  );
}

const ROUND_FILES = 4;

/** One round: why it ran, what came of it, and its files, with the turn's diff one press away. */
function RoundRow({ number, round, request }: { number: number; round: ShipRound; request: string }) {
  const [, store] = useStore();
  const { files = [], turn } = round;
  return (
    <li className="py-2 text-xs leading-5 text-fg-secondary">
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 wrap-anywhere"><span className="text-fg">Round {number}</span> · {round.reason}</p>
        {turn && <Button size="sm" variant="plain" className="-my-0.5 shrink-0" onClick={() => {
          store.checkpoints.setScope(turn.thread, "turn", turn.number);
          laneView.setTab(turn.thread, "Diff");
          rightPanel.goTo(store, request, turn.thread);
        }}>Show changes</Button>}
      </div>
      {round.result && <p className="wrap-anywhere">
        {round.result}{round.commit && <code className="ml-1.5 font-mono text-[11px] text-fg-tertiary">{round.commit.slice(0, 7)}</code>}
      </p>}
      {files.length > 0 && <ul className="mt-0.5 font-mono text-[11px] text-fg-tertiary">
        {files.slice(0, ROUND_FILES).map((file) => (
          <li key={file.path} className="flex gap-2"><span className="min-w-0 truncate" title={file.path}>{file.path}</span>
            <span className="ml-auto shrink-0 tabular-nums"><span className="text-success">+{file.added}</span> <span className="text-danger">-{file.removed}</span></span></li>
        ))}
        {files.length > ROUND_FILES && <li className="font-sans">and {files.length - ROUND_FILES} more</li>}
      </ul>}
    </li>
  );
}
