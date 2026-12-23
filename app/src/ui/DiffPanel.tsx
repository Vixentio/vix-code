import { Button, Segmented, Select } from "@vixentio/ui";
import { Bot, ChevronDown, ChevronLeft, ChevronUp, FileCode, CheckSquare, PenLine, Pilcrow, Square } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { checkpoints as engineCheckpoints, threads as engineThreads, type Failure } from "../ipc.ts";
import { findingCounts, openFindings, reviewInFlight, reviewShows, type AiReviewScope } from "../model/aiReview.ts";
import { agentName } from "../model/agents.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { AiReviewBar, AiReviewPreferences, useAiReviewStart, type AiReviewTarget } from "./AiReview.tsx";
import { ReviewTools, type Reading, type ToolbarRoom } from "./ReviewTools.tsx";
import { useWalkthrough, Walkthrough } from "./Walkthrough.tsx";
import { changedFiles, changeLetter, changeTotals, diffScopes, liveChanges, nextFile, noFilesWords, parseUnifiedDiff, splitPath, type ChangedFile, remainingHunks, keptMarks, viewedFile, type LaneScope, type ViewedMarks } from "../model/diff.ts";
import type { DraftComment } from "../model/diffComment.ts";
import { stepsByLine, type ChangeReader, type WalkthroughTarget } from "../model/walkthrough.ts";
import { remarksFor, type DiffRemark, type ReviewThread } from "../model/pullPage.ts";
import { CommentBatch, DiffLines, type LineSteps, type ReviewFindings } from "./DiffLines.tsx";
import { isTypingTarget, matchesShortcut, shortcutText } from "./shortcuts.ts";
import { OMITTED_WORDS, type CloudChangeFile } from "../model/cloudReview.ts";
import { isPage, isPicture } from "../model/pictures.ts";
import { plural, shownTurn } from "../model/turns.ts";
import { placeNotes } from "../model/diffNotes.ts";
import { useLineAuthors } from "./LineAuthors.tsx";
import { OwnNote, type OwnNotes } from "./OwnNotes.tsx";
import { PagePreview } from "./PagePreview.tsx";
import { PictureDiff } from "./PictureDiff.tsx";
import { isRunning, type Thread } from "../model/thread.ts";
import { delivered } from "../model/pushOnly.ts";
import { useStore } from "./useStore.ts";

import { laneView } from "../terminal/laneView.ts";

function readSplit(key: string) {
  try { return window.localStorage.getItem(key) === "split"; } catch { return false; }
}

const ICON_BUTTON = "flex size-7 shrink-0 items-center justify-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-40";
const REASON_WORD: Record<string, string> = {
  binary: "A binary file: no text to show.",
  tooLarge: "Too large to show here.",
  unavailable: "Its contents weren't kept.",
};

type List = ReturnType<typeof changedFiles>;
/** How long after an edit the working agent's copy is read again. */
const LIVE_DELAY = 250;
/** Each lane's last file list, so Changes paints at once when it comes back (another tab, another lane and back); the
 * engine's answer then replaces it. */
const lastLists = new Map<string, List>();
/** A cloud lane's change, already read from the server (`agentChangeRead`): its files carry their own diffs. */
export type CloudDiff = { files: CloudChangeFile[]; hidden: number };
type DiffSource = { thread: Thread; requestId?: never; integration?: never; cloud?: never }
  | { thread?: never; requestId: string; integration: List; cloud?: never }
  | { thread?: never; requestId?: never; integration?: never; cloud: CloudDiff };

/** Review of a request with several writers adds a Whole request scope to the same row (§ 8.5: one scope row).
 * `lane` is the local lane This turn and This agent show. */
export type WholeRequest = { whole: boolean; onWhole: (whole: boolean) => void; lane: string | null };

const NO_REMARKS: Record<string, DiffRemark[]> = {};

/** What was marked Viewed, by request or lane, for the panel to open with again. */
const viewedMarks = new Map<string, ViewedMarks>();

/** Read either a lane or the integration from the local engine, one file at a time; or show a cloud change. Two
 * layouts: Review's, the file list over the chosen file's diff; and a lane's panel (`open`),
 * where Changes is the list (under `head`) and choosing a file opens its diff in its place, with Back and the next and
 * previous file. */
export function DiffPanel({ thread, requestId, integration, cloud, whole, commentTo, open, head, review }: DiffSource & {
  whole?: WholeRequest;
  /** A cloud change's lane, which its line comments go to. */
  commentTo?: string;
  /** The panel's layout: the file open (null: the list) and how to open one or go back. */
  open?: { file: string | null; choose: (path: string | null) => void };
  /** Over the list in the panel's layout (the branch, Review). */
  head?: ReactNode;
  /** The published pull request's review threads, drawn on their lines (pull_request.rs reads them). */
  review?: readonly ReviewThread[];
}) {
  const [state, store] = useStore();
  const [laneList, setLaneList] = useState<List | null>(() => (thread ? lastLists.get(thread.id) ?? null : null));
  const local = thread && !thread.cloud ? thread.id : null;
  const checkpoints = local ? state.checkpoints[local] : undefined;
  const scope = local ? checkpoints?.scope ?? "agent" : "agent";
  // Only the scopes this diff has: a turn needs a local lane, the whole request needs several writers.
  const scopeLane = local ?? whole?.lane ?? null;
  const [branch, setBranch] = useState<string>();
  const [comparison, setComparison] = useState<List | null>(null);
  const [comparisonError, setComparisonError] = useState<string | null>(null);
  const comparing = scope === "base";
  // While a local agent works, what it wrote so far is read from its copy: the engine records it when the turn ends.
  const working = !!local && isRunning(thread!);
  const written = thread?.written;
  const live = working && !comparing && scope === "agent" && !!written?.length;
  const [unread, setUnread] = useState(false);
  const scopes = diffScopes(!!scopeLane, !!whole, branch).map(option => option.value !== "base" ? option : {
    ...option, title: option.label,
    label: <span className="truncate">Against {branch ? <code className="font-mono">{branch}</code> : "base"}</span>,
  });
  const chooseScope = (option: LaneScope | "whole") => {
    if (option === "whole") return whole?.onWhole(true);
    whole?.onWhole(false);
    if (scopeLane) store.checkpoints.setScope(scopeLane, option);
  };
  const turn = scope === "turn" ? shownTurn(checkpoints?.turns, checkpoints?.chosen) : undefined;
  const turnList: List | null = turn ? { files: turn.files.map((file) => ({ ...file, from: null })), truncated: turn.truncated } : null;
  const cloudList: List | null = useMemo(() => cloud ? {
    files: cloud.files.map(({ path, change, from, added, removed }) => ({ path, change, from, added, removed })),
    truncated: cloud.hidden > 0,
  } : null, [cloud]);
  const list = cloudList ?? integration ?? (comparing ? comparison : scope === "turn" ? turnList : laneList);
  const files = list?.files ?? [];
  const [path, setPath] = useState<string | null>(null);
  // In the panel a file is open only while it is listed (a list not read yet keeps it, so a return paints its diff).
  const selected = open
    ? (open.file && ((!list && !comparing) || files.some((file) => file.path === open.file)) ? open.file : undefined)
    : files.some((file) => file.path === path) ? path : files[0]?.path;
  // Opening a file from its row moves the focus to Back (the row goes away); Back returns it to that file's row.
  const back = useRef<HTMLButtonElement>(null);
  const listed = useRef<HTMLUListElement>(null);
  const fromRow = useRef(false);
  const [returnTo, setReturnTo] = useState<string | null>(null);
  const choose = (next: string) => {
    if (!open) return setPath(next);
    fromRow.current = true;
    open.choose(next);
  };
  const opened = !!open && !!selected;
  useLayoutEffect(() => {
    if (opened && fromRow.current) back.current?.focus();
    fromRow.current = false;
    if (!opened && returnTo) {
      listed.current?.querySelector<HTMLElement>(`[data-path="${CSS.escape(returnTo)}"]`)?.focus();
      setReturnTo(null);
    }
  }, [opened, returnTo]);
  const source = whole?.whole ? "whole" : scope;
  const [diff, setDiff] = useState<{ source: string; path: string; text?: string; reason?: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [agentError, setAgentError] = useState<string | null>(null);
  const failure = comparing ? comparisonError : thread && scope === "agent" && agentError;
  const revision = thread && `${thread.task?.status ?? ""}:${thread.task?.files ?? 0}:${thread.task?.added}:${thread.task?.removed}`;
  // A diff asked for before the engine was up (a request opened right at launch), or while it restarted, is asked
  // for again once it is.
  const engineUp = state.engine.state === "ready";

  useEffect(() => {
    if (!scopeLane || comparing) return;
    let current = true;
    engineThreads.baseBranch(scopeLane)
      .then(name => current && setBranch(name))
      .catch(() => current && setBranch(undefined));
    return () => { current = false; };
  }, [scopeLane, comparing]);

  useEffect(() => {
    if (!local || !comparing) {
      setComparison(null);
      setComparisonError(null);
      return;
    }
    let current = true;
    engineThreads.baseDiff(local).then(answer => {
      if (!current) return;
      setBranch(answer.base);
      setComparison(changedFiles(answer));
      setComparisonError(null);
    }).catch((error: Failure) => {
      if (!current) return;
      setComparison(null);
      if (error.reason === "noBase") setBranch(undefined);
      setComparisonError(error.message);
    });
    return () => { current = false; };
  }, [local, comparing, revision, thread?.written, refresh]);

  useEffect(() => {
    // While the engine is down the last diff stays; it is read again when the engine is back.
    if (!thread || !engineUp || comparing) return;
    let current = true;
    const read = async () => {
      const kept = changedFiles(await engineThreads.diff(thread.id));
      // A copy that can't be compared (no base branch, or the read failed) leaves the engine's list and says so.
      const copy = live ? await engineThreads.baseDiff(thread.id).then(changedFiles, () => null) : null;
      if (!current) return;
      const list = copy ? liveChanges(kept, copy, thread.written) : kept;
      lastLists.set(thread.id, list);
      setLaneList(list);
      setUnread(live && !copy);
      setAgentError(null);
    };
    // Edits close together are read once, a moment after the last.
    const timer = window.setTimeout(() => void read().catch((error: Failure) => current && setAgentError(error.message)), live ? LIVE_DELAY : 0);
    return () => { current = false; window.clearTimeout(timer); };
  }, [thread?.id, revision, thread?.written, engineUp, comparing, live, refresh]);

  useEffect(() => {
    if (local && !checkpoints?.turns && !checkpoints?.unsupported) void store.checkpoints.load(local);
  }, [local, store, checkpoints?.turns, checkpoints?.unsupported]);

  useEffect(() => {
    if (!selected) return setDiff(null);
    if (cloud) {
      const file = cloud.files.find((candidate) => candidate.path === selected);
      return setDiff({ source, path: selected, text: file?.diff, reason: file?.diff === undefined ? file?.omitted ?? "unavailable" : undefined });
    }
    if (!comparing && !engineUp && (thread || turn)) return;
    let current = true;
    setDiff(null);
    const query = thread && (comparing || (live && !unread && thread.written.includes(selected))) ? engineThreads.baseFileDiff(thread.id, selected)
      : turn && thread ? engineCheckpoints.turnFileDiff(thread.id, turn.number, selected)
      : thread ? engineThreads.fileDiff(thread.id, selected) : store.requestFileDiff(requestId, selected);
    query
      .then((answer) => current && setDiff({ source, path: answer.path, text: answer.diff, reason: answer.reason }))
      .catch((error: Failure) => current && setDiff({ source, path: selected, reason: error.message }));
    return () => { current = false; };
  }, [thread?.id, selected, comparing ? comparison : revision, comparing ? null : thread?.written, requestId, integration?.files, store, turn?.number, cloud, engineUp, source, live, unread, refresh]);

  const shown = diff?.source === source && diff.path === selected ? diff : null;
  const hunks = useMemo(() => (shown?.text ? parseUnifiedDiff(shown.text) : []), [shown?.text]);
  // A picture, PDF or video has no lines to show: it's drawn, before and now. Not for a turn, whose own versions aren't kept.
  const picture = !!thread && !!local && scope !== "turn" && !whole?.whole && !!shown && !hunks.length && isPicture(shown.path);

  // An HTML file that's still in the lane's copy can be seen as a page.
  const page = !!thread && !!local && !!shown && isPage(shown.path) && !!state.previewWindows.support?.window &&
    files.find((file) => file.path === shown.path)?.change !== "deleted";

  // A line's comment goes to the lane whose diff it is; in the whole request's diff, to the lane that wrote the file.
  const owner = useMemo(() => {
    const lanes = Object.values(state.requests).flatMap((request) => request.lanes.map((lane) => ({ request, lane })));
    const id = thread?.id ?? commentTo;
    return id ? lanes.find((entry) => entry.lane.threadId === id) : undefined;
  }, [state.requests, thread?.id, commentTo]);
  const request = requestId ? state.requests[requestId] : owner?.request;
  const commentThread = useMemo(() => {
    if (owner) return owner.lane.threadId;
    if (!selected) return null;
    const lanes = request?.lanes.filter((lane) => lane.thread) ?? [];
    return (lanes.find((lane) => lane.thread!.written.includes(selected)) ?? lanes.find((lane) => lane.threadId === request?.followed) ??
      lanes[0])?.threadId ?? null;
  }, [owner, request, selected]);
  // Ids only, so an engine update that changes nothing here leaves the rows alone.
  const markerThreads = owner ? owner.lane.threadId : request?.lanes.map((lane) => lane.threadId).join(",") ?? "";
  const own = useMemo<OwnNotes>(() => {
    const lanes = markerThreads.split(",");
    return {
      notes: lanes.flatMap((id) => state.diffComments[id] ?? []),
      resolve: (note, resolved) => {
        const lane = lanes.find((id) => state.diffComments[id]?.some((each) => each.id === note.id));
        if (lane) store.resolveDiffComment(lane, note.id, resolved);
      },
    };
  }, [markerThreads, state.diffComments, store]);
  // Comments on files this diff doesn't list, so none is ever lost from sight. A turn shows only its own files.
  const elsewhere = source === "turn" || !list || list.truncated ? [] : own.notes.filter((note) => !files.some((file) => file.path === note.path));
  const [showElsewhere, setShowElsewhere] = useState(false);

  const remarks = useMemo(() => review && selected ? remarksFor(review, selected) : NO_REMARKS, [review, selected]);

  const lane = request?.lanes.find(item => item.threadId === commentThread);
  const record = commentThread ? state.checkpoints[commentThread] : undefined;
  const edits = useMemo(() => record?.reverts?.filter(edit => edit.path === selected && edit.turn === (record.turns?.current ?? edit.turn) &&
    shown?.text !== undefined && edit.diff === shown.text && (edit.scope === source || [edit.scope, source].every(s => s === "agent" || s === "whole"))) ?? [],
    [record?.reverts, record?.turns?.current, selected, shown?.text, source]);
  const remaining = useMemo(() => remainingHunks(hunks, edits.map(edit => edit.hunk)), [hunks, edits]);
  const [drafts, setDrafts] = useState<Record<string, DraftComment[]>>({});

  // AI review (gap 5.7): the lane's own Claude Code reviews the change on screen. In the whole request it's the lane
  // followed, with every local writer's change; a cloud change has no local agent to ask.
  const reviewer = (source === "whole" ? whole?.lane : scopeLane) ?? null;
  const reviewerThread = reviewer ? state.threads[reviewer] : undefined;
  const reviewTurn = source === "turn" ? turn?.number ?? null : null;
  const aiReviews = state.aiReviews;
  const reviewTarget: AiReviewTarget | null = !cloud && reviewer && reviewerThread && !reviewerThread.cloud && reviewerThread.task &&
    (reviewerThread.agent ?? "claudeCode") === "claudeCode" && laneFeature(state.engine, "aiReview") && (source !== "turn" || reviewTurn !== null)
    ? {
        thread: reviewer, scope: source as AiReviewScope, turn: reviewTurn, project: reviewerThread.projectId || null, agent: agentName("claudeCode"),
        threads: source === "whole" ? [...new Set([reviewer, ...(request?.lanes ?? []).filter((item) => item.thread && !item.thread.cloud && !item.gone).map((item) => item.threadId)])] : undefined,
      }
    : null;
  const reviewRun = reviewer ? aiReviews[reviewer] : undefined;
  // A review on its way shows whatever it covers (one per lane); a finished one only over the diff it reviewed.
  const shownRun = reviewTarget && (reviewInFlight(reviewRun) || reviewShows(reviewRun, reviewTarget.scope, reviewTurn)) ? reviewRun : undefined;
  const findingsByFile = useMemo(() => findingCounts(shownRun), [shownRun]);
  const reviewFindings = useMemo<ReviewFindings | undefined>(() => {
    const open = openFindings(shownRun);
    if (!reviewer || !open.length) return undefined;
    return { findings: open, agent: agentName("claudeCode"), dismiss: (id) => store.aiReviews.dismiss(reviewer, id), drafted: (id) => store.aiReviews.drafted(reviewer, id) };
  }, [shownRun, reviewer, store]);
  const reviewStart = useAiReviewStart(reviewTarget);
  const [preferring, setPreferring] = useState(false);
  const reviewProject = reviewTarget?.project ?? null;
  const reviewBar = (compact: boolean) => reviewTarget && <>
    {preferring && reviewProject && <AiReviewPreferences project={reviewProject} />}
    <AiReviewBar target={reviewTarget} run={shownRun} compact={compact} />
  </>;

  // The change as a story (model/walkthrough.ts), a second way to read it in Review: read whole, never the live copy.
  const [reading, setReading] = useState<Reading>("files");
  const [firstStep, setFirstStep] = useState<number | null>(null);
  const explainers = useMemo(() => !request ? [] : source === "whole"
    ? request.lanes.filter((item) => item.thread && !item.thread.cloud && !item.gone)
    : request.lanes.filter((item) => item.threadId === reviewer), [request, source, reviewer]);
  const story: WalkthroughTarget | null = !open && !cloud && reviewer && reviewerThread && !reviewerThread.cloud && explainers.length && (source !== "turn" || reviewTurn !== null)
    ? { thread: reviewer, scope: source as AiReviewScope, turn: reviewTurn, threads: source === "whole" ? [...new Set([reviewer, ...explainers.map((item) => item.threadId)])] : undefined }
    : null;
  const reader: ChangeReader | null = !story ? null
    : source === "whole" ? { list: async () => ({ files: integration?.files ?? [], truncated: !!integration?.truncated }), file: (name) => store.requestFileDiff(requestId!, name) }
    : source === "base" ? { list: async () => changedFiles(await engineThreads.baseDiff(story.thread)), file: (name) => engineThreads.baseFileDiff(story.thread, name) }
    : source === "turn" ? { list: async () => turnList!, file: (name) => engineCheckpoints.turnFileDiff(story.thread, reviewTurn!, name) }
    : { list: async () => changedFiles(await engineThreads.diff(story.thread)), file: (name) => engineThreads.fileDiff(story.thread, name) };
  const moves = JSON.stringify([engineUp, refresh, integration?.files, explainers.map(({ thread: each }) => [each?.task?.status, each?.task?.files, each?.task?.added, each?.task?.removed, each?.written])]);
  const told = useWalkthrough(story, reader, moves);
  const telling = !!story && reading === "walkthrough";
  const lineSteps = useMemo<LineSteps | undefined>(() => told?.written && told.now === "same" && selected
    ? { by: stepsByLine(told.written.steps, selected), current: null, titles: told.written.steps.map((step) => step.title), go: (step) => { setFirstStep(step); setReading("walkthrough"); } }
    : undefined, [told?.written, told?.now, selected]);

  const batches = request?.lanes.map(target => {
    const pending = drafts[target.threadId];
    return pending?.length ? <CommentBatch key={target.threadId} lane={target} drafts={pending}
      remove={sent => setDrafts(all => ({ ...all, [target.threadId]: all[target.threadId]!.filter(d => !sent.includes(d)) }))} /> : null;
  });

  const person = state.account?.signedIn && !state.localOnly ? state.account.userId : "local";
  const preference = `vix.diffLayout.${person}`;
  const [split, setSplit] = useState(() => readSplit(preference));
  useEffect(() => setSplit(readSplit(preference)), [preference]);
  const [ignoreSpace, setIgnoreSpace] = useState(false);
  // The new side's lines, for who wrote each: of the lane whose file it is, in the version the diff was made from.
  const newLines = useMemo(() => new Map(remaining.flatMap((hunk) => hunk.lines).flatMap((line) => line.kind !== "removed" && line.new !== null ? [[line.new, line.text] as const] : [])), [remaining]);
  const now = comparing || (scope === "agent" && live && !unread && !!thread?.written.includes(selected ?? ""));
  const authorship = useLineAuthors(cloud || !commentThread ? undefined : state.threads[commentThread], selected,
    source === "turn" ? { turn: turn?.number } : { recorded: source === "whole" || !now }, newLines, shown);
  const marksOf = requestId ?? thread?.id;
  const stamp = (requestId ? request?.lanes.map((item) => item.thread) ?? [] : [thread]).flatMap((each) =>
    [each?.written, each?.task?.files, each?.task?.added, each?.task?.removed]);
  const [viewed, setViewed] = useState(() => keptMarks(marksOf ? viewedMarks.get(marksOf) : undefined, stamp));
  useEffect(() => { if (marksOf) viewedMarks.set(marksOf, { marks: viewed, stamp }); });
  const fileKey = (name: string) => JSON.stringify([person, source, turn?.number, name]);
  const key = selected ? fileKey(selected) : "";
  const collapsed = viewedFile(viewed[key], shown?.text);
  const lastWritten = useRef(thread?.written);
  useEffect(() => {
    const previous = lastWritten.current;
    lastWritten.current = thread?.written;
    if (!previous || !thread?.written || thread.written === previous) return;
    // The engine moves rewritten paths to the end even when the counts stay the same.
    const latest = thread.written.at(-1);
    if (!latest) return;
    setViewed(all => {
      const next = { ...all };
      for (const id of Object.keys(next)) {
        const [, scope, , name] = JSON.parse(id);
        if (name === latest && scope !== "turn") delete next[id];
      }
      return next;
    });
  }, [thread?.written]);
  useEffect(() => {
    if (shown?.text === undefined || viewed[key] === undefined || collapsed) return;
    setViewed(all => {
      const next = { ...all };
      delete next[key];
      return next;
    });
  }, [shown?.text, viewed, key, collapsed]);

  const [confirmation, setConfirmation] = useState<{ key: string; diff: string; hunk: number | null; thread: string }>();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ key: string; message: string; error: boolean }>();
  const canRevert = request?.publication?.status !== "publishing" && !delivered(request?.publication) && !!commentThread && !cloud && !lane?.thread?.cloud && !lane?.gone && !record?.busy && !record?.reverting &&
    (!turn || turn.number === record?.turns?.current) && !!shown?.text && !!remaining.length &&
    ["readyForReview", "interrupted", "cancelled", "failed", "stoppedByGuard"].includes(lane?.thread?.task?.state ?? "");
  const ask = canRevert && !ignoreSpace && !busy ? (hunk: number | null) => {
    setResult(undefined);
    setConfirmation({ key, diff: shown!.text!, hunk, thread: commentThread! });
  } : undefined;
  // With `revertFileV1` the lane's recorded change follows a revert, and the engine names the ones still undoable.
  const follows = laneFeature(state.engine, "revertFile");
  // The whole request shows every lane's files, so the revert to undo there is the latest made here, in whichever lane.
  const [revertedIn, setRevertedIn] = useState<string>();
  const undoable = (id: string | null | undefined) => (id && state.checkpoints[id]?.turns?.reverted?.length ? id : undefined);
  const undoThread = source !== "whole" ? scopeLane : undoable(revertedIn) ?? request?.lanes.map(item => undoable(item.threadId)).find(Boolean) ?? null;
  const undoLane = undoThread ? state.checkpoints[undoThread] : undefined;
  const lastReverted = follows && !cloud && request?.publication?.status !== "publishing" && !delivered(request?.publication) ? undoLane?.turns?.reverted?.at(-1) : undefined;
  const [undoError, setUndoError] = useState<string>();
  async function undoRevert(path: string) {
    setUndoError(undefined);
    try {
      await store.checkpoints.undoRevert(undoThread!, path);
      setResult(undefined);
    } catch (error) {
      setUndoError((error as Failure).message);
    }
    setRefresh(value => value + 1);
  }
  async function revert() {
    if (!confirmation || confirmation.key !== key || confirmation.diff !== shown?.text || confirmation.thread !== commentThread ||
        !selected || !ask || busy) return;
    const { hunk, diff, thread } = confirmation;
    const edit = { scope: source, path: selected, turn: turn?.number, hunk, diff };
    setBusy(true);
    setUndoError(undefined);
    store.checkpoints.reverting(thread, true);
    try {
      const number = await engineThreads.revert(thread, edit);
      store.checkpoints.reverted(thread, { ...edit, turn: number });
      setViewed(all => { const next = { ...all }; delete next[key]; return next; });
      setRevertedIn(thread);
      if (!follows) setResult({ key, message: hunk === null ? "File reverted in the lane’s copy." : "Hunk reverted in the lane’s copy.", error: false });
      if (comparing || follows) setRefresh(value => value + 1);
    } catch (error) {
      store.checkpoints.reverting(thread, false);
      setResult({ key, message: (error as Failure).message, error: true });
    } finally {
      setBusy(false);
      setConfirmation(undefined);
    }
  }

  const scroll = useRef<HTMLDivElement>(null);
  const pendingJump = useRef<1 | -1 | null>(null);
  function jump(step: 1 | -1) {
    if (!selected) return;
    const targets = Array.from(scroll.current?.querySelectorAll<HTMLElement>("[data-change]") ?? []);
    const current = targets.findIndex(target => target === target.ownerDocument.activeElement);
    const index = current < 0 ? (step === 1 ? 0 : targets.length - 1) : current + step;
    const target = targets[index];
    if (!target) {
      const other = nextFile(files, selected, step);
      if (other) {
        pendingJump.current = step;
        choose(other);
        return;
      }
    }
    const destination = target ?? (step === 1 ? targets[0] : targets.at(-1));
    destination?.focus({ preventScroll: true });
    destination?.scrollIntoView({ block: "center" });
  }
  useLayoutEffect(() => {
    if (!shown) return;
    const step = pendingJump.current;
    pendingJump.current = null;
    if (scroll.current) scroll.current.scrollTop = 0;
    if (step) {
      const targets = scroll.current?.querySelectorAll<HTMLElement>("[data-change]");
      const destination = targets?.[step === 1 ? 0 : targets.length - 1];
      destination?.focus();
    }
  }, [shown]);
  function changeKey(event: KeyboardEvent<HTMLElement>) {
    if (telling || event.defaultPrevented || event.nativeEvent.isComposing || isTypingTarget(event.target)) return;
    const step = matchesShortcut(event, "changeNext") ? 1 : matchesShortcut(event, "changePrevious") ? -1 : 0;
    if (step) {
      event.preventDefault();
      jump(step);
    }
  }

  // One row over the change: the scopes, which never fold, and at the right the ways to read and review it, which fold
  // into its menu as the panel narrows. A long base branch is cut in its scope rather than pushing the row onto two.
  // The turn's own choice and counts are a line of their own, only while This turn has something to choose or count.
  const turns = local && turn && checkpoints?.turns && checkpoints.turns.turns.length > 1 ? checkpoints.turns.turns : null;
  const room: ToolbarRoom = open ? "panel" : scopes.length > 3 ? "four" : "three";
  const scopeRow = (scopes.length > 1 || story || reviewTarget) && <>
    <div className={`flex min-h-10 shrink-0 items-center gap-1 py-1.5 pr-2 text-xs ${open ? "pl-3" : "pl-2"}`}>
      {scopes.length > 1 && <Segmented className={`min-w-0 shrink! ${room === "four" ? "@max-[348px]:flex-wrap" : "@max-[261px]:flex-wrap"} [&_button]:shrink-0 [&_button]:px-1.5 @max-[400px]:[&_button]:px-1 [&_button:last-child]:min-w-0 [&_button:last-child]:shrink`} label="Diff scope" value={source} onChange={chooseScope} options={scopes} />}
      <ReviewTools room={room}
        reading={story ? { value: reading, choose: (next) => { setFirstStep(null); setReading(next); } } : undefined}
        review={reviewTarget && !shownRun && !telling ? { target: reviewTarget, ...reviewStart } : undefined}
        preferences={reviewProject && !telling ? { on: !!store.aiReviews.preferences(reviewProject), editing: preferring, edit: setPreferring } : undefined} />
    </div>
    {(turns || (!open && !!turn?.files.length)) && (
      <div className="flex min-h-7 shrink-0 items-center gap-2 px-3 pb-1.5 text-xs">
        {turns && (
          <Select label="Turn" className="text-xs" value={turn!.number} onChange={(number) => store.checkpoints.setScope(local!, "turn", number)}
            options={turns.map((option) => ({ value: option.number, label: `Turn ${option.number}${option.state === "abandoned" ? " · rewound" : ""}` }))} />
        )}
        {!open && turn && turn.files.length > 0 && (
          <span className="ml-auto shrink-0 text-fg-tertiary">
            {plural(turn.filesChanged, "file")}
            {(turn.added > 0 || turn.removed > 0) && <> · <span className="font-mono text-success">+{turn.added}</span> <span className="font-mono text-danger">−{turn.removed}</span></>}
          </span>
        )}
      </div>
    )}
  </>;
  const notes = <>
    {lastReverted && (
      <div role="status" className={`flex min-h-7 shrink-0 items-center gap-2 py-0.5 text-xs text-fg-secondary ${open ? "px-3" : "px-5"}`}>
        <span className="min-w-0 truncate" title={lastReverted}>Reverted <code className="font-mono text-[11px]">{splitPath(lastReverted)[1]}</code></span>
        <Button size="sm" variant="plain" disabled={busy || undoLane?.reverting || !!undoLane?.busy || working} onClick={() => void undoRevert(lastReverted)}>Undo</Button>
      </div>
    )}
    {undoError && <p role="alert" className={`py-1 text-xs text-warning ${open ? "px-3" : "px-5"}`}>{undoError}</p>}
    {comparing && !comparison && !failure && <p role="status" className="px-4 py-2 text-xs text-fg-secondary">Comparing changes…</p>}
    {scope === "turn" && !turn && (
      <p className={`py-3 text-xs text-fg-secondary ${open ? "px-3" : "px-5"}`}>
        {checkpoints?.unsupported ? "This engine doesn’t keep checkpoints. Update Vix Code to see one turn’s changes."
          : checkpoints?.turns?.reason === "checkpointsUnavailable" ? "Checkpoints aren’t available for this lane, so its turns can’t be shown apart."
          : "No checkpoint yet. A turn’s changes show here once it ends."}
      </p>
    )}
    {list?.truncated && <p className={`py-1 text-xs text-warning ${open ? "px-3" : "px-5"}`}>Only part of the file list is available.</p>}
    {elsewhere.length > 0 && (
      <div className={`shrink-0 text-xs text-fg-secondary ${open ? "px-3" : "px-5"}`}>
        <button type="button" aria-expanded={showElsewhere} className="flex min-h-7 items-center gap-1 hover:text-fg" onClick={() => setShowElsewhere(!showElsewhere)}>
          <ChevronDown size={12} aria-hidden className={showElsewhere ? "" : "-rotate-90"} />
          {elsewhere.length === 1 ? "1 comment on a file that isn’t" : `${elsewhere.length} comments on files that aren’t`} in this change now
        </button>
        {showElsewhere && <div className="max-h-48 overflow-y-auto">{elsewhere.map((note) => <OwnNote key={note.id} note={note} at="away" path resolve={own.resolve} />)}</div>}
      </div>
    )}
    {live && unread && files.length > 0 && <p role="status" className={`py-1 text-xs text-fg-secondary ${open ? "px-3" : "px-5"}`}>{noFilesWords({ working, unread: written?.length })}</p>}
    {failure && <p className="px-4 py-2 text-xs text-danger" role="alert">{failure}</p>}
    {/* A diff that was never read while the engine is down says why the pane is empty; it loads when it is back. */}
    {!comparing && !failure && !engineUp && thread && !shown && !(open && !selected && list) && (
      <p className="px-4 py-2 text-xs text-fg-secondary" role="status">The engine isn’t running. This loads when it is back.</p>
    )}
  </>;
  const totals = changeTotals(files);
  const empty = list && files.length === 0 && !failure;
  // The changed files as rows, as source control lists them: the file's icon, its name in ink, its folder muted in
  // mono, the line counts and the letter for what happened to it at the right. Review's chosen row is the selection.
  const rows = (
    <ul ref={listed} aria-label="Changed files" className={open ? "min-h-0 flex-1 overflow-y-auto px-1 pb-3" : "max-h-[36%] shrink-0 overflow-y-auto px-3 pt-1 pb-2"}>
      {files.map((file) => {
        const [folder, name] = splitPath(file.path);
        const active = !open && file.path === selected;
        const { letter, word } = changeLetter(file.change);
        return (
          <li key={file.path}>
            <button
              type="button"
              data-path={file.path}
              aria-current={active ? "true" : undefined}
              title={file.from ? `${file.from} → ${file.path}` : file.path}
              onClick={() => choose(file.path)}
              className={`flex h-7 w-full min-w-0 items-center gap-2 rounded-row px-2 text-left text-[13px] outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--vx-focus)] ${active ? "bg-selection text-fg" : "text-fg hover:bg-hover"}`}
            >
              {viewed[fileKey(file.path)] ? <CheckSquare size={14} aria-label="Viewed" className="shrink-0 text-success" /> :
                <FileCode size={14} aria-hidden className="shrink-0 text-fg-tertiary" />}
              <span className="min-w-0 max-w-[60%] shrink-0 truncate">{name}</span>
              <code className="min-w-6 flex-1 truncate font-mono text-[11px] text-fg-tertiary">{folder.replace(/\/$/, "")}</code>
              {!!findingsByFile[file.path] && (
                <span className="flex shrink-0 items-center gap-0.5 font-mono text-[11px] text-agent tabular-nums" title={`${findingsByFile[file.path]} review ${findingsByFile[file.path] === 1 ? "finding" : "findings"}`}>
                  <Bot size={12} aria-hidden />{findingsByFile[file.path]}
                  <span className="sr-only">{findingsByFile[file.path] === 1 ? "review finding" : "review findings"}</span>
                </span>
              )}
              <LineCounts added={file.added} removed={file.removed} />
              <Letter letter={letter} word={word} change={file.change} />
            </button>
          </li>
        );
      })}
      {empty && <li className="flex min-h-7 items-center px-2 text-xs text-fg-tertiary">{noFilesWords({ working, turn: !!turn, unread: unread && !comparing ? written?.length : 0 })}</li>}
    </ul>
  );
  const body = <>
    {shown?.text && hunks.length > 0 && (
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-hairline px-2 py-1 text-xs">
        <Segmented label="Diff layout" value={split ? "split" : "unified"} options={[
          { value: "unified", label: "Unified" }, { value: "split", label: "Split" },
        ]} onChange={value => {
          setSplit(value === "split");
          try { localStorage.setItem(preference, value); } catch { /* The choice still applies in this panel. */ }
        }} />
        <button type="button" aria-pressed={ignoreSpace} title="Ignore whitespace"
          className={`${ICON_BUTTON} aria-pressed:bg-selection aria-pressed:text-accent`} aria-label="Ignore whitespace"
          onClick={() => setIgnoreSpace(!ignoreSpace)}><Pilcrow size={15} /></button>
        {authorship.offered && <button type="button" aria-pressed={authorship.on} title="Who wrote each line" aria-label="Who wrote each line"
          className={`${ICON_BUTTON} aria-pressed:bg-selection aria-pressed:text-accent`} onClick={authorship.toggle}><PenLine size={15} /></button>}
        <button type="button" aria-pressed={collapsed} className="flex items-center gap-1 rounded-control px-1 py-1 text-fg-secondary hover:bg-hover aria-pressed:text-success"
          onClick={() => setViewed(all => {
            const next = { ...all };
            if (collapsed) delete next[key];
            else next[key] = shown.text!;
            return next;
          })}>
          {collapsed ? <CheckSquare size={14} /> : <Square size={14} />} Viewed
        </button>
        {open && thread && !thread.cloud && selected && <button type="button" className="text-fg-secondary hover:text-fg" onClick={() => laneView.quickEdit(thread.id, selected)}>Quick edit</button>}
        {ask && !collapsed && <button type="button" className="text-fg-secondary hover:text-fg" onClick={() => ask(null)}>Revert file</button>}
        <div className="ml-auto flex">
          {([-1, 1] as const).map(step => {
            const label = step === 1 ? "Next change" : "Previous change";
            return <button key={step} className={ICON_BUTTON} aria-label={label}
              title={`${label} (${shortcutText(step === 1 ? "changeNext" : "changePrevious")})`}
              onMouseDown={event => event.preventDefault()} onClick={() => jump(step)}>
              {step === 1 ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
            </button>;
          })}
        </div>
      </div>
    )}
    {confirmation?.key === key && confirmation.diff === shown?.text && (ask || busy) &&
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2 text-xs">
        <span>Revert {confirmation.hunk === null ? "this file" : `hunk ${confirmation.hunk + 1}`} in {lane?.name}’s copy? {follows ? "It won’t be published." : "Publishing will wait for the agent to update the file."}</span>
        <Button size="sm" variant="plain" disabled={busy} onClick={() => setConfirmation(undefined)}>Cancel</Button>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void revert()}>Revert</Button>
      </div>}
    {result?.key === key && <div role="status" className={`flex items-center gap-2 px-3 py-1 text-xs ${result.error ? "text-warning" : "text-fg-secondary"}`}>
      {result.message}
      {result.error && <Button size="sm" variant="plain" onClick={() => { setResult(undefined); setRefresh(value => value + 1); }}>Refresh</Button>}
    </div>}
    {page && <PagePreview key={`${thread!.id}:${selected}`} thread={thread!.id} path={selected!} />}
    <div ref={scroll} className="selectable min-h-0 flex-1 overflow-auto font-mono text-[length:var(--vx-code-size,12px)] leading-[1.6]">
      {picture && <PictureDiff thread={thread!.id} path={selected!} revision={`${revision}:${refresh}`} />}
      {shown?.reason && !picture && <p className="px-4 py-2 font-sans text-fg-secondary">{(cloud ? OMITTED_WORDS[shown.reason] : REASON_WORD[shown.reason]) ?? shown.reason}</p>}
      {shown && !shown.reason && !hunks.length && !picture && <p className="px-5 py-2 font-sans text-fg-secondary">No text changes to show.</p>}
      {collapsed && <button className="w-full py-3 font-sans text-fg-secondary hover:bg-hover"
        onClick={() => setViewed(all => { const next = { ...all }; delete next[key]; return next; })}>Show viewed file</button>}
      {!collapsed && edits.length > 0 && !remaining.length && <p className="px-3 py-2 font-sans text-fg-secondary">No changes left in this file.</p>}
      {/* A file with no lines to show (a picture, a binary, too large) still shows what was said about it. */}
      {!collapsed && shown && selected && !remaining.length && placeNotes(own.notes, selected, []).map(({ note, at }) => <OwnNote key={note.id} note={note} at={at} resolve={own.resolve} />)}
      {!collapsed && selected && remaining.length > 0 && (
        <DiffLines key={key} path={selected} hunks={remaining} lane={lane} own={own} remarks={remarks}
          split={split} ignoreSpace={ignoreSpace} revert={ask} drafts={drafts[commentThread ?? ""] ?? []} review={reviewFindings} steps={remaining.length === hunks.length ? lineSteps : undefined} authors={authorship.authors}
          add={draft => commentThread && setDrafts(all => ({ ...all, [commentThread]: [...(all[commentThread] ?? []), draft] }))} />
      )}
    </div>
    {batches}
  </>;

  if (open) {
    if (!selected) {
      return (
        <aside onKeyDown={changeKey} aria-label="Diff" className="flex min-h-0 min-w-0 flex-1 flex-col">
          {head}
          {scopeRow}
          {reviewBar(false)}
          {notes}
          {/* The list's own head: what it holds, how many, and their lines in all. */}
          {list && files.length > 0 && (
            <div className="flex h-8 shrink-0 items-center gap-2 px-3 text-xs">
              <h3 className="font-medium text-fg-secondary">Changed files</h3>
              <span className="font-mono text-[11px] text-fg-tertiary tabular-nums">{files.length}</span>
              {live && !unread && <span className="text-fg-tertiary" title="The agent is still working. This follows its edits.">so far</span>}
              {totals && <span className="ml-auto"><LineCounts added={totals.added} removed={totals.removed} /></span>}
            </div>
          )}
          {rows}
          {batches}
        </aside>
      );
    }
    const file = files.find((candidate) => candidate.path === selected);
    const previous = nextFile(files, selected, -1);
    const following = nextFile(files, selected, 1);
    const [folder, name] = splitPath(selected);
    return (
      <aside onKeyDown={changeKey} aria-label="Diff" className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* The open file's head: Back to the list, the path (folder muted, name in ink), its
            counts and letter, then the previous and next file. */}
        <div className="flex h-9 shrink-0 items-center gap-1 border-b border-hairline bg-surface-chrome pr-1.5 pl-1 text-xs">
          <button ref={back} type="button" className={ICON_BUTTON} aria-label="Back to the changed files" title="Back to the changed files"
            onClick={() => { setReturnTo(selected); open.choose(null); }}>
            <ChevronLeft size={15} aria-hidden />
          </button>
          <code className="selectable min-w-0 flex-1 truncate font-mono text-[11px]" title={selected}>
            <span className="text-fg-tertiary">{folder}</span><span className="text-fg">{name}</span>
          </code>
          {file && <span className="ml-1 flex shrink-0 items-center gap-2"><LineCounts added={file.added} removed={file.removed} /><Letter {...changeLetter(file.change)} change={file.change} /></span>}
          {files.length > 1 && <>
            <span aria-hidden="true" className="mx-1 h-4 w-px bg-hairline" />
            {/* aria-disabled, not disabled: a button that becomes the last one stays focused instead of dropping focus to the page. */}
            <button type="button" className={`${ICON_BUTTON} aria-disabled:opacity-40`} aria-disabled={!previous} aria-label="Previous file" title={previous ? `Previous file: ${previous}` : "Previous file"}
              onClick={() => previous && open.choose(previous)}>
              <ChevronUp size={15} aria-hidden />
            </button>
            <button type="button" className={`${ICON_BUTTON} aria-disabled:opacity-40`} aria-disabled={!following} aria-label="Next file" title={following ? `Next file: ${following}` : "Next file"}
              onClick={() => following && open.choose(following)}>
              <ChevronDown size={15} aria-hidden />
            </button>
          </>}
        </div>
        {scopeRow}
        {reviewBar(true)}
        {notes}
        {body}
      </aside>
    );
  }

  if (telling) {
    return (
      <aside aria-label="Diff" className="flex min-h-0 min-w-0 flex-1 flex-col">
        {scopeRow}
        {notes}
        <Walkthrough key={`${source}:${reviewTurn}`} target={story} reader={reader!} run={told} lanes={explainers} first={firstStep} />
        {batches}
      </aside>
    );
  }

  return (
    <aside onKeyDown={changeKey} aria-label="Diff" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {scopeRow}
      {reviewBar(false)}
      {notes}
      {/* One file needs no list: its head below says it all. */}
      {(files.length !== 1 || list?.truncated) && rows}
      {/* The chosen file's head: one flat chrome row over its hunks, its path (folder muted, name in ink) and counts. */}
      {selected && (() => {
        const file = files.find((candidate) => candidate.path === selected);
        const [folder, name] = splitPath(selected);
        return (
          <div className="flex h-9 shrink-0 items-center gap-2 border-y border-hairline bg-surface-chrome px-4 text-xs">
            <FileCode size={14} aria-hidden className="shrink-0 text-fg-tertiary" />
            <code className="selectable min-w-0 truncate font-mono" title={selected}>
              <span className="text-fg-tertiary">{folder}</span><span className="text-fg">{name}</span>
            </code>
            {file && <span className="ml-auto flex shrink-0 items-center gap-3">
              <LineCounts added={file.added} removed={file.removed} />
              <Letter {...changeLetter(file.change)} change={file.change} />
            </span>}
          </div>
        );
      })()}
      {body}
    </aside>
  );
}

/** What happened to a file, as one letter in mono (A, M, D, R): added in the success colour, deleted in the danger
 * colour, changed and renamed quiet. Its word is its name for screen readers and its tooltip. */
function Letter({ letter, word, change }: { letter: string; word: string; change: ChangedFile["change"] }) {
  const tone = change === "created" ? "text-success" : change === "deleted" ? "text-danger" : "text-fg-secondary";
  return (
    <span title={word} className={`w-3 shrink-0 text-center font-mono text-[11px] font-medium ${tone}`}>
      <span aria-hidden="true">{letter}</span><span className="sr-only">{word}</span>
    </span>
  );
}

/** A file's added and removed lines, in mono: the added in the success colour, the removed in the danger colour. A
 * side with nothing in it is left out ("+24", not "+24 −0"), as source control lists write it. */
function LineCounts({ added, removed }: { added: number | null; removed: number | null }) {
  const plus = added !== null && added > 0;
  const minus = removed !== null && removed > 0;
  if (!plus && !minus) return null;
  return (
    <span className="shrink-0 font-mono text-[11px] tabular-nums">
      {plus && <span className="text-success">+{added}</span>}
      {plus && minus && " "}
      {minus && <span className="text-danger">−{removed}</span>}
    </span>
  );
}
