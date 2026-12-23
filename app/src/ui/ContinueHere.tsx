// "Continue on this Mac": a team's result, carried on in a request of the person's own (model/continueHere.ts). A published
// one starts from its pull request, which Rust checks is this folder's own repository; a cloud result without one from the
// change the cloud kept, which Rust takes and checks against its commit. Both open New request; Send there starts the agent.

import { Button } from "@vixentio/ui";
import { Laptop } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { cloudChange, isFailure, sources } from "../ipc.ts";
import { continueHere, heldLine, type Offer, type SharedResult } from "../model/continueHere.ts";
import type { ChangeCounts } from "../model/startPoint.ts";
import { THIS_HOST } from "../model/words.ts";
import { useStore } from "./useStore.ts";

/** The kept change the server offers for a request; undefined while it's read. A server that doesn't know, or doesn't
 *  answer, offers none. `again`: read once more. */
function useOffer(work: string | null, again: number): Offer | null | undefined {
  const [read, setRead] = useState<{ key: string; offer: Offer | null } | null>(null);
  const key = `${work} ${again}`;
  useEffect(() => {
    if (!work) return;
    let here = true;
    const answered = (offer: Offer | null) => { if (here) setRead({ key, offer }); };
    void cloudChange.offer(work).then(answered, () => answered(null));
    return () => { here = false; };
  }, [work, key]);
  return read?.key === key ? read.offer : undefined;
}

export function ContinueHere({ result, className = "" }: { result: SharedResult | null; className?: string }) {
  const [state, store] = useStore();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [held, setHeld] = useState<{ kept: string; counts: ChangeCounts } | null>(null);
  const [again, setAgain] = useState(0);
  const here = useRef(false);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const features = state.engine.features;
  const setup = { projects: state.projects, teamProjects: state.teamProjects, baseRef: features?.baseRef === "available", restorePatch: features?.restorePatch === "available" };
  // Asked only where a kept change could start: the folder is here and the engine takes one.
  const asks = result && !result.pull && setup.restorePatch && continueHere(result, { ...setup, offer: null }) ? result.work : null;
  const kept = useOffer(asks, again);
  const offer = continueHere(result, { ...setup, offer: kept });
  if (!offer || !result) return null;
  if (offer.kind === "note") return <p className={`text-xs leading-5 text-fg-secondary ${className}`}>{offer.line}</p>;
  const { project, words } = offer;
  const asked = offer.kind === "change" && held?.kept === offer.offer.kept ? held.counts : null;
  async function fromPull(pull: string) {
    try {
      const { number, oid } = await sources.pull(project, pull);
      // Left the page meanwhile: they stay where they went.
      if (here.current) store.continueFromPull(project, { number, oid }, words);
    } catch (failure) {
      setError(!isFailure(failure) ? "Couldn’t read this pull request."
        // Rust's own words there are about typing a number.
        : failure.reason === "invalidInput" ? "Couldn’t start from this pull request. Check that this project’s folder is on GitHub, in the pull request’s own repository."
        : failure.message);
    }
  }
  async function fromChange(work: string, offered: Offer, agreed: boolean) {
    try {
      const taken = await cloudChange.take(project, work, offered, agreed);
      if (taken.held) return setHeld({ kept: offered.kept, counts: taken.held });
      const { change, files, leftOut, flagged } = taken;
      if (here.current) store.continueFromChange(project, change, { files, leftOut, flagged }, words);
      else void cloudChange.discard(change).catch(() => undefined);
    } catch (failure) {
      setError(isFailure(failure) ? failure.message : "Couldn’t copy this result.");
      // A newer result, or none any more: what is offered is read again.
      if (isFailure(failure) && failure.reason === "change_moved_on") setAgain((count) => count + 1);
    }
  }
  async function start(agreed = false) {
    setBusy(true);
    setError("");
    if (offer!.kind === "start") await fromPull(offer!.pull);
    else if (offer!.kind === "change") await fromChange(result!.work, offer!.offer, agreed);
    setBusy(false);
  }
  if (asked) {
    return (
      <div role="group" aria-label="Files that look secret" className={`flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-fg-secondary ${className}`}>
        <p role="status" className="min-w-0 basis-full leading-5">{heldLine(asked)}</p>
        <Button disabled={busy} onClick={() => void start(true)}><Laptop aria-hidden size={14} />{busy ? "Copying…" : `Continue with ${asked.files === 1 ? "the file" : `these ${asked.files} files`}`}</Button>
        <Button variant="quiet" disabled={busy} onClick={() => { setHeld(null); setError(""); }}>Cancel</Button>
        {error && <span role="alert" className="min-w-0 text-danger">{error}</span>}
      </div>
    );
  }
  const change = offer.kind === "change";
  return (
    <div className={`flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-secondary ${className}`}>
      <Button disabled={busy} onClick={() => void start()}
        title={change ? "Opens New request with a copy that has this result’s change in it. The agent starts when you send it. This request stays as it is, and files attached to it aren’t copied."
          : "Opens New request with a copy that starts from this pull request. The agent starts when you send it. This request stays as it is, and files attached to it aren’t copied."}>
        <Laptop aria-hidden size={14} />{busy ? (change ? "Copying…" : "Checking…") : `Continue on ${THIS_HOST.inSentence}`}
      </Button>
      {error ? <span role="alert" className="min-w-0 text-danger">{error}</span>
        : words === null && <span className="min-w-0">{change ? "What was asked isn’t copied. Add what the agent needs."
          : "What was asked isn’t copied, because your team may see the new request. Add what the agent needs."}</span>}
    </div>
  );
}
