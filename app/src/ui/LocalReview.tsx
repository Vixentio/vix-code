import { Button } from "@vixentio/ui";
import { ImageIcon, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";

import { EMPTY_LOCAL_REVIEW, type LocalReviewState } from "../localReviewWatch.ts";
import { localReviewWords, mayWaive, REVIEW_UNREAD, reviewHolds, WAIVE_LABEL } from "../model/localReview.ts";
import type { Request } from "../model/request.ts";
import { waitingWords, type ReviewWait } from "../model/teamReview.ts";
import { useStore } from "./useStore.ts";

export type LocalReviewView = LocalReviewState & {
  /** Publish waits: for the team, or for the answer about it. */
  held: boolean;
  /** The team's rule covers this result, whatever it says now. */
  covered: boolean;
  controls: ReturnType<ReturnType<typeof useStore>[1]["watchLocalReview"]>;
};

/** The team's review of this request's result, read while Review is open. The engine holds Publish whatever this says. */
export function useLocalReview(request: Request): LocalReviewView {
  const [, store] = useStore();
  const [state, setState] = useState(EMPTY_LOCAL_REVIEW);
  const [controls, setControls] = useState<LocalReviewView["controls"]>(null);
  useEffect(() => {
    setState(EMPTY_LOCAL_REVIEW);
    const watch = store.watchLocalReview(request.id, setState);
    setControls(watch);
    return () => watch?.dispose();
  }, [store, request.id, !!request.localTeam]);
  // A finished follow-up, a merged base or a publish may have changed what the review is of.
  const status = request.publication?.status;
  useEffect(() => { void controls?.refresh(); }, [controls, status]);
  const { review } = state;
  return { ...state, controls, held: !!controls && (!review || reviewHolds(review)), covered: !!controls && review?.state !== "none" };
}

/** What Publish waits for, and what the person can do about it. Nothing while it doesn't wait. */
export function LocalReviewNote({ request, view }: { request: Request; view: LocalReviewView }) {
  const [{ team, account }, store] = useStore();
  const { review, error, held, loaded, busy, problem, controls } = view;
  const asked = review?.state === "waiting" || review?.state === "changes";
  const [wait, setWait] = useState<ReviewWait | null>(null);
  useEffect(() => {
    if (!asked) return setWait(null);
    const watch = store.watchReviewWait(request.id, setWait);
    return () => watch?.dispose();
  }, [store, request.id, asked]);
  if (!held || !loaded) return null;
  const title = request.localTeam?.teamTitle || "Your team";
  const who = asked ? waitingWords(wait, team?.work === request.id ? team.members : [], account?.userId ?? null, title) : null;
  const words = review ? localReviewWords(review, title, who) : { title: REVIEW_UNREAD, detail: error ?? "" };
  const continues = !!review && ["changes", "checks", "unfinished"].includes(review.state);
  const shares = review?.state === "notShared" && review.pictures > 0;
  return (
    <section aria-label="Team review before publishing" className="border-t border-hairline px-1 py-4 wrap-anywhere">
      <p role="status" className="flex items-start gap-2 text-[13px] text-fg">
        <ShieldCheck size={14} aria-hidden className="mt-[3px] shrink-0 text-fg-tertiary" />
        <span className="min-w-0">{words.title}</span>
      </p>
      <p className="mt-1 pl-[22px] text-xs leading-[18px] text-fg-secondary">{words.detail}</p>
      {problem && <p role="alert" className="mt-2 pl-[22px] text-xs text-danger">{problem}</p>}
      <div className="mt-3 flex flex-wrap gap-2 pl-[22px]">
        {shares && (
          <Button variant="primary" disabled={!!busy} onClick={() => void controls?.share()}>
            <Send size={13} />{busy === "share" ? "Sharing…" : "Share for review"}
          </Button>
        )}
        {review?.state === "notShared" && !review.pictures && (
          <Button variant="primary" disabled={!!busy} onClick={() => void store.askForPicture(request.id)}>
            <ImageIcon size={13} />Ask for a picture
          </Button>
        )}
        {continues && <Button variant="primary" disabled={!!busy} onClick={() => store.closeReview()}>Continue the request</Button>}
        {!review && <Button onClick={() => void controls?.refresh()}><RefreshCw size={13} />Check again</Button>}
        {review && mayWaive(review) && (
          <Button disabled={!!busy} title="Asks you to confirm first"
            onClick={() => void controls?.waive()}>{WAIVE_LABEL}</Button>
        )}
      </div>
    </section>
  );
}
