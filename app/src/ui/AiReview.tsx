import { Button, FIELD, StatusDot } from "@vixentio/ui";
import { Bot, Check, X } from "lucide-react";

import {
  openFindings, REVIEW_PREFERENCES_LIMIT, reviewInFlight, severityCounts, SEVERITY_WORDS, usageWords, type AiFinding, type AiReviewRun,
  type AiReviewScope, type Severity,
} from "../model/aiReview.ts";
import { InlineMarkdown, Markdown } from "./Markdown.tsx";
import { useStore } from "./useStore.ts";

// AI review in the diff (gap 5.7): Review with AI over the change the diff shows, the review's summary over the files,
// and each finding on its line. The review is the lane's own agent's judgement, on the person's own sign-in and usage,
// never a check: the words say so wherever it shows.

const SEVERITY_DOT: Record<Severity, string> = { blocker: "bg-danger", "should-fix": "bg-warning", nit: "bg-fg-tertiary" };
const SEVERITY_TEXT: Record<Severity, string> = { blocker: "text-danger", "should-fix": "text-warning", nit: "text-fg-secondary" };

/** A finding's severity as a small dot and a word. */
export function SeverityMark({ severity, words }: { severity: Severity; words?: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <span aria-hidden className={`inline-block size-1.5 rounded-full ${SEVERITY_DOT[severity]}`} />
      <span className={SEVERITY_TEXT[severity]}>{words ?? SEVERITY_WORDS[severity].one}</span>
    </span>
  );
}

/** What the review covers, for the bar ("this turn", "the whole request"). */
export const SCOPE_WORDS: Record<AiReviewScope, string> = {
  turn: "this turn",
  agent: "this agent’s change",
  whole: "the whole request",
  base: "the change against the base branch",
};

export interface AiReviewTarget {
  /** The lane whose agent reviews (in the whole request, the lane followed). */
  thread: string;
  scope: AiReviewScope;
  turn: number | null;
  threads?: string[];
  project: string | null;
  /** The agent's name, as the lane shows it. */
  agent: string;
}

/** What Review with AI does, read before it runs: beside its button in a menu, in its title and description elsewhere. */
export const reviewNote = (target: AiReviewTarget) =>
  `${target.agent} reads ${SCOPE_WORDS[target.scope]}: a judgement, not a check, on your own usage.`;

/** Starting a review of the change on screen, and why it can't start now. */
export function useAiReviewStart(target: AiReviewTarget | null): { start: () => void; blocked: string | null } {
  const [, store] = useStore();
  return {
    start: () => { if (target) void store.aiReviews.start(target.thread, { scope: target.scope, turn: target.turn, threads: target.threads, project: target.project }); },
    blocked: target && store.walkthroughs.busy(target.thread) ? `${target.agent} is writing a walkthrough in this lane` : null,
  };
}

/** The project's review preferences, opened from the toolbar. */
export function AiReviewPreferences({ project }: { project: string }) {
  const [, store] = useStore();
  return (
    <label className="flex shrink-0 flex-col gap-1 border-b border-hairline px-3 pb-2 text-xs text-fg-tertiary">
      <input type="text" autoFocus className={`${FIELD} w-full`} maxLength={REVIEW_PREFERENCES_LIMIT} value={store.aiReviews.preferences(project) ?? ""}
        placeholder="Focus on security, ignore style" aria-label="Review preferences for this project"
        onChange={(event) => store.aiReviews.setPreferences(project, event.target.value)} />
      Sent with every review in this project. Kept on this computer.
    </label>
  );
}

/** An AI review's progress and its summary, for the diff on screen. Nothing before one is asked for: Review with AI is in
 * the toolbar (ReviewTools.tsx). `compact`: one line, for an open file in the narrow panel. */
export function AiReviewBar({ target, run, compact = false }: { target: AiReviewTarget; run: AiReviewRun | undefined; compact?: boolean }) {
  const [, store] = useStore();
  const { start, blocked } = useAiReviewStart(target);
  if (!run) return null;
  const findings = openFindings(run);
  const counts = severityCounts(findings);
  const cost = usageWords(run.usage ?? null);
  const pad = compact ? "px-3" : "px-4";

  if (reviewInFlight(run)) {
    return (
      <div role="status" className={`flex min-h-9 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-hairline py-1.5 text-xs ${pad}`}>
        <StatusDot tone="running" word={`${target.agent} is reviewing ${SCOPE_WORDS[run.scope]}`} />
        {run.reads > 0 && <span className="text-fg-tertiary tabular-nums">{run.reads} {run.reads === 1 ? "read" : "reads"}</span>}
        {run.model && <code className="font-mono text-[11px] text-fg-tertiary">{run.model}</code>}
        <span className="text-fg-tertiary">A judgement, not a check, on your own usage</span>
        <Button size="sm" variant="plain" className="ml-auto" disabled={!run.review} onClick={() => void store.aiReviews.stop(target.thread)}>Stop</Button>
      </div>
    );
  }

  const button = (
    <Button size="sm" variant="quiet" disabled={!!blocked} title={blocked ?? reviewNote(target)} onClick={start}>
      <Bot size={13} aria-hidden /> Review again
    </Button>
  );

  if (run.status === "done") {
    return (
      <section aria-label={`Review by ${target.agent}`} className={`flex max-h-[40%] shrink-0 flex-col border-b border-hairline py-1.5 text-xs ${pad}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Bot size={13} aria-hidden className="shrink-0 text-agent" />
          <h3 className="font-medium text-fg">Review by {target.agent}</h3>
          {run.model && <code className="font-mono text-[11px] text-fg-tertiary">{run.model}</code>}
          <span className="text-fg-tertiary">A judgement, not a check</span>
          <span className="ml-auto flex items-center gap-1">
            {!compact && button}
            <button type="button" aria-label="Clear the review" title="Clear the review" onClick={() => store.aiReviews.clear(target.thread)}
              className="grid size-6 place-items-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg"><X size={13} /></button>
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
          {counts.length ? counts.map(({ severity, words }) => <SeverityMark key={severity} severity={severity} words={words} />)
            : <span className="text-fg-secondary">{run.findings.length ? "Every finding dismissed." : "No findings."}</span>}
          {cost && <span className="text-fg-tertiary" title={`What ${target.agent} reported this review cost`}>{target.agent} reported {cost}</span>}
        </div>
        {!compact && run.summary && <div className="selectable mt-1 min-h-0 overflow-y-auto text-[13px] text-fg-secondary"><Markdown text={run.summary} /></div>}
        {!compact && run.dropped > 0 && (
          <p className="mt-1 text-fg-tertiary">{run.dropped === 1 ? "1 finding was" : `${run.dropped} findings were`} left out: outside this change.</p>
        )}
      </section>
    );
  }

  return (
    <div className={`flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-hairline py-1.5 text-xs ${pad}`}>
      {button}
      {run.status === "failed" && <span role="status" className="text-warning">{run.problem}</span>}
      {cost && <span className="text-fg-tertiary">{target.agent} reported {cost}</span>}
      {run.status === "stopped" && <span role="status" className="text-fg-secondary">Review stopped.</span>}
    </div>
  );
}

/** One finding on its line (or over the file), styled apart from people's comments: the reviewing agent's mark, the
 * severity, its words, and what the person can do with it. */
export function FindingNote({ finding, agent, send, dismiss }: {
  finding: AiFinding;
  agent: string;
  /** Adds it to the comments for the lane's agent (the diff's batch); absent where nobody takes comments. */
  send?: () => void;
  dismiss: () => void;
}) {
  return (
    <div className="mx-2 my-1 flex items-start gap-2 rounded-row bg-agent-wash px-2 py-1.5 font-sans text-[13px]">
      <Bot size={13} aria-hidden className="mt-0.5 shrink-0 text-agent" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-xs">
          <SeverityMark severity={finding.severity} />
          <span className="text-fg-tertiary">{agent} review{finding.line === null ? " · whole file" : ""}</span>
        </div>
        <p className="font-medium text-fg"><InlineMarkdown text={finding.title} compact /></p>
        {finding.body && <div className="selectable text-fg-secondary"><Markdown text={finding.body} /></div>}
        <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
          {finding.drafted ? <span className="inline-flex items-center gap-1 text-fg-secondary"><Check size={12} aria-hidden /> In the comments below</span>
            : send && <Button size="sm" variant="quiet" onClick={send}>Add to comments</Button>}
          <Button size="sm" variant="plain" onClick={dismiss}>Dismiss</Button>
        </div>
      </div>
    </div>
  );
}
