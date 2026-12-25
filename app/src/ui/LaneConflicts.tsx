import { Button } from "@vixentio/ui";
import { GitMergeConflict } from "lucide-react";

import { joinsLanesHere, laneFeature } from "../model/engineFeatures.ts";
import { making, passing } from "../model/finish.ts";
import { conflictTable, conflictWords, joinWords, laneLabel } from "../model/laneConflicts.ts";
import type { Publication } from "../model/publication.ts";
import type { Request } from "../model/request.ts";
import { MergeRow } from "./BaseSync.tsx";
import { useStore } from "./useStore.ts";

type Props = { request: Request; publication: Publication; locked: boolean };

/** Each agent of the request that has another's change in its copy (`laneConflictsV1`): the files left for it, and Undo
 *  while nothing was built on it. */
export function LaneJoins({ request, publication, locked }: Props) {
  const [state, store] = useStore();
  const { id } = request;
  const { found, busy } = state.laneConflicts[id] ?? { moved: 0 };
  const joins = publication.joins ?? found?.joins;
  if (!joins?.length || !joinsLanesHere(state.engine) || publication.status === "published") return null;
  const off = locked || (!!busy && busy.kind !== "looking");
  return (
    <section aria-label="Changes brought together" className="mt-3 flex min-w-0 flex-col gap-2 px-1">
      {joins.map((join) => {
        const mine = busy?.into === join.into ? busy.kind : null;
        const undo = () => void store.laneConflicts.undo(id, join.into);
        const again = () => void store.laneConflicts.join(id, join.into, join.from);
        return (
          <MergeRow key={join.into} words={[joinWords(request, join), "", ""]} files={join.conflicts} label="Files with conflict markers">
            {join.unfinished ? (
              <Button size="sm" variant="primary" disabled={off} onClick={join.unfinished === "join" ? again : undo}>{mine ? "Finishing…" : "Finish"}</Button>
            ) : <>
              {join.undo && <Button size="sm" variant="plain" disabled={off} onClick={undo}>{mine === "undoing" ? "Undoing…" : "Undo"}</Button>}
              {!!join.conflicts.length && (
                <Button size="sm" variant="primary" disabled={off} onClick={() => void store.laneConflicts.resolve(id, join.into, join.from)}>
                  {mine === "asking" ? "Sending…" : "Resolve with the agent"}
                </Button>
              )}
            </>}
          </MergeRow>
        );
      })}
    </section>
  );
}

const HEAD = "h-8 px-2.5 text-left align-middle text-xs font-normal text-fg-secondary";
const CELL = "border-t border-hairline px-2.5 py-1.5 align-top";

/** Under a check that found agents changed the same lines: which files and which agents, then the choice of whose copy
 *  the other one's change goes into. */
export function LaneConflictChoices({ request, locked }: Omit<Props, "publication">) {
  const [state, store] = useStore();
  const { id } = request;
  const { found, busy } = state.laneConflicts[id] ?? { moved: 0 };
  if (!found?.conflicts.length) return null;
  const off = locked || (!!busy && busy.kind !== "looking");
  const { agents, rows } = conflictTable(request, found.conflicts);
  // One more agent with everyone's work settles all of it at once; what that one left apart, only another one can.
  const settles = laneFeature(state.engine, "settles") && laneFeature(state.engine, "finishedApp");
  const settling = making(request.finish) || passing(request.finish);
  return (
    <div className="mt-3 flex min-w-0 flex-col gap-3">
      <div className="overflow-x-auto rounded-row border border-hairline" tabIndex={0} role="group" aria-label="Files more than one agent changed">
        <table className="w-full border-collapse text-xs">
          <thead><tr>
            <th scope="col" className={HEAD}>File</th>
            {agents.map((agent) => <th key={agent} scope="col" className={`${HEAD} font-medium! text-fg!`}>{laneLabel(request, agent)}</th>)}
          </tr></thead>
          <tbody>
            {rows.map(({ file, cells }) => (
              <tr key={file}>
                <th scope="row" className={`${CELL} selectable text-left font-mono font-normal break-all`}>{file}</th>
                {cells.map((cell, at) => (
                  <td key={agents[at]} className={`${CELL} whitespace-nowrap`}>
                    {cell === "same lines" ? <span className="flex items-center gap-1.5"><GitMergeConflict size={13} aria-hidden className="shrink-0" />Same lines</span>
                      : cell ? <span className="text-fg-secondary">Changed</span> : <span className="sr-only">Nothing here</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {settles && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p className="min-w-0 flex-1 basis-56 text-xs text-fg-secondary">One more agent gets everyone’s work, with the overlaps marked, and makes both sides fit.</p>
          <Button size="sm" variant="primary" disabled={off || settling} onClick={() => void store.apps.again(id)}>{settling ? "Settling…" : "Settle with one more agent"}</Button>
        </div>
      )}
      {found.conflicts.filter(({ resolvers }) => resolvers.length > 0).map((conflict) => {
        const [earlier, later] = conflict.threads;
        return (
          <div key={conflict.threads.join()} role="group" aria-label={conflictWords(request, conflict)} className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="min-w-0 flex-1 basis-56 text-xs text-fg-secondary">
              {found.conflicts.length > 1 && <span className="block font-medium text-fg">{laneLabel(request, earlier)} and {laneLabel(request, later)}</span>}
              {settles ? "Or choose" : "Choose"} the agent that resolves it. The other agent’s change goes into its copy, with both versions marked.
            </p>
            <span className="flex max-w-full flex-wrap gap-2">
              {conflict.resolvers.map((into) => (
                <Button key={into} size="sm" disabled={off} className="max-w-full"
                  onClick={() => void store.laneConflicts.join(id, into, into === earlier ? later : earlier)}>
                  {busy?.kind === "joining" && busy.into === into ? "Merging…" : <><span className="max-w-40 truncate">{laneLabel(request, into)}</span> resolves it</>}
                </Button>
              ))}
            </span>
          </div>
        );
      })}
    </div>
  );
}
