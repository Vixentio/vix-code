import { useWindow } from "@vixentio/ui/window";
import { Button, DIALOG, ICON_TRIGGER_SM, Menu, MenuItem, SCRIM, StatusDot, SwitchTrack } from "@vixentio/ui";
import { Camera, ChevronDown, ChevronLeft, ChevronRight, Ellipsis, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

import { proof as engineProof, type Failure } from "../ipc.ts";
import { followUpsHere, laneFeature } from "../model/engineFeatures.ts";
import {
  CHECK_WORDS, checksNote, checkTone, parseProof, pictureSize, pictureSource, pictureVersionWords, PROOF_REQUEST, proofLine, proofSummary, shownPictures,
  type Proof, type ProofPicture,
} from "../model/proof.ts";
import { takesFollowUp } from "../model/publication.ts";
import type { Lane, Request } from "../model/request.ts";
import { canSteer, laneWorking } from "../model/steering.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { MessageTime } from "./Events.tsx";
import { useStore } from "./useStore.ts";

/** How often it's read again while the lane's agent works: a picture or an edit may come at any time. */
const WHILE_WORKING_MS = 5_000;

/**
 * Proof of a lane's change, above its files: the pictures its agent took of the lane's own app and the checks that ran,
 * each with the version it belongs to. One line until it's opened, so the change itself starts near the top; the line
 * says what failed, is stale or is missing (model/proof.ts `proofLine`). Nothing is shown for a cloud lane or an engine without `proofV1`.
 */
export function ProofSection({ request, lane }: { request: Request; lane: Lane }) {
  const [state] = useStore();
  if (!lane.thread || lane.thread.cloud || lane.cloud || lane.gone || !laneFeature(state.engine, "proof")) return null;
  return <Section key={lane.threadId} request={request} lane={lane} />;
}

function useProof(thread: string, revision: string, working: boolean) {
  const win = useWindow();
  const [read, setRead] = useState<{ proof?: Proof; error?: string }>({});
  const latest = useRef(0);
  const again = useCallback(async () => {
    const turn = ++latest.current;
    try {
      const proof = parseProof(await engineProof.read(thread));
      if (turn === latest.current) setRead(proof ? { proof } : { error: "The engine’s answer couldn’t be read." });
    } catch (error) {
      // What was read before may be of another version by now, so it doesn't stay.
      if (turn === latest.current) setRead({ error: (error as Failure).message });
    }
  }, [thread]);
  useEffect(() => {
    void again();
    return () => { latest.current += 1; };
  }, [again, revision]);
  useEffect(() => {
    // The copy may have been edited outside Vix Code while its window was behind.
    const focus = () => void again();
    win.addEventListener("focus", focus);
    const timer = working ? setInterval(focus, WHILE_WORKING_MS) : undefined;
    return () => { win.removeEventListener("focus", focus); clearInterval(timer); };
  }, [again, working, win]);
  return { ...read, again };
}

function Section({ request, lane }: { request: Request; lane: Lane }) {
  const [state, store] = useStore();
  const thread = lane.thread!;
  const working = laneWorking(thread);
  const record = state.checkpoints[lane.threadId];
  const revision = [thread.task?.state, thread.task?.files, thread.task?.added, thread.task?.removed, thread.written.length, record?.turns?.current,
    record?.reverting, state.engine?.state].join(":");
  const { proof, error, again } = useProof(lane.threadId, revision, working);
  const [open, setOpen] = useState(false);
  const [large, setLarge] = useState<string | null>(null);
  const [asked, setAsked] = useState<"idle" | "sending" | "failed">("idle");
  const [setting, setSetting] = useState<{ busy: boolean; error?: string }>({ busy: false });
  if (!proof) {
    return error ? <p role="status" className="shrink-0 border-b border-hairline px-3 py-2 text-xs text-fg-secondary">Proof can’t be shown. {error}</p> : null;
  }
  const summary = proofSummary(proof);
  const pictures = shownPictures(proof);
  const note = checksNote(proof);
  const canAsk = proof.supported && !working && canSteer(lane, takesFollowUp(request, lane, followUpsHere(state.engine)));
  async function ask() {
    setAsked("sending");
    setAsked(await store.steer(lane.threadId, PROOF_REQUEST, undefined, "app") ? "idle" : "failed");
  }
  async function setAutomatic(automatic: boolean) {
    setSetting({ busy: true });
    try {
      await engineProof.setAutomatic(thread.projectId, automatic);
      await again();
      setSetting({ busy: false });
    } catch (failure) {
      setSetting({ busy: false, error: (failure as Failure).message });
    }
  }
  return (
    <section aria-label="Proof" className="flex max-h-[52%] shrink-0 flex-col border-b border-hairline text-xs">
      <div className="flex min-h-9 shrink-0 items-center gap-1.5 py-1 pr-2 pl-3 @max-[300px]:flex-wrap">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
          className="flex h-7 shrink-0 items-center gap-1 rounded-control font-medium text-fg">
          <ChevronDown size={13} aria-hidden className={`text-fg-tertiary ${open ? "" : "-rotate-90"}`} />Proof
        </button>
        {/* In the narrowest panel the words go under the title, across the panel. */}
        <span role="status" className="min-w-0 flex-1 @max-[300px]:order-last @max-[300px]:basis-full">{open ? <StatusDot tone={summary.tone} word={summary.words} /> : <ProofLine proof={proof} />}</span>
        <span className="ml-auto flex shrink-0 items-center gap-1.5">
          {canAsk && (
            <Button size="sm" variant="quiet" className="shrink-0 @max-[460px]:px-1.5" disabled={asked === "sending"} title="Ask for proof: the agent takes pictures of this change" onClick={() => void ask()}>
              <Camera size={13} aria-hidden /><span className="@max-[460px]:sr-only">{asked === "sending" ? "Asking…" : "Ask for proof"}</span>
            </Button>
          )}
          <Menu className="shrink-0" label="Proof options" triggerClassName={ICON_TRIGGER_SM} trigger={<Ellipsis size={14} />} place="below-right" width="w-72">
            <MenuItem role="menuitemcheckbox" aria-checked={proof.automatic} disabled={setting.busy} onClick={() => void setAutomatic(!proof.automatic)}>
              <span className="flex min-w-0 flex-1 flex-col">Take proof after changes<span className="truncate text-xs text-fg-tertiary" title={thread.projectName}>In {thread.projectName}</span></span><SwitchTrack on={proof.automatic} />
            </MenuItem>
            <p className="px-2 pt-1 pb-1.5 text-xs text-fg-tertiary">Pictures stay on this computer until you share a result for your team’s review. They aren’t sent with a pull request.</p>
          </Menu>
        </span>
      </div>
      {(asked === "failed" || setting.error) && (
        <p role="alert" className="shrink-0 px-3 pb-2 text-danger">{asked === "failed" ? "Couldn’t send the request for proof." : setting.error}</p>
      )}
      {open && (
        <div className="min-h-0 overflow-y-auto pb-2">
          {!proof.supported && (
            <p className="px-3 pb-2 text-fg-secondary">Pictures need a Claude Code or Codex agent and a dev command in the project’s environment.</p>
          )}
          {pictures.length > 0 && (
            <ul className="flex gap-3 overflow-x-auto px-3 pt-0.5 pb-2">
              {pictures.map((picture) => (
                <li key={picture.id} className="w-52 shrink-0">
                  <button type="button" onClick={() => setLarge(picture.id)} aria-label={`Open larger: ${picture.shows}`} className="block w-full rounded-control text-left">
                    <span className="relative block">
                      <Picture thread={lane.threadId} picture={picture} className="h-26 w-full rounded-control border border-hairline bg-fill object-cover object-top" />
                      {picture.pair && <span className="absolute right-1.5 bottom-1.5 rounded-control border border-hairline bg-surface-raised px-1.5 py-0.5 text-[11px] text-fg">Before and after</span>}
                    </span>
                    <span className="mt-1.5 block truncate text-fg" title={picture.shows}>{picture.shows}</span>
                  </button>
                  <p className="truncate text-fg-tertiary">{pictureSize(picture)} · <MessageTime at={picture.at} /></p>
                  <p className={picture.version === "current" ? "text-fg-secondary" : "text-warning"}>
                    {pictureVersionWords(picture, proof.pictures)}
                  </p>
                </li>
              ))}
            </ul>
          )}
          <div className="flex min-h-7 flex-wrap items-center gap-x-4 gap-y-1 px-3">
            <h3 className="font-medium text-fg-secondary">Checks</h3>
            {note && <span className={proof.checks.length ? "text-warning" : "text-fg-tertiary"}>{note}</span>}
            {proof.checks.map((check, index) => (
              <span key={index} className="flex min-w-0 items-center gap-1.5">
                <code className="max-w-64 truncate font-mono text-[11px] text-fg" title={check.name}>{check.name}</code>
                <StatusDot tone={checkTone(check, proof.checksVersion)} word={CHECK_WORDS[check.state]} className="shrink-0" />
                {check.state === "failed" && check.failedBefore && <span className="shrink-0 text-fg-tertiary">also before the change</span>}
              </span>
            ))}
          </div>
        </div>
      )}
      {large && <Large thread={lane.threadId} pictures={pictures} all={proof.pictures} id={large} choose={setLarge} />}
    </section>
  );
}

/** The closed section's words. A part that doesn't fit beside the other goes under it whole, so neither is cut off. */
export function ProofLine({ proof }: { proof: Proof }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2.5">
      {proofLine(proof).map(({ tone, words }) => <StatusDot key={words} tone={tone} word={words} wordClassName="whitespace-normal!" />)}
    </span>
  );
}

/** One picture, read by its id. Drawn only as an image from a `data:` address, so nothing inside it runs or loads. */
function Picture({ thread, picture, className }: { thread: string; picture: ProofPicture; className: string }) {
  const [read, setRead] = useState<{ id: string; source: string | null } | null>(null);
  useEffect(() => {
    let current = true;
    engineProof.picture(thread, picture.id)
      .then((answer) => current && setRead({ id: picture.id, source: pictureSource(answer, picture.id) }))
      .catch(() => current && setRead({ id: picture.id, source: null }));
    return () => { current = false; };
  }, [thread, picture.id]);
  if (read?.id === picture.id && read.source) {
    return <img src={read.source} alt={picture.shows} draggable={false} className={className} onError={() => setRead({ id: picture.id, source: null })} />;
  }
  return <span className={`flex items-center justify-center text-xs text-fg-secondary ${className}`}>{read?.id === picture.id ? "This picture can’t be shown." : "Reading…"}</span>;
}

/** A picture large, or with its before picture side by side. Left and Right go through them. */
function Large({ thread, pictures, all, id, choose }: {
  thread: string; pictures: ProofPicture[]; all: ProofPicture[]; id: string; choose: (id: string | null) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const index = pictures.findIndex((picture) => picture.id === id);
  const picture = pictures[index];
  // It went while it was open: the lane or the picture was removed.
  useEffect(() => { if (!picture) choose(null); }, [picture, choose]);
  if (!picture) return null;
  const before = picture.pair ? all.find((other) => other.id === picture.pair) : undefined;
  const step = (by: 1 | -1) => { const next = pictures[index + by]; if (next) choose(next.id); };
  return (
    <div className={`fixed inset-0 z-50 flex items-center justify-center ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) choose(null); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="proof-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); choose(null); }
          else if (event.key === "ArrowLeft") step(-1);
          else if (event.key === "ArrowRight") step(1);
          else trap(event);
        }}
        className={`${DIALOG} flex max-h-[calc(100vh-48px)] w-[min(1120px,calc(100vw-48px))]! flex-col p-4!`}>
        <div className="flex min-w-0 items-center gap-1">
          <h2 id="proof-title" className="min-w-0 flex-1 truncate text-[13px] font-medium" title={picture.shows}>{picture.shows}</h2>
          {pictures.length > 1 && <>
            <span className="px-1 text-xs text-fg-tertiary tabular-nums">{index + 1} of {pictures.length}</span>
            <Button size="sm" variant="plain" aria-label="Previous picture" disabled={index === 0} onClick={() => step(-1)}><ChevronLeft size={14} /></Button>
            <Button size="sm" variant="plain" aria-label="Next picture" disabled={index === pictures.length - 1} onClick={() => step(1)}><ChevronRight size={14} /></Button>
          </>}
          <Button size="sm" variant="plain" aria-label="Close" onClick={() => choose(null)}><X size={14} /></Button>
        </div>
        <div className={`mt-3 grid min-h-0 gap-4 overflow-auto ${before ? "grid-cols-2" : "grid-cols-1"}`}>
          {[...(before ? [before] : []), picture].map((item) => (
            <figure key={item.id} className="flex min-w-0 flex-col gap-2 text-xs">
              <Picture thread={thread} picture={item} className="mx-auto min-h-32 max-h-[68vh] max-w-full rounded-control border border-hairline object-contain" />
              <figcaption className="text-center text-fg-secondary">
                {before && <span className="text-fg">{item === before ? "Before the change" : "After"} · </span>}
                {(!before || item !== before || item.version === "unknown") && (
                  <span className={item.version === "current" ? "" : "text-warning"}>{pictureVersionWords(item, all)} · </span>
                )}
                {pictureSize(item)} · <code className="font-mono text-[11px]">{item.page}</code> · <MessageTime at={item.at} />
              </figcaption>
            </figure>
          ))}
        </div>
      </div>
    </div>
  );
}
