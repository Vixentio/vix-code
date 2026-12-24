import { Button, OBJECT } from "@vixentio/ui";
import { MessageSquare, Plus, X } from "lucide-react";
import { Fragment, memo, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { findingDraft, placeFindings, type AiFinding } from "../model/aiReview.ts";
import { diffRows, type DiffRow, type DiffHunk } from "../model/diff.ts";
import { anchorKey, batchGuidance, commentLimit, rangeAnchor, type DraftComment, type LineAnchor } from "../model/diffComment.ts";
import { beside, placeNotes, type DiffNote, type Placed } from "../model/diffNotes.ts";
import { followUpsHere } from "../model/engineFeatures.ts";
import { takesFollowUp } from "../model/publication.ts";
import type { DiffRemark } from "../model/pullPage.ts";
import { QUEUE_REFUSAL_WORDS } from "../model/queue.ts";
import type { Lane } from "../model/request.ts";
import { lineKey } from "../model/walkthrough.ts";
import { canSteer, queueKey, steerBlocked } from "../model/steering.ts";
import { FindingNote } from "./AiReview.tsx";
import { DiffText, useDiffColours } from "./Code.tsx";
import { codeLang } from "./codeColour.ts";
import { AuthorMark, type LineAuthors } from "./LineAuthors.tsx";
import { Markdown } from "./Markdown.tsx";
import { OwnNote, type OwnNotes } from "./OwnNotes.tsx";
import { isTypingTarget, matchesShortcut, shortcutText } from "./shortcuts.ts";
import { useStore } from "./useStore.ts";

type Side = LineAnchor["side"];
type Selection = { hunk: number; side: Side; from: number; to: number };
type ReviewHunk = DiffHunk & { index: number };
type ReviewProps = {
  path: string;
  hunks: ReviewHunk[];
  lane?: Lane;
  /** The person's own comments, found on their lines again in the diff shown (model/diffNotes.ts). */
  own?: OwnNotes;
  /** GitHub's review comments on a published pull request, by line. */
  remarks: Record<string, DiffRemark[]>;
  split: boolean;
  ignoreSpace: boolean;
  drafts: DraftComment[];
  add: (draft: DraftComment) => void;
  revert?: (hunk: number) => void;
  /** An AI review's open findings for this diff, drawn on their lines (model/aiReview.ts). */
  review?: ReviewFindings;
  /** The walkthrough's steps, each changed line marked with the step it belongs to (model/walkthrough.ts). */
  steps?: LineSteps;
  /** Who wrote each new-side line, while the person shows it (ui/LineAuthors.tsx). */
  authors?: LineAuthors;
};

export interface LineSteps {
  by: Map<string, number[]>;
  /** The step being read. */
  current: number | null;
  titles: string[];
  go: (step: number) => void;
}

export interface ReviewFindings {
  findings: AiFinding[];
  /** The reviewing agent's name. */
  agent: string;
  dismiss: (finding: string) => void;
  drafted: (finding: string) => void;
}

const unchanged = (row?: DiffRow) => row?.[0]?.kind === "context";

export const DiffLines = memo(function DiffLines({ path, hunks, lane, own, remarks, split, ignoreSpace, drafts, add, revert, review, steps, authors }: ReviewProps) {
  const body = useRef<HTMLDivElement>(null);
  const colours = useDiffColours(hunks, codeLang(path));
  const [words, setWords] = useState("");
  const [selection, setSelection] = useState<Selection>();
  const [expanded, setExpanded] = useState<number[]>([]);
  // The person's comments by the line they're on now; the rest (their line changed, or isn't shown) over the diff.
  const { said, loose } = useMemo(() => {
    const said = new Map<string, DiffNote[]>();
    const loose: Placed[] = [];
    // A hunk with only whitespace changes isn't drawn when those are ignored, so nothing is placed in it.
    const drawn = ignoreSpace ? hunks.filter((hunk) => !diffRows(hunk.lines, split, true).every(unchanged)) : hunks;
    for (const placed of placeNotes(own?.notes ?? [], path, drawn)) {
      if (placed.at !== "line") loose.push(placed);
      else said.set(`${placed.note.side}:${placed.line}`, [...(said.get(`${placed.note.side}:${placed.line}`) ?? []), placed.note]);
    }
    return { said, loose };
  }, [own?.notes, path, hunks, split, ignoreSpace]);
  const visible = useMemo(() => hunks.flatMap(hunk => {
    const rows = diffRows(hunk.lines, split, ignoreSpace);
    if (rows.every(unchanged)) return [];
    // Keep a line of context on each side, and any with a comment. Never pretend to have lines outside the supplied patch.
    const compact = rows.filter((row, i) => !unchanged(row) || row.some((line) => line && (said.has(`old:${line.old}`) || said.has(`new:${line.new}`))) ||
      (i > 0 && !unchanged(rows[i - 1])) || (i + 1 < rows.length && !unchanged(rows[i + 1])));
    return [{ ...hunk, hidden: rows.length - compact.length, rows: expanded.includes(hunk.index) ? rows : compact }];
  }), [hunks, split, ignoreSpace, expanded, said]);
  // Findings go on the new-side lines the diff shows; the rest (about the whole file, or a line not shown) over it.
  const placed = useMemo(() => {
    if (!review?.findings.length) return null;
    const shown = new Set<number>();
    for (const hunk of visible) for (const row of hunk.rows) for (const line of row) if (line && line.kind !== "removed" && line.new !== null) shown.add(line.new);
    return placeFindings(review.findings, path, shown);
  }, [review?.findings, visible, path]);
  const note = (found: AiFinding, lineText: string | null) => review && (
    <FindingNote key={found.id} finding={found} agent={review.agent} dismiss={() => review.dismiss(found.id)}
      send={lane ? () => { add(findingDraft(found, lineText)); review.drafted(found.id); } : undefined} />
  );

  function select(hunk: ReviewHunk, side: Side, to: number, extend: boolean) {
    if (!lane) return;
    const from = extend && selection?.side === side && selection.hunk === hunk.index ? selection.from : to;
    setSelection({ hunk: hunk.index, side, from, to });
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (isTypingTarget(event.target) || event.nativeEvent.isComposing) return;
    const cell = event.target as HTMLElement;
    if (!cell.hasAttribute("data-line")) return;
    const step = matchesShortcut(event, "lineNext") ? 1 : matchesShortcut(event, "linePrevious") ? -1 : 0;
    if (step) {
      event.preventDefault();
      const cells = Array.from(body.current!.querySelectorAll<HTMLElement>("[data-line]"));
      cells[cells.indexOf(cell) + step]?.focus();
    } else if (event.shiftKey && event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      event.preventDefault();
      cell.querySelector<HTMLButtonElement>("[data-comment]")?.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    } else if (matchesShortcut(event, "lineComment") || (event.key === "Enter" && !event.altKey && !event.ctrlKey && !event.metaKey)) {
      event.preventDefault();
      cell.querySelector<HTMLButtonElement>("[data-comment]")?.click();
    }
  }

  const over = own && loose.map((placed) => <OwnNote key={placed.note.id} note={placed.note} at={placed.at} resolve={own.resolve} />);
  if (!visible.length) return <>{over}<p className="px-3 py-2 font-sans text-fg-secondary">No changes with whitespace ignored.</p></>;
  let first = true;
  return (
    <div ref={body} onKeyDown={onKeyDown} onFocus={({ target }) => {
      if (!target.hasAttribute("data-line") || target.tabIndex === 0) return;
      body.current?.querySelector("[data-line][tabindex='0']")?.setAttribute("tabindex", "-1");
      target.tabIndex = 0;
    }}>
      {over}
      {placed?.file.map(found => note(found, null))}
      {visible.map(hunk => {
        const active = selection?.hunk === hunk.index ? selection : undefined;
        const anchor = active && rangeAnchor(path, hunk.lines, active.side, active.from, active.to);
        const isOpen = expanded.includes(hunk.index);
        const coloured = colours(hunk);
        return (
          <section key={hunk.index} aria-label={hunk.header} className="border-b border-hairline pb-2">
            <div className="flex min-h-8 flex-wrap items-center gap-x-2 px-2 text-[11px] text-fg-tertiary">
              <span className="min-w-0 flex-1 truncate" title={hunk.header}>{hunk.header}</span>
              {hunk.hidden > 0 && <button className="font-sans text-xs hover:text-fg" aria-expanded={isOpen}
                onClick={() => setExpanded(isOpen ? expanded.filter(i => i !== hunk.index) : [...expanded, hunk.index])}>
                {isOpen ? "Show less" : `Show more (${hunk.hidden})`}
              </button>}
              {revert && <button className="font-sans text-xs hover:text-fg" onClick={() => revert(hunk.index)}>Revert hunk</button>}
            </div>
            {hunk.rows.map((row, at) => {
              const change = !unchanged(row) && (at === 0 || unchanged(hunk.rows[at - 1]));
              const end = anchor && row.some((line, col) => line?.[anchor.side] === (anchor.end ?? anchor.line) &&
                (!split || col === (anchor.side === "old" ? 0 : 1)));
              return (
                <Fragment key={at}>
                  <div className={split ? "grid grid-cols-2 divide-x divide-hairline" : ""}>
                    {row.map((line, col) => {
                      if (!line) return <div key={col} />;
                      const side = split ? (col ? "new" : "old") : line.kind === "removed" ? "old" : "new";
                      const number = line[side]!;
                      const key = anchorKey({ path, side, line: number });
                      const mine = [...(!split || side === "old" ? said.get(`old:${line.old}`) ?? [] : []), ...(!split || side === "new" ? said.get(`new:${line.new}`) ?? [] : [])];
                      const remarked = remarks[key];
                      const selectedNumber = anchor && line[anchor.side];
                      const marked = anchor && (!split || anchor.side === side) && selectedNumber != null &&
                        selectedNumber >= anchor.line && selectedNumber <= (anchor.end ?? anchor.line);
                      const tab = first;
                      first = false;
                      const where = `line ${number} (${side} side)`;
                      const inSteps = steps && line.kind !== "context" ? steps.by.get(lineKey(line.kind === "removed" ? "old" : "new", number)) ?? [] : null;
                      const tone = line.kind === "added" ? "text-success" : line.kind === "removed" ? "text-danger" : "";
                      return (
                        <div key={col} className="min-w-0">
                          <div data-line={number} data-change={change && (col === 0 || !row[0]) ? "" : undefined}
                            tabIndex={tab ? 0 : -1} aria-label={`${line.kind}, ${where}${!inSteps ? "" : inSteps.length ? `, step ${inSteps.join(" and ")}` : ", not explained"}${side === "new" && authors?.marks.has(number) ? `, ${authors.marks.get(number)!.words}` : ""}`}
                            className={`group flex items-start text-fg outline-none focus-visible:bg-selection ${marked ? "bg-selection" : line.kind === "added" ? "bg-success-wash" : line.kind === "removed" ? "bg-danger-wash" : ""}`}>
                            {lane && <button type="button" data-comment tabIndex={-1} aria-label={`Comment on ${where}`}
                              title={`Comment (${shortcutText("lineComment")}) or Shift-click to extend a range`}
                              onClick={event => select(hunk, side, number, event.shiftKey)}
                              className={`grid h-[21px] w-5 shrink-0 place-items-center text-fg-tertiary hover:text-fg ${mine.length || remarked ? "" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"}`}>
                              {mine.length || remarked ? <MessageSquare size={12} /> : <Plus size={12} />}
                            </button>}
                            {!lane && remarked && <span className="grid h-[21px] w-5 shrink-0 place-items-center text-fg-tertiary" title="Commented on GitHub">
                              <MessageSquare size={12} aria-label="Commented on GitHub" />
                            </span>}
                            <button type="button" tabIndex={-1} disabled={!lane}
                              className={`min-w-10 shrink-0 select-none pr-2.5 text-right tabular-nums enabled:hover:text-fg ${tone || "text-syn-line"}`}
                              title="Click a number, then Shift-click another to select a range"
                              onClick={event => select(hunk, side, number, event.shiftKey)}>{number}</button>
                            {authors && (!split || !!col) && <AuthorMark authors={authors} line={side === "new" ? line.new : null} />}
                            {steps && <StepMark steps={steps} mine={inSteps} />}
                            <span aria-hidden className={`w-4 shrink-0 select-none ${tone}`}>
                              {line.kind === "added" ? "+" : line.kind === "removed" ? "−" : " "}
                            </span>
                            <span className="min-w-0 whitespace-pre-wrap wrap-anywhere pr-2"><DiffText line={line} colours={coloured} /></span>
                          </div>
                          {own && mine.map((comment) => <OwnNote key={comment.id} note={comment} resolve={own.resolve} />)}
                          {remarked?.map((remark, i) => (
                            <div key={"remark" + i} className={`flex items-start gap-1.5 pr-2 pb-1.5 pl-5 font-sans text-fg-secondary ${remark.resolved ? "opacity-70" : ""}`}>
                              <MessageSquare size={12} aria-hidden className="mt-1 shrink-0 text-fg-tertiary" />
                              <span className="min-w-0">
                                <span className="text-xs"><span className="font-medium text-fg">{remark.author ?? "Someone"}</span> on GitHub{remark.resolved ? " · resolved" : ""}</span>
                                <span className="selectable block"><Markdown text={remark.body} /></span>
                              </span>
                            </div>
                          ))}
                          {side === "new" && placed?.byLine.get(number)?.map(found => note(found, line.text))}
                        </div>
                      );
                    })}
                  </div>
                  {end && lane && anchor && <LineComment words={words} setWords={setWords} lane={lane} anchor={anchor}
                    beside={beside(hunk.lines, anchor.side, active!.from, active!.to)} drafts={drafts} add={add}
                    close={() => {
                      setSelection(undefined);
                      setWords("");
                      body.current?.querySelector<HTMLElement>("[data-line][tabindex='0']")?.focus({ preventScroll: true });
                    }} />}
                </Fragment>
              );
            })}
          </section>
        );
      })}
    </div>
  );
});

/** A changed line's step (or "?" when no step explains it); nothing beside a line that didn't change. */
function StepMark({ steps, mine }: { steps: LineSteps; mine: number[] | null }) {
  const width = "w-6 shrink-0 select-none text-center text-[11px]";
  if (!mine) return <span className={width} />;
  if (!mine.length) return <span aria-hidden className={`${width} text-warning`} title="No step explains this line">?</span>;
  const shown = mine.includes(steps.current ?? 0) ? steps.current! : mine[0]!;
  return (
    <button type="button" tabIndex={-1} onClick={() => steps.go(shown)} title={mine.map((step) => `Step ${step}: ${steps.titles[step - 1]}`).join("\n")}
      className={`${width} hover:text-fg ${shown === steps.current ? "text-accent" : "text-fg-tertiary"}`}>{shown}</button>
  );
}

function useSend(lane: Lane) {
  const [state, store] = useStore();
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // A published lane that takes follow-ups is steered like a working one (its round goes to the same pull request).
  const owner = useMemo(() => Object.values(state.requests).find((request) => request.lanes.some((item) => item.threadId === lane.threadId)),
    [state.requests, lane.threadId]);
  const followUp = takesFollowUp(owner, lane, followUpsHere(state.engine));
  const blocked = steerBlocked(lane, followUp);
  const queueing = queueKey(lane, followUp);
  async function send(drafts: DraftComment[], queue: boolean, done: () => void) {
    const guidance = batchGuidance(drafts);
    if (!guidance || busy) return;
    const thread = lane.threadId;
    if (queue && queueing === "queue") {
      const refused = store.queue.add(thread, guidance);
      if (refused) return setProblem(QUEUE_REFUSAL_WORDS[refused]);
      store.commented(thread, drafts);
      return done();
    }
    if (!canSteer(lane, followUp)) return setProblem(blocked);
    setBusy(true);
    const sent = await store.steer(thread, guidance);
    setBusy(false);
    if (!sent) return setProblem("It couldn’t be sent.");
    store.commented(thread, drafts);
    done();
  }
  return { send, problem, busy, blocked, queueing };
}

function LineComment({ anchor, beside, lane, drafts, add, close, words, setWords }: {
  words: string; setWords: (value: string) => void;
  anchor: LineAnchor; beside: DraftComment["beside"]; lane: Lane; drafts: DraftComment[]; add: (draft: DraftComment) => void; close: () => void;
}) {
  const { send, problem, busy, blocked, queueing } = useSend(lane);
  const draft: DraftComment = { words, anchor, beside };
  const limit = commentLimit(anchor);
  const queue = !!blocked && queueing === "queue";
  const fits = !!batchGuidance([...drafts, draft]);
  const single = !!batchGuidance([draft]);
  function append() {
    if (!fits || busy) return;
    add(draft);
    close();
  }
  const label = anchor.end ? `lines ${anchor.line}–${anchor.end}` : `line ${anchor.line}`;
  return (
    <div className={`${OBJECT} m-2 flex flex-col gap-1 p-2 font-sans text-[13px]`}>
      <div className="flex flex-wrap items-center gap-1">
        <input autoFocus type="text" value={words} maxLength={limit} disabled={busy || !limit}
          aria-label={`Comment on ${label} for ${lane.name}`} placeholder={`Comment for ${lane.name}…`}
          onChange={event => setWords(event.target.value)} onKeyDown={event => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              close();
            } else if (matchesShortcut(event, "queue") && queueing) {
              event.preventDefault();
              void send([draft], true, close);
            } else if (event.key === "Enter" && !event.altKey) {
              event.preventDefault();
              if (drafts.length) append();
              else void send([draft], queue, close);
            }
          }}
          className="h-7 min-w-28 flex-1 bg-transparent px-1 text-fg outline-none placeholder:text-fg-tertiary" />
        <Button size="sm" variant={drafts.length ? "primary" : "plain"} disabled={!fits || busy} onClick={append}>Add comment</Button>
        {!drafts.length && <Button size="sm" variant="primary" disabled={!single || busy || (!!blocked && !queue)}
          onClick={() => void send([draft], queue, close)}>{queue ? "Queue" : "Send"}</Button>}
        <Button size="sm" variant="plain" onClick={close}>Cancel</Button>
      </div>
      <p className="px-1 text-xs text-fg-tertiary">
        {anchor.side === "old" ? "Old" : "New"} {label} · Shift-click a line number to extend
        {queueing === "queue" && ` · ${shortcutText("queue")} to queue`}
      </p>
      {blocked && <p className="px-1 text-xs text-fg-secondary">{blocked}</p>}
      {!limit && <p role="status">Select fewer lines to fit one message.</p>}
      {!!words.trim() && !fits && <p role="status">Shorten the comment or send the pending comments.</p>}
      {problem && <p role="status" className="px-1 text-xs text-warning">{problem}</p>}
    </div>
  );
}

export function CommentBatch({ lane, drafts, remove }: { lane: Lane; drafts: DraftComment[]; remove: (sent: DraftComment[]) => void }) {
  const { send, problem, busy, blocked, queueing } = useSend(lane);
  const queue = !!blocked && queueing === "queue";
  return (
    <div className="shrink-0 border-t border-hairline px-3 py-1.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="truncate text-fg-secondary">For {lane.name}</span>
        <Button size="sm" variant="primary" disabled={busy || (!!blocked && !queue)}
          onClick={() => void send(drafts, queue, () => remove(drafts))}>
          {queue ? "Queue" : "Send"} {drafts.length} {drafts.length === 1 ? "comment" : "comments"}
        </Button>
      </div>
      <div className="max-h-24 overflow-auto">
        {drafts.map(({ anchor, words }, i) => (
          <div key={i} className="flex items-start gap-2 py-1">
            <code className="max-w-[45%] truncate" title={anchor.path}>{anchor.path.split("/").pop()}{!anchor.whole && <>:{anchor.line}{anchor.end && `–${anchor.end}`}</>}</code>
            <Markdown text={words} className="min-w-0 flex-1 text-fg-secondary" />
            <button disabled={busy} aria-label={`Remove comment ${i + 1}`} onClick={() => remove([drafts[i]!])}><X size={14} /></button>
          </div>
        ))}
      </div>
      {(problem || blocked) && <p role="status" className="text-warning">{problem || blocked}</p>}
    </div>
  );
}
