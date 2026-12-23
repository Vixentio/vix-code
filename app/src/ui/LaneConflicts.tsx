import { Button } from "@vixentio/ui";

import { joinsLanesHere } from "../model/engineFeatures.ts";
import { conflictWords, joinWords, laneLabel } from "../model/laneConflicts.ts";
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

/** Under a check that found two agents changed the same lines: whose copy the other one's change goes into. */
export function LaneConflictChoices({ request, locked }: Omit<Props, "publication">) {
  const [state, store] = useStore();
  const { id } = request;
  const { found, busy } = state.laneConflicts[id] ?? { moved: 0 };
  if (!found?.conflicts.length) return null;
  const off = locked || (!!busy && busy.kind !== "looking");
  return (
    <div className="mt-2 flex flex-col gap-3">
      <p className="text-xs text-fg-secondary">Choose the agent that resolves it. The other agent’s change goes into its copy, with both versions marked.</p>
      {found.conflicts.map((conflict) => {
        const [earlier, later] = conflict.threads;
        return (
          <MergeRow key={conflict.threads.join()} words={[conflictWords(request, conflict), "", ""]} files={conflict.files} label="Files both changed">
            {conflict.resolvers.map((into) => (
              <Button key={into} size="sm" disabled={off} className="max-w-full"
                onClick={() => void store.laneConflicts.join(id, into, into === earlier ? later : earlier)}>
                {busy?.kind === "joining" && busy.into === into ? "Merging…" : <>Resolve in <span className="max-w-40 truncate">{laneLabel(request, into)}’s copy</span></>}
              </Button>
            ))}
          </MergeRow>
        );
      })}
    </div>
  );
}
