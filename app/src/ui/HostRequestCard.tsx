import { THIS_HOST } from "../model/words.ts";
import { Button, CardState, DIALOG, FIELD, Menu, MenuItem, OBJECT, StateGlyph, StatusDot } from "@vixentio/ui";
import { ChevronUp, Eye, FileDiff, Laptop, RefreshCw, Settings, Square, Terminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { agentName } from "../model/agents.ts";
import { modelLabel } from "../model/cloud.ts";
import { hostedAgentName, hostedFinished, hostedCounts, hostedCountWords, hostingIdleReason, publishHoldupInfo, type GitHubRecoveryAction, type HostedRun, type PublishPreflight, type HostRequest, type PublishHoldup } from "../model/host.ts";
import { GUIDANCE_WORDS, guidanceOutcome, guidanceWaiting, hostedGuidance } from "../model/hostGuidance.ts";
import { resultActions, finalMessageLabel, type Decision, type HostedReview } from "../model/hostReview.ts";
import { CLOUD_CHANGE_WORDS } from "../model/cloudReview.ts";
import { DiffPanel } from "./DiffPanel.tsx";
import { Events } from "./Events.tsx";
import { InlineMarkdown, Markdown } from "./Markdown.tsx";
import { MoveMenu } from "./Move.tsx";
import { Split } from "./Split.tsx";
import { Face } from "./Team.tsx";
import { hostedModelLabel } from "./selectors.ts";
import { SlackOriginLine } from "./SlackOrigin.tsx";
import { useStore } from "./useStore.ts";

function useTeamName(share: string, fallback: string): string {
  const [{ teamProjects }] = useStore();
  if (fallback) return fallback;
  return teamProjects.find((p) => p.share === share)?.teamTitle ?? "";
}

function Details({ item }: { item: Pick<HostRequest, "share" | "team" | "project" | "mode" | "reviewers" | "backend" | "model"> }) {
  const team = useTeamName(item.share, item.team);
  const parts = [team && <span key="team">{team}</span>, item.project && <code key="project" className="font-mono text-[11px]">{item.project}</code>,
    item.backend && <span key="agent">{[agentName(item.backend), item.model && modelLabel(item.model)].filter(Boolean).join(" ")}</span>,
    item.mode && <span key="mode">{item.mode}</span>].filter(Boolean);
  return (
    <>
      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-fg-secondary">
        {parts.flatMap((part, i) => (i ? [<span key={`dot${i}`} aria-hidden className="text-fg-tertiary">·</span>, part] : [part]))}
      </p>
      {item.reviewers && (
        <p className="mt-3 flex items-center gap-2 text-xs text-fg-tertiary">
          <Eye size={13} aria-hidden className="shrink-0" />
          Your team’s reviewers will be able to see this change.
        </p>
      )}
    </>
  );
}

export function HostRequestCard({ item, first }: { item: HostRequest; first: boolean }) {
  const [{ host }, { hosting }] = useStore();
  const busy = !!host.pending || host.live.answering;
  const missing = !item.mode || !item.asker || !item.title || !item.project;
  return (
    <article className={`${OBJECT} p-4 wrap-anywhere`}>
      {/* Its state line first: who asks, then what. */}
      <CardState context={`${item.asker || "A teammate"} asks ${THIS_HOST.inSentence} to run`} />
      {item.title && <h2 className="selectable mt-2.5 text-[15px] leading-[22px] font-medium">{item.title}</h2>}
      <Details item={item} />
      {item.note && <p className="selectable mt-3 text-fg-secondary">{item.note}</p>}
      {missing && <p className="mt-3 text-xs text-warning">Waiting for request details before you can accept.</p>}
      {item.modeId === "bypassPermissions" && (
        <p className="mt-3 text-xs text-warning">In Never ask, this agent works without asking you.</p>
      )}
      <div className="mt-3.5 flex flex-wrap gap-2">
        <Button variant={first ? "primary" : "quiet"} disabled={busy || missing} onClick={() => void hosting.decide(item.id, "accept")}>
          Accept
        </Button>
        <Button disabled={busy} onClick={() => void hosting.decide(item.id, "decline")}>
          Decline
        </Button>
        <Button
          variant="plain"
          disabled={busy || missing}
          title="Accept this request and automatically accept future requests from this person within your policy"
          onClick={() => void hosting.decide(item.id, "alwaysAllow")}
        >
          Always allow
        </Button>
      </div>
    </article>
  );
}

function HostedRecovery({ taskId, holdup }: { taskId: string; holdup: PublishHoldup }) {
  const [{ host }, { hosting }] = useStore();
  return (
    <PublishRecoveryCard holdup={holdup} preflight={host.preflights[taskId]} busy={!!host.pending}
      onCheck={() => void hosting.checkPublish(taskId)}
      onRecover={(action) => void hosting.recoverPublish(taskId, action)} />
  );
}

export function PublishRecoveryCard({ holdup, preflight, busy, onCheck, onRecover, onCreate, quiet = false }: {
  holdup: PublishHoldup;
  /** Review's treatment: no box, one row with the state's glyph, what to do and its actions, set quietly above Publish
   *  as the mockups draw blocked states. A hosted lane keeps the card. */
  quiet?: boolean;
  preflight?: PublishPreflight;
  busy: boolean;
  onCheck: () => void;
  onRecover: (action: GitHubRecoveryAction) => void;
  /** This computer's own project, with no remote: put it on GitHub from here. */
  onCreate?: () => void;
}) {
  const ready = preflight?.gitHubStatus === "ready" && preflight.blocker === null;
  const effectiveHoldup = preflight?.blocker ?? holdup;
  const info = publishHoldupInfo(effectiveHoldup, preflight?.remoteHost, preflight?.codeHost);
  const create = effectiveHoldup === "no_remote" ? onCreate : undefined;

  // Review's treatment: the state's glyph and one line of what holds it up, what to do under it, then its actions.
  if (quiet) {
    return (
      <div className="flex items-start gap-2.5 pt-2">
        <StateGlyph kind={ready ? "review" : "needs-you"} className="mt-[5px] shrink-0" />
        <div className="min-w-0 flex-1">
          <p className="text-[13px] text-fg"><span className="sr-only">{ready ? "Ready to publish: " : "Publish held up: "}</span>
            {ready ? "GitHub CLI is ready on this Mac" : create ? "This project isn’t on GitHub yet" : info.title}</p>
          <p className="mt-0.5 text-xs text-fg-secondary">
            {ready ? "Press Publish again on the web to continue." : create ? "Create it there to publish this change. If it has a home elsewhere, add that as its git remote and check again." : info.detail}
            {!ready && preflight?.remoteHost && <> Remote <code className="font-mono text-[11px] text-fg-tertiary">{preflight.remoteHost}</code></>}
          </p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {create && <Button variant="primary" size="sm" disabled={busy} onClick={create}>Create on GitHub…</Button>}
            {!ready && info.recovery && info.recoveryLabel && (
              <Button variant="primary" size="sm" disabled={busy} onClick={() => onRecover(info.recovery!)}>
                <Terminal size={12} />{info.recoveryLabel} in Terminal
              </Button>
            )}
            {(ready || info.canRecheck) && (
              <Button size="sm" disabled={busy} onClick={onCheck}><RefreshCw size={12} />Check again</Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  const content = (
    <>
      {ready ? (
        <>
          <CardState tone="review" word="Ready to publish" />
          <p className={quiet ? "mt-2 font-medium" : "mt-2.5 text-[15px] leading-[22px] font-medium"}>GitHub CLI is ready on this Mac</p>
          <p className="mt-1 text-xs text-fg-secondary">Press Publish again on the web to continue.</p>
          <div className="mt-3.5 flex flex-wrap gap-2">
            <Button disabled={busy} onClick={onCheck}>
              <RefreshCw size={13} />
              Check again
            </Button>
          </div>
        </>
      ) : (
        <>
          <CardState word="Publish held up" />
          <p className={quiet ? "mt-2 font-medium" : "mt-2.5 text-[15px] leading-[22px] font-medium"}>{info.title}</p>
          <p className="mt-1 text-xs text-fg-secondary">{info.detail}</p>
          {preflight?.remoteHost && (
            <p className="mt-2 text-xs text-fg-tertiary">
              Remote <code className="font-mono text-[11px]">{preflight.remoteHost}</code>
            </p>
          )}
          <div className="mt-3.5 flex flex-wrap gap-2">
            {info.recovery && info.recoveryLabel && (
              <Button variant="primary" disabled={busy} onClick={() => onRecover(info.recovery!)}>
                <Terminal size={13} />
                {info.recoveryLabel} in Terminal
              </Button>
            )}
            {info.canRecheck && (
              <Button disabled={busy} onClick={onCheck}>
                <RefreshCw size={13} />
                Check again
              </Button>
            )}
          </div>
        </>
      )}
    </>
  );
  return quiet ? <div className="pt-2">{content}</div> : <div className={`${OBJECT} mt-5 p-4`}>{content}</div>;
}

/**
 * A teammate's guidance for this hosted run: each one waiting for a decision is a card with Accept and Decline for the
 * request's driver (or who decides, when that's someone else), the ones decided a line with what became of them.
 * Accepting sends nothing itself: the engine's inbox for the run gives the words to the agent at its next step.
 */
function HostedGuidanceCards({ run }: { run: HostedRun }) {
  const [{ hostGuidance, host }, store] = useStore();
  const steering = run.work ? hostGuidance.steering[run.work] : undefined;
  const items = steering ? hostedGuidance(run, steering) : [];
  const unread = hostGuidance.unread.includes(run.work);
  if (!items.length && !unread) return null;
  const outcome = guidanceOutcome(run);
  // Accepted or discarded, the run is done, but a teammate's guidance can still wait for a decision here.
  const done = hostedFinished(run) && run.status?.tone !== "review";
  return (
    <section aria-label="Teammates’ guidance">
      {unread && <p role="status" className="mt-4 text-xs text-warning">Couldn’t check for new guidance. Trying again shortly.</p>}
      {items.map((item) => {
        const busy = hostGuidance.busy.includes(item.id);
        const error = hostGuidance.errors[item.id];
        const who = `${item.author || "A teammate"} suggested`;
        if (item.status !== "received") {
          return (
            <p key={item.id} className="mt-3 flex min-w-0 items-center gap-1.5 text-xs text-fg-secondary">
              <span className="shrink-0">{who}</span>
              <span aria-hidden className="text-fg-tertiary">·</span>
              <span className="min-w-0 truncate"><InlineMarkdown text={item.body} /></span>
              <span aria-hidden className="text-fg-tertiary">·</span>
              <span className="shrink-0 text-fg-tertiary">{GUIDANCE_WORDS[item.status] ?? "Updated"}</span>
            </p>
          );
        }
        return (
          <div key={item.id} className={`${OBJECT} mt-5 p-4`} aria-label="Suggested guidance">
            <CardState word={item.canDecide ? GUIDANCE_WORDS.received : guidanceWaiting(item)}
              tone={item.canDecide ? "needs-you" : "waiting"} context={who} />
            <p className="selectable mt-2.5 text-[14px] leading-[22px] whitespace-pre-wrap wrap-anywhere"><InlineMarkdown text={item.body} /></p>
            {!item.canDecide && done && (
              <p className="mt-1.5 text-xs text-fg-secondary">This run is done. The guidance stays with the request until it’s decided.</p>
            )}
            {item.canDecide && (
              <>
                <p className="mt-1.5 text-xs text-fg-secondary">
                  {outcome}{run.status?.tone === "review" && !host.continueWithGuidanceSupported && " Accept won’t start another turn."}
                </p>
                <div className="mt-3.5 flex flex-wrap gap-2">
                  <Button variant="primary" disabled={busy} onClick={() => void store.hostGuidance.decide(run.work, item.id, true)}>
                    Accept
                  </Button>
                  <Button disabled={busy} onClick={() => void store.hostGuidance.decide(run.work, item.id, false)}>
                    Decline
                  </Button>
                </div>
              </>
            )}
            {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
          </div>
        );
      })}
    </section>
  );
}

/** Both surfaces use the original host.state row. A recovered server ID is for reading only. */
export function HostedActions({ task, disabled = false }: { task: string; disabled?: boolean }) {
  const [{ host, hostGuidance }, store] = useStore();
  const run = host.live.tasks.find(item => item.id === task);
  if (!run || !host.enabled || host.takeover) return null;
  const result = hostGuidance.results[run.run];
  const steering = hostGuidance.unread.includes(run.work) ? undefined : hostGuidance.steering[run.work];
  const actions = resultActions(run, host, steering);
  if (!actions.share && !actions.continue && !result) return null;
  const busy = disabled || !!result?.pending || !!host.pending || host.live.answering;
  if (result?.attempt) return <p role="status" className="mt-2 text-xs text-fg-secondary">Started turn {result.attempt} with guidance.</p>;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {result?.version ? (
        <p role="status" className="text-xs text-fg-secondary">
          Shared for review · Version <code className="selectable font-mono" title={result.version}>{result.version.slice(0, 8)}</code>
        </p>
      ) : actions.share && (
        <Button disabled={busy} onClick={() => void store.hostGuidance.act(run, "share")}>
          {result?.pending === "share" ? "Sharing…" : "Share for review"}
        </Button>
      )}
      {actions.continue && (
        <Button disabled={busy} onClick={() => void store.hostGuidance.act(run, "continue")}>
          {result?.pending === "continue" ? "Starting…" : "Continue with guidance"}
        </Button>
      )}
      {result?.error && <p role="alert" className="basis-full text-xs text-danger">{result.error}</p>}
    </div>
  );
}

function ResultActions({ run, detail }: { run: HostedRun; detail: HostedReview }) {
  const [{ hostGuidance }, store] = useStore();
  const action = hostGuidance.results[run.run];
  const blocked = run.unavailable || !!action?.pending || !!action?.attempt;
  const [choice, choose] = useState<Decision | null>(null);
  const [note, write] = useState("");
  const [busy, sending] = useState(false);
  const [sent, setSent] = useState("");
  const [error, setError] = useState("");
  const result = detail.result;
  if (sent) return <p role="status" className="mt-5 text-fg-secondary">{sent}</p>;
  if (!result?.answers.length) return <>
    <HostedActions task={run.id} />
    <p className="mt-5 text-xs text-fg-secondary">
      {result ? "You don’t have permission to decide this result." : detail.handBack?.open
        ? "The agent asked for help. This run has no open result to reply to."
        : "The team has no open result decision for this run."}
    </p>
  </>;

  async function send(answer: Decision) {
    if (!result || busy || blocked) return;
    sending(true);
    setError("");
    try {
      await store.hostGuidance.answer(run, result, answer, answer === "refine" ? note : "");
      setSent("Decision sent. Waiting for this Mac to apply it.");
    } catch (reason) {
      setError((reason as { reason?: string })?.reason === "secret"
        ? "Remove anything that looks like a secret before sending."
        : "Couldn’t confirm your decision. Check the latest result before trying again.");
    } finally {
      sending(false);
    }
  }
  return <section className="mt-5 border-t border-hairline pt-4" aria-label="Review result">
    <h2 className="font-medium">Review result</h2>
    {run.unavailable && <p className="mt-1 text-xs leading-5 text-fg-secondary">
      These need the run’s working copy, which this Mac no longer has.
    </p>}
    {choice === "refine" ? <>
      <textarea autoFocus aria-label="Message to the agent" className={`${FIELD} mt-3 min-h-20 w-full resize-y`}
        placeholder="Answer or ask for changes…" maxLength={4000} value={note} disabled={busy} onChange={e => write(e.target.value)} />
      <p className="mt-1 text-xs text-fg-secondary">Send this to the team’s request and start another turn on this Mac.</p>
    </> : !blocked && <p className="mt-1 text-xs leading-5 text-fg-secondary">
      {choice === "revert" ? "Undo this run’s changes in its working copy on this Mac?"
        : "Accept keeps this result on this Mac. It doesn’t publish the change."}
    </p>}
    <div className="mt-3 flex flex-wrap gap-2">
      {choice ? <>
        <Button variant="primary" disabled={busy || blocked || (choice === "refine" && !note.trim())} onClick={() => void send(choice)}>
          {choice === "refine" ? "Send and continue" : "Discard changes"}
        </Button>
        <Button disabled={busy} onClick={() => { choose(null); setError(""); }}>Cancel</Button>
      </> : <>
        {result.answers.includes("accept") && <Button variant="primary" disabled={busy || blocked} onClick={() => void send("accept")}>Accept result</Button>}
        {result.answers.includes("refine") && <Button disabled={busy || blocked} onClick={() => choose("refine")}>
          {detail.handBack?.open ? "Answer agent" : "Ask for changes"}
        </Button>}
        {result.answers.includes("revert") && <Button disabled={busy || blocked} onClick={() => choose("revert")}>Discard</Button>}
      </>}
    </div>
    {!choice && <HostedActions task={run.id} disabled={busy} />}
    {error && <p role="alert" className="mt-2 text-xs text-danger">{error}</p>}
  </section>;
}

/** The agent's final message (or the question it ended with), from this Mac's engine: its words, as safe Markdown. */
function FinalMessage({ detail, text }: { detail: HostedReview; text: string }) {
  const label = finalMessageLabel(detail);
  return (
    <section className="my-4" aria-label={label}>
      <h3 className="text-xs text-fg-secondary">{label}</h3>
      <Markdown className="selectable mt-1.5 md-talk" text={text} />
    </section>
  );
}

export function HostedLane({ run }: { run?: HostedRun }) {
  const [{ hostGuidance, account }] = useStore();
  if (!run) return <p className="p-6 text-fg-secondary">This run is no longer listed on this Mac.</p>;
  const id = hostGuidance.runs[run.id] || "";
  return <HostedDetail key={`${account?.userId}:${run.id}:${id}:${run.state}`} run={{ ...run, run: id }} />;
}

function HostedDetail({ run }: { run: HostedRun }) {
  const [{ host, hostGuidance: guidance, restartingEngine }, store] = useStore();
  const { hosting, hostGuidance } = store;
  const [snapshot, show] = useState<HostedReview>();
  const questionsByRun = guidance.questions[run.work];
  const action = guidance.results[run.run];
  const detail = snapshot && questionsByRun ? { ...snapshot, handBack: questionsByRun[run.run] ?? null } : snapshot;
  const [failed, setFailed] = useState(false);
  const [attempt, retry] = useState(0);
  const { id, run: runId, files, state } = run;
  useEffect(() => {
    if (!runId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const next = await hostGuidance.review(run);
        if (live) { show(next); setFailed(false); }
      } catch {
        if (live) setFailed(true);
      }
      if (live) timer = setTimeout(refresh, 15_000);
    }
    void refresh();
    return () => { live = false; clearTimeout(timer); };
  }, [hostGuidance, id, runId, files, state, attempt, action?.version, action?.error]);
  const status = detail?.handBack?.open ? { word: "Needs an answer", tone: "needs-you" as const } : run.status;
  const change = detail?.change;
  const busy = !!host.pending || host.live.answering;
  // Restored without its working copy: everything stays readable, nothing acts on the copy.
  const blocked = busy || run.unavailable;
  const questions = host.live.questions.filter((q) => q.task === run.id);
  const model = hostedModelLabel(run);
  const holdup = run.publishHoldup ?? host.live.publishHoldups[run.id] ?? null;

  return (
    <Split direction="horizontal" label="Resize request and agent">
      <section aria-label="Hosted request" className="h-full overflow-auto px-6 py-5 wrap-anywhere">
        {/* Who asked, then what: the request's title and where it runs; what it asks of you follows as cards. */}
        {run.asker && (
          <div className="flex items-center gap-2 text-xs text-fg-secondary">
            <Face name={run.asker} small />
            <span><span className="font-medium text-fg">{run.asker}</span> · hosted request</span>
          </div>
        )}
        <SlackOriginLine work={run.work} className="mt-1" />
        <h1 className="mt-3 title-pane"><InlineMarkdown text={run.title || "Hosted run"} /></h1>
        <Details item={{ share: run.share, team: run.team, project: run.project, mode: run.mode, reviewers: null, backend: null, model: "" }} />
        {run.unavailable && (
          <div className={`${OBJECT} mt-5 p-4`} role="status" aria-label="Working copy unavailable">
            <CardState tone="waiting" word="Read only" context={THIS_HOST.name} />
            <p className="mt-2.5 text-[15px] leading-[22px] font-medium">This Mac no longer has this run’s working copy.</p>
            <p className="mt-1.5 text-fg-secondary">
              Its activity and change stay readable here. Accepting, changing, discarding or publishing it needs the copy, so
              those are off.
            </p>
          </div>
        )}
        {run.answerFailed && !run.unavailable && (
          <div className={`${OBJECT} mt-5 p-4`} role="alert" aria-label="Decision not applied">
            <CardState word="Didn’t apply" context={THIS_HOST.name} />
            <p className="mt-2.5 text-[15px] leading-[22px] font-medium">This Mac couldn’t apply the decision.</p>
            <p className="mt-1.5 text-fg-secondary">
              Its working copy is as it was. Vix Code applies the decision again when its engine restarts.
            </p>
            <div className="mt-3.5 flex flex-wrap gap-2">
              <Button variant="primary" disabled={!!restartingEngine} onClick={() => store.askRestartEngine()}>
                <RefreshCw size={13} />Restart engine and try again
              </Button>
            </div>
          </div>
        )}
        {run.attention === "planApproval" && (
          <div className={`${OBJECT} mt-5 p-4`}>
            <CardState word="Approve the plan" />
            <p className="mt-2.5 text-fg-secondary">Review this run’s plan on the team’s work item or approve it here.</p>
            <div className="mt-3.5 flex flex-wrap gap-2">
              <Button variant="primary" disabled={blocked} onClick={() => void hosting.task(run.id, { action: "approvePlan" })}>
                Approve plan
              </Button>
            </div>
          </div>
        )}
        {questions.map((q) => (
          <div key={q.id} className={`${OBJECT} mt-5 p-4`}>
            <CardState context={hostedAgentName(run)} />
            <p className="selectable mt-2.5 max-h-96 overflow-y-auto text-[15px] leading-[22px] font-medium"><InlineMarkdown text={q.summary} /></p>
            {q.reason && <p className="selectable mt-1.5 text-fg-secondary"><InlineMarkdown text={q.reason} /></p>}
            <div className="mt-3.5 flex flex-wrap gap-2">
              <Button variant="primary" disabled={blocked} onClick={() => void hosting.task(run.id, { action: "answer", question: q.id, answer: "allowOnce" })}>
                Allow once
              </Button>
              <Button disabled={blocked} onClick={() => void hosting.task(run.id, { action: "answer", question: q.id, answer: "deny" })}>
                Deny
              </Button>
            </div>
          </div>
        ))}
        {!run.agentId && run.status?.tone === "review" && !run.answerFailed && (
          detail ? <ResultActions run={run} detail={detail} /> : <HostedActions task={run.id} />
        )}
        {/* Shown on a done run too while a teammate's guidance still waits (the store reads it until it's decided). */}
        <HostedGuidanceCards run={run} />
        {holdup && !run.unavailable && <HostedRecovery taskId={run.id} holdup={holdup} />}
      </section>
      <section className="flex h-full flex-col wrap-anywhere" aria-label="Hosted agent">
        <header className="mx-6 border-b border-hairline py-4">
          {/* As a lane's pane: the name with Stop and the menu at its right, the state opening the line
              under it, then where it runs and its model in mono. */}
          <div className="flex min-h-7 min-w-0 items-center gap-2">
            <h2 className="mr-auto flex min-w-0 items-center gap-2 text-[15px] leading-[22px] font-medium">
              <span className="truncate">{hostedAgentName(run)}</span>
            </h2>
            {run.status && ["needs-you", "running", "waiting"].includes(run.status.tone) && (
              <Button size="sm" className="shrink-0" disabled={blocked} onClick={() => void hosting.task(run.id, { action: "stop" })}>
                <Square size={9} fill="currentColor" />
                Stop
              </Button>
            )}
            <MoveMenu task={run.id} />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-secondary">
            {status && <><StatusDot {...status} className="whitespace-nowrap" /><span aria-hidden className="text-fg-tertiary">·</span></>}
            {run.agent && run.agent !== hostedAgentName(run) && <><span>{run.agent}</span><span aria-hidden className="text-fg-tertiary">·</span></>}
            <span className="inline-flex items-center gap-1.5"><Laptop size={13} aria-hidden />{THIS_HOST.name}</span>
            {model && <><span aria-hidden className="text-fg-tertiary">·</span><code className="font-mono text-[11px]">{model}</code></>}
            {run.pullRequestNumber && <><span aria-hidden className="text-fg-tertiary">·</span><code className="font-mono text-[11px]">PR #{run.pullRequestNumber}</code></>}
          </div>
        </header>
        <div className={`overflow-auto px-6 py-4 ${change?.kind === "shown" ? "max-h-[42%] shrink-0" : "flex-1"}`}>
          {detail?.handBack && <div className="mb-4">
            <CardState word={detail.handBack.open ? "Needs an answer" : "Answered"} context={hostedAgentName(run)} />
            {/* The engine's full final message says it best when the run ended asking; the team's note is its short form. */}
            {!(detail.handBack.open && detail.finalMessage) &&
              <Markdown className="selectable mt-2 md-talk" text={detail.handBack.note || "The agent asked for help."} />}
          </div>}
          {detail?.finalMessage && detail.handBack?.open && <FinalMessage detail={detail} text={detail.finalMessage} />}
          {detail && detail.items.length > 0 && <ol className="list-none pl-7 leading-5 wrap-anywhere">
            <Events items={detail.items} lane active={run.status?.tone === "running"} agent={run.backend ?? undefined} />
          </ol>}
          {!runId && <p className="text-xs text-fg-secondary">The team’s run details aren’t available yet.</p>}
          {/* The agent's last words follow its activity; a question it ended with leads, above. */}
          {detail?.finalMessage && !detail.handBack?.open && <FinalMessage detail={detail} text={detail.finalMessage} />}
          {detail?.finalMessageFailed && <p role="status" className="my-2 text-xs text-warning">
            Couldn’t read the agent’s final message on this Mac.
          </p>}
          {runId && !detail && !failed && <p className="text-xs text-fg-secondary">Reading the run…</p>}
          {(failed || detail?.incomplete) && <p role="status" className="my-2 text-xs text-warning">
            Some run details couldn’t be read. <Button size="sm" onClick={() => retry(attempt + 1)}>Try again</Button>
          </p>}
          {detail && !detail.handBack && !detail.finalMessage && !detail.items.some(i => i.kind === "agent") &&
            <p className="text-xs text-fg-secondary">The team’s activity has no message from the agent.</p>}
          {run.failureCode && <p className="mt-3 flex items-center gap-2 text-danger">
            <StateGlyph kind="failed" />Run stopped with code <code className="font-mono text-[11px]">{run.failureCode}</code>.
          </p>}
          {!run.files && run.status?.tone === "review" && <p className="mt-3 text-xs text-fg-secondary">No files changed.</p>}
          {run.files > 0 && <div className="mt-3 flex items-center gap-2 text-xs tabular-nums">
            <FileDiff size={13} aria-hidden className="text-fg-tertiary" />
            <span>{run.files} {run.files === 1 ? "file" : "files"} changed</span>
            <code className="font-mono text-success">+{run.added}</code>
            <code className="font-mono text-danger">−{run.removed}</code>
          </div>}
          {change && change.kind !== "shown" && change.kind !== "loading" && <p className="mt-2 text-xs text-fg-secondary">
            {change.kind === "failed" ? "Couldn’t read this change. Vix Code will try again." :
              change.reason === "notSent" ? "This Mac didn’t send the change to the team." : CLOUD_CHANGE_WORDS[change.reason]}
          </p>}
        </div>
        {change?.kind === "shown" && <DiffPanel cloud={change} />}
      </section>
    </Split>
  );
}

export function HostNotice() {
  const [{ host }, { hosting }] = useStore();
  const modal = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = modal.current;
    if (host.takeover && node && !node.open) node.showModal();
    return () => {
      if (node?.open) node.close();
    };
  }, [host.takeover]);
  if (host.takeover) {
    return (
      <dialog
        ref={modal}
        aria-labelledby="bridge-title"
        onCancel={(e) => e.preventDefault()}
        className={`m-auto ${DIALOG}`}
      >
        <h2 id="bridge-title" className="title-section">
          Vixentio Bridge is hosting this Mac right now. Take over hosting in Vix Code?
        </h2>
        <p className="mt-3 text-fg-secondary" role="status">
          {host.pending === "takeover"
            ? "Waiting for Bridge to quit and starting hosting…"
            : "Vix Code will ask Bridge to quit and wait for it to close."}
        </p>
        {host.error && (
          <p role="alert" className="mt-3 text-warning">
            {host.error}
          </p>
        )}
        <div className="mt-6 flex justify-end gap-2">
          <Button disabled={!!host.pending} onClick={() => void hosting.takeover(false)}>
            Keep using Bridge
          </Button>
          <Button variant="primary" disabled={!!host.pending} onClick={() => void hosting.takeover(true)}>
            Take over
          </Button>
        </div>
      </dialog>
    );
  }
  if (!host.error && !host.reminder) return null;
  return (
    <div className="flex items-center gap-3 border-b border-hairline px-6 py-2">
      {host.error ? (
        <p role="alert" className="text-warning">
          {host.error}
        </p>
      ) : (
        <p role="status">Turn off “Open at Login” for Vixentio Bridge so it won’t start hosting again.</p>
      )}
      <Button className="ml-auto" variant="plain" aria-label="Dismiss hosting notice" onClick={hosting.dismiss}>
        <X size={14} />
      </Button>
    </div>
  );
}

export function HostStatus() {
  const [{ host, teamProjects, teamError }, store] = useStore();
  const { live } = host;
  if (!host.enabled && !host.takeover && !live.online) return null;
  const teamNames = live.teams
    .map((t) => t.name || teamProjects.find((p) => p.share === t.id)?.teamTitle || "")
    .filter(Boolean);
  const uniqueTeams = [...new Set(teamNames)];
  const problem = live.teams.find((t) => t.problemMessage)?.problemMessage
    ?? (host.takeover ? null : hostingIdleReason({ enabled: host.enabled, live, teamProjects, teamError }));
  // What the runs here are doing: a finished run stays listed until it leaves review, so the count says which.
  const counts = hostedCounts(live.tasks);
  const runs = hostedCountWords(counts);
  const short = counts.working ? `${counts.working} working` : counts.review ? `${counts.review} to review` : null;

  return (
    <Menu popover place="above-left" width="w-64"
      triggerClassName="flex h-6 items-center gap-2 rounded-control px-2 hover:bg-hover"
      trigger={<>
        <StatusDot
          tone={live.online ? "review" : "waiting"}
          word={host.takeover ? "Hosting paused" : live.online ? "Hosting" : "Hosting offline"}
        />
        {short && <span className="text-fg-secondary">{short}</span>}
        <ChevronUp size={13} />
      </>}>
        <p className="mb-2 truncate font-medium text-fg">{uniqueTeams.join(", ") || "No team reported"}</p>
        <p>
          {live.incoming.length} {live.incoming.length === 1 ? "ask" : "asks"} waiting
        </p>
        {runs.map((line) => <p key={line} className="mt-1">{line}</p>)}
        <p className="mt-1">
          {live.sleeping === null ? "Sleep state unavailable" : live.sleeping ? "Sleeping" : "Awake"}
        </p>
        {problem && <p className="mt-2 text-warning">{problem}</p>}
        <MenuItem role="button" className="mt-2 -mx-2 w-[calc(100%+16px)]" onClick={() => store.show({ kind: "hosting" })}>
          <Settings size={14} />
          Hosting settings
        </MenuItem>
    </Menu>
  );
}
