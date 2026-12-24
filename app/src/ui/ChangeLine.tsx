import { Button } from "@vixentio/ui";
import { CircleCheck, CircleX, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";

import { proof as engineProof } from "../ipc.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { serverControls } from "../model/environment.ts";
import { checksWord, oneChange } from "../model/oneChange.ts";
import { parseProof, type Proof } from "../model/proof.ts";
import { writers } from "../model/publication.ts";
import type { Request } from "../model/request.ts";
import { openDevServer } from "./Environment.tsx";
import { useAppeared } from "./motion.ts";
import { useStore } from "./useStore.ts";

/** What each agent's checks and pictures say of the finished change, read once it's finished. An engine that keeps no checks says nothing. */
export function useProofs(request: Request, finished: boolean): (Proof | null)[] {
  const [state] = useStore();
  const agents = finished && laneFeature(state.engine, "proof") ? writers(request) : [];
  const of = agents.map(({ thread, threadId }) => [threadId, thread?.task?.state, thread?.task?.added, thread?.task?.removed].join(":")).join(" ");
  const [read, setRead] = useState<{ of: string; proofs: (Proof | null)[] }>({ of: "", proofs: [] });
  useEffect(() => {
    if (!of) return;
    let now = true;
    void Promise.all(agents.map((lane) => engineProof.read(lane.threadId).then(parseProof, () => null)))
      .then((proofs) => { if (now) setRead({ of, proofs }); });
    return () => { now = false; };
  }, [of]);
  return read.of === of ? read.proofs : [];
}

/** The agents finished: their work as one change, with what's known of it, and what to do with it. Try it opens the dev
 *  server of a copy that has one. */
export function ChangeLine({ request, onReview }: { request: Request; onReview: () => void }) {
  const [{ environments }, store] = useStore();
  const change = oneChange(request);
  const checks = checksWord(useProofs(request, !!change));
  const entering = useAppeared(!!change);
  if (!change) return null;
  const servers = writers(request).map((lane) => lane.threadId).filter((thread) => environments.lanes[thread]?.configured);
  const running = servers.find((thread) => serverControls(environments.lanes[thread]!).open);
  const server = running ?? (servers.includes(request.followed ?? "") ? request.followed! : servers[0]);
  const { changes, files, added, removed } = change;
  return (
    <li className={`message flex flex-wrap items-center gap-x-3.5 gap-y-2 rounded-card border border-edge bg-surface-raised py-3 pr-3 pl-4 shadow-object ${entering ? "animate-vx-enter" : ""}`} aria-label="The finished change">
      <p className="min-w-0 flex-1 basis-48">
        <strong className="block font-semibold">{changes === 1 ? "One change" : `${changes} changes`}{files !== null && `, ${files} ${files === 1 ? "file" : "files"}`}</strong>
        <span className="flex flex-wrap items-center gap-x-2 text-xs text-fg-secondary tabular-nums">
          {(added > 0 || removed > 0) && <>
            <span className="text-success"><span className="sr-only">Lines added </span>+{added}</span>
            <span className="text-danger"><span className="sr-only">Lines removed </span>−{removed}</span>
          </>}
          {checks === "passed" && <span className="flex items-center gap-1"><CircleCheck size={12} aria-hidden />Checks passed</span>}
          {checks === "failed" && <span className="flex items-center gap-1 text-danger"><CircleX size={12} aria-hidden />A check failed</span>}
        </span>
      </p>
      {server && (
        <Button disabled={environments.lanes[server]!.busy} title={running ? "Open its dev server" : "Start its dev server and open it"}
          onClick={() => void openDevServer(store, server)}><ExternalLink size={14} aria-hidden />Try it</Button>
      )}
      <Button variant="primary" onClick={onReview}>Review</Button>
    </li>
  );
}
