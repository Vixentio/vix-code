import { Button, StatusDot, type Tone } from "@vixentio/ui";
import { GitPullRequest } from "lucide-react";
import { useState } from "react";

import { isFailure, sources } from "../ipc.ts";
import { publishBaseHere } from "../model/engineFeatures.ts";
import type { PullPage } from "../model/pullPage.ts";
import { buildOn, orderNote, type Beside, type PullStack } from "../model/pullStack.ts";
import type { Request } from "../model/request.ts";
import { pullLanes } from "../model/shipIt.ts";
import { useStore } from "./useStore.ts";

// Pull requests that build on each other, on a published request's Review and on the pull request page: what this one
// builds on, what builds on it, which comes first, and the way on to the next request. The order is GitHub's
// (model/pullStack.ts).

export const STATE_TONES: Record<PullPage["state"], { tone: Tone; word: string }> = {
  open: { tone: "waiting", word: "Open" },
  draft: { tone: "draft", word: "Draft" },
  merged: { tone: "done", word: "Merged" },
  closed: { tone: "done", word: "Closed" },
};

/** The pull request a request's copies started from, when it did. */
export const startedFrom = (request: Request | null | undefined): number | null =>
  (request?.startPoint?.kind === "pull" ? request.startPoint.number : null);

function Row({ pull, words }: { pull: Beside; words: (number: string) => string }) {
  const [state, store] = useStore();
  const owner = Object.values(state.requests).find((request) => pullLanes(request, pull.url).length);
  return (
    <li>
      <button type="button" onClick={() => store.show({ kind: "pull", url: pull.url, request: owner?.id ?? null })}
        className="flex w-full min-w-0 items-center gap-2 rounded-row py-1 text-left text-xs text-fg-secondary hover:text-fg">
        <GitPullRequest size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
        <span className="shrink-0 text-fg">{words(`#${pull.number}`)}</span>
        <span className="min-w-0 flex-1 truncate" title={pull.title}>{pull.title}</span>
        <StatusDot {...STATE_TONES[pull.state]} className="shrink-0" />
      </button>
    </li>
  );
}

export function PullOrder({ stack }: { stack: PullStack }) {
  const note = orderNote(stack);
  return <>
    {(stack.below || stack.above.length > 0) && (
      <ul>
        {stack.below && <Row pull={stack.below} words={(number) => `Builds on ${number}`} />}
        {stack.above.map((pull) => <Row key={pull.number} pull={pull} words={(number) => `${number} builds on this`} />)}
        {stack.more > 0 && <li className="py-1 text-xs text-fg-tertiary">and {stack.more} more</li>}
      </ul>
    )}
    {note && <p className="mt-1 text-xs leading-5 text-fg-secondary wrap-anywhere">{note}</p>}
  </>;
}

/** "Start the next request on this one": the pull request is looked up again, then New request opens on its commit. */
export function StartNext({ stack, request }: { stack: PullStack; request: Request }) {
  const [state, store] = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const build = buildOn(stack);
  const project = state.projects.find((each) => each.id === request.projectId);
  // The engine starts on a pull request (`baseRefV1`) and opens the next one into its branch (`publishBaseRefV1`).
  if (!build || !project || state.engine.features?.baseRef !== "available" || !publishBaseHere(state.engine)) return null;
  if (!build.can) return <p className="mt-1 text-xs leading-5 text-fg-tertiary">{build.why}</p>;
  async function start() {
    setBusy(true);
    setError("");
    try {
      const { number, oid } = await sources.pull(project!.id, String(stack.number));
      store.startFromPull(project!.id, { number, oid }, stack.head!);
    } catch (failure) {
      setError(isFailure(failure) ? failure.message : "Couldn’t read this pull request.");
      setBusy(false);
    }
  }
  return <div className="mt-2">
    <Button size="sm" disabled={busy} onClick={() => void start()}
      title={`New request, from ${stack.head}. Its pull request goes into that branch, so it shows only the new change.`}>
      {busy ? "Checking…" : "Start the next request on this one"}
    </Button>
    {error && <p role="alert" className="mt-1 text-xs text-danger">{error}</p>}
  </div>;
}
