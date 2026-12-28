// A finished change as Needs you shows it, to read before opening anything: what the agents say they did, a picture of
// it where one was taken, the files, and the checks, over the change's own bar with Review.

import { Button, StateGlyph } from "@vixentio/ui";
import { lazy, Suspense, useEffect, useState } from "react";

import { proof as engineProof, threads as engineThreads } from "../ipc.ts";
import { foldsFor } from "../model/answer.ts";
import { changedFiles } from "../model/diff.ts";
import { exchangeAt, lastChange } from "../model/exchange.ts";
import { finishOf, passSays, report } from "../model/finish.ts";
import { oneList, oneOfEach, overviews, type Overview } from "../model/oneChange.ts";
import { CHECK_WORDS, checksNote, checkTone, pictureSource, shownPictures } from "../model/proof.ts";
import { cloudReviewLanes, writers } from "../model/publication.ts";
import type { Request } from "../model/request.ts";
import { checkRows } from "../model/requestProgress.ts";
import { wrapUp } from "../model/wrapUp.ts";
import { laneView } from "../terminal/laneView.ts";
import { ChangeActions, useProofs } from "./ChangeLine.tsx";
import { FilePath, LineCounts } from "./FilePath.tsx";
import { rightPanel } from "./rightPanel.ts";
import { Check } from "./RunProgress.tsx";
import { useStore } from "./useStore.ts";

const Answer = lazy(() => import("./Answer.tsx").then(({ Answer }) => ({ default: Answer })));

const FILES = 8;
const HEADING = "mb-2 text-xs font-medium text-fg-tertiary";

export function FinishedWork({ request, title, onReview }: { request: Request; title: string; onReview: () => void }) {
  const [, store] = useStore();
  // Several agents' work was put together and checked as one: that is what counts, then each one's first words.
  // What came of the last message that changed something; the files, the app and Review are of all the work.
  const view = exchangeAt(request, lastChange(request));
  const parts = wrapUp(view);
  const whole = parts && report(view);
  const finish = parts || view.lanes.length === 1 ? finishOf(view) : undefined;
  const pass = whole?.passWords ? passSays(view) : "";
  const said = parts?.filter(({ lane }) => !pass || lane !== finish?.by) ?? overviews(view);
  const files = useFiles(request);
  const proofs = useProofs(request, true);
  const [all, setAll] = useState(false);
  const checks = finish ? [] : oneOfEach(proofs);
  const verdict = finish ? checkRows(finish) : [];
  const note = proofs.flatMap((proof) => (proof?.checks.length ? checksNote(proof) ?? [] : []))[0];
  const openFile = (lane: string, path: string) => {
    laneView.setTab(lane, "Diff");
    laneView.openFile(lane, path);
    rightPanel.goTo(store, request.id, lane);
    rightPanel.open(lane);
  };
  return <>
    <h2 className="selectable text-[20px] leading-7 font-semibold tracking-[-0.01em] wrap-anywhere">{title}</h2>
    <div className="mt-6 flex flex-col gap-8">
      <section aria-label="What happened" className="flex flex-col gap-5">
        {whole && <p className="selectable whitespace-pre-line"><strong className="font-semibold">{whole.lead}</strong> {whole.words}</p>}
        {pass && <Words said={{ lane: "", name: "", text: pass }} named={false} asked={view.instruction} />}
        {said.map((each) => <Words key={each.lane} said={each} named={said.length > 1} asked={view.instruction} />)}
        {!said.length && !whole && <p className="text-fg-secondary">The agent finished without a summary. Its files are below.</p>}
      </section>
      <Pictures request={request} proofs={proofs} />
      {files.length > 0 && (
        <section aria-label="Files">
          <h3 className={HEADING}>{files.length} {files.length === 1 ? "file" : "files"} changed</h3>
          <ul className="-mx-2">
            {files.slice(0, all ? undefined : FILES).map((file) => (
              <li key={file.path}>
                <button type="button" title={`Open the changes in ${file.path}`} onClick={() => openFile(file.lane, file.path)}
                  className="flex h-8 w-full min-w-0 items-center gap-3 rounded-row px-2 text-left text-[13px] hover:bg-hover">
                  <FilePath path={file.path} className="flex-1" />
                  {(file.change === "created" || file.change === "deleted") && <span className="text-xs text-fg-tertiary">{file.change === "created" ? "New" : "Deleted"}</span>}
                  <LineCounts added={file.added} removed={file.removed} />
                </button>
              </li>
            ))}
          </ul>
          {files.length > FILES && !all && <Button size="sm" variant="plain" className="-ml-2" onClick={() => setAll(true)}>Show all {files.length}</Button>}
        </section>
      )}
      {verdict.length > 0 && (
        <section aria-label="Checks">
          <h3 className={HEADING}>Checks, on everyone’s work together</h3>
          {verdict.map((check) => <Check key={check.id} check={check} />)}
        </section>
      )}
      {checks.length > 0 && (
        <section aria-label="Checks">
          <h3 className={HEADING}>Checks{note && `, ${note.charAt(0).toLowerCase()}${note.slice(1)}`}</h3>
          <ul className="flex flex-col gap-1.5 text-[13px]">
            {checks.map((check) => (
              <li key={check.name} className="flex min-w-0 items-center gap-2">
                <StateGlyph kind={checkTone(check, check.version)} />
                <span className="min-w-0 truncate" title={check.name}>{check.name}</span>
                <span className={`ml-auto shrink-0 text-xs ${check.state === "failed" ? "text-danger" : "text-fg-tertiary"}`}>
                  {CHECK_WORDS[check.state]}{check.state === "failed" && check.failedBefore && ", as before the change"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
    <div className="sticky bottom-0 z-10 mt-8 bg-surface-content pt-3 pb-3"><ChangeActions request={request} onReview={onReview} /></div>
  </>;
}

function Words({ said, named, asked }: { said: Overview; named: boolean; asked: string }) {
  return (
    <div className="selectable">
      {named && <h3 className="mb-1 text-[13px] font-semibold">{said.name}</h3>}
      <Suspense fallback={<p className="whitespace-pre-wrap">{said.text}</p>}><Answer id={`finished:${said.lane}`} text={said.text} folds={foldsFor(asked, true)} className="md-talk" /></Suspense>
    </div>
  );
}

/** Every file the agents on this computer changed; a cloud result's are read when Review opens it. */
function useFiles(request: Request) {
  const [read, setRead] = useState<{ of: string; files: ReturnType<typeof oneList> }>({ of: "", files: [] });
  const lanes = cloudReviewLanes(request).length ? [] : writers(request);
  const of = lanes.map(({ thread, threadId }) => [threadId, thread?.task?.state, thread?.task?.added, thread?.task?.removed].join(":")).join(" ");
  useEffect(() => {
    if (!of) return;
    let now = true;
    void Promise.all(lanes.map((lane) => engineThreads.diff(lane.threadId).then((answer) => ({ lane: lane.threadId, files: changedFiles(answer).files }), () => ({ lane: lane.threadId, files: [] }))))
      .then((lists) => { if (now) setRead({ of, files: oneList(lists) }); });
    return () => { now = false; };
  }, [of]);
  return read.of === of ? read.files : [];
}

/** The newest pictures the agents took of the app as it is now, two at most. */
function Pictures({ request, proofs }: { request: Request; proofs: ReturnType<typeof useProofs> }) {
  const lanes = writers(request);
  const taken = proofs.flatMap((proof, n) => (proof && lanes[n] ? shownPictures(proof).filter(({ version }) => version === "current").map((picture) => ({ thread: lanes[n]!.threadId, picture })) : []))
    .sort((a, b) => b.picture.at - a.picture.at).slice(0, 2);
  const [sources, setSources] = useState<Record<string, string>>({});
  const of = taken.map(({ picture }) => picture.id).join(" ");
  useEffect(() => {
    let now = true;
    for (const { thread, picture } of taken) {
      void engineProof.picture(thread, picture.id).then((answer) => {
        const source = pictureSource(answer, picture.id);
        if (now && source) setSources((before) => ({ ...before, [picture.id]: source }));
      }, () => undefined);
    }
    return () => { now = false; };
  }, [of]);
  const shown = taken.filter(({ picture }) => sources[picture.id]);
  if (!shown.length) return null;
  return (
    <section aria-label="Pictures" className={`grid gap-3 ${shown.length > 1 ? "grid-cols-2" : ""}`}>
      {shown.map(({ picture }) => (
        <figure key={picture.id} className="min-w-0">
          <img src={sources[picture.id]} alt={picture.shows} width={picture.width} height={picture.height} className="max-h-80 w-full rounded-card border border-edge object-cover object-top" />
          <figcaption className="mt-1.5 truncate text-xs text-fg-tertiary" title={picture.shows}>{picture.shows}</figcaption>
        </figure>
      ))}
    </section>
  );
}
