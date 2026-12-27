import { Button, ICON_TRIGGER_SM, Menu, MenuItem, OBJECT } from "@vixentio/ui";
import { Ellipsis, GitFork, History, Undo2 } from "lucide-react";
import { useEffect, useRef } from "react";

import type { RewindColumn } from "../checkpointStore.ts";
import { findTurn, keptUntil, plural, rewindLine, turnLine, turnTag } from "../model/turns.ts";
import { laneView } from "../terminal/laneView.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { FilePath } from "./FilePath.tsx";
import { useStore } from "./useStore.ts";

/** The right end of a turn's work line (Events.tsx): what its checkpoint recorded ("Turn 9 · no file changes", the time
 *  as a title) and its menu, with Rewind to here and Fork from here (design § 8.4). `filesSaid`: the line already says how many
 *  files. `numbered`: whether it says which turn it is, and that it changed nothing. */
export function TurnTag({ thread, number, column, filesSaid = false, numbered = true }: { thread: string; number: number; column: RewindColumn; filesSaid?: boolean; numbered?: boolean }) {
  const [state, store] = useStore();
  const lane = state.checkpoints[thread];
  const turn = findTurn(lane?.turns, number);
  if (!turn || !lane?.turns) return null;
  const blocked = store.checkpoints.blocker(thread, number);
  const rewoundPast = turn.state === "abandoned";
  const here = lane.turns.current === number && lane.turns.turns.some((t) => t.state === "abandoned");
  // Fork from here (engine `forkV1`): a new request from this turn's checkpoint; a team request's lanes aren't forked.
  const request = laneFeature(state.engine, "fork") ? Object.values(state.requests).find((r) => r.lanes.some((l) => l.threadId === thread)) : undefined;
  return (
    <span className="ml-auto flex min-w-0 items-center gap-2 text-xs text-fg-tertiary tabular-nums" aria-label={`Turn ${number} checkpoint`} role="group">
      {here && <span className="shrink-0 text-fg-secondary">You’re here</span>}
      {rewoundPast && <span className="shrink-0" title={keptUntil(turn.expires) ?? undefined}>Rewound</span>}
      <span className="truncate" title={turnLine(turn)}>{turnTag(turn, { files: !filesSaid || (numbered && !turn.filesChanged), number: numbered })}</span>
      <Menu className="shrink-0" label={`Turn ${number} actions`} triggerClassName={ICON_TRIGGER_SM} trigger={<Ellipsis size={14} />}
        place="below-right" width="w-60">
        <MenuItem disabled={!!blocked} onClick={() => void store.checkpoints.ask(thread, number, column)}>
          <History size={14} />
          <span className="flex flex-col">Rewind to here{blocked && <span className="text-xs">{blocked}</span>}</span>
        </MenuItem>
        <MenuItem onClick={() => {
          store.checkpoints.setScope(thread, "turn", number);
          laneView.setTab(thread, "Diff");
        }}>
          <span className="w-3.5" />Show this turn’s changes
        </MenuItem>
        {request && (
          <MenuItem disabled={!!request.localTeam} onClick={() => store.openFork(request.id, thread, number)}>
            <GitFork size={14} />
            <span className="flex flex-col">Fork from here…
              {request.localTeam && <span className="text-xs">A team request can’t be forked here: its review is the team’s.</span>}
            </span>
          </MenuItem>
        )}
      </Menu>
    </span>
  );
}

const SHOWN = 8;

function Files({ paths, total }: { paths: string[]; total: number }) {
  return (
    <ul className="selectable mt-1.5 max-h-40 overflow-auto text-[13px]">
      {paths.slice(0, SHOWN).map((path) => <li key={path} className="py-0.5"><FilePath path={path} /></li>)}
      {total > Math.min(paths.length, SHOWN) && <li className="py-0.5 text-fg-tertiary">and {total - Math.min(paths.length, SHOWN)} more</li>}
    </ul>
  );
}

/** The confirmation for Rewind to here and, after it, what happened with Undo rewind. Shown once, where it was asked
 * (Events places it with `rewindSpot`). */
export function RewindPanel({ thread, rowKey }: { thread: string; rowKey?: string }) {
  const [state, store] = useStore();
  const lane = state.checkpoints[thread];
  // It's drawn under its turn, which may be scrolled away (asked from the palette or the menu bar): bring it into view.
  const card = useRef<HTMLLIElement>(null);
  const asked = lane?.confirm?.turn;
  useEffect(() => {
    if (asked !== undefined) card.current?.scrollIntoView({ block: "nearest" });
  }, [asked]);
  if (!lane) return null;
  const { confirm, last } = lane;
  if (confirm) {
    const where = confirm.turn === 0 ? "the start" : `turn ${confirm.turn}`;
    const preview = confirm.preview;
    const blocked = store.checkpoints.blocker(thread, confirm.turn);
    return (
      <li ref={card} data-key={rowKey} className="mt-5">
        <div className={`${OBJECT} p-4`} role="dialog" aria-label={`Rewind to ${where}`}>
          <p className="title-section">Rewind to {where}?</p>
          {!preview && !confirm.error && <p className="mt-2 text-fg-secondary">Checking which files would change…</p>}
          {confirm.error && <p className="mt-2 text-danger" role="alert">{confirm.error}</p>}
          {preview && (
            preview.restoredCount ? (
              <div className="mt-2">
                <p className="text-fg-secondary">
                  {plural(preview.restoredCount, "file")} the agent changed go back to how {preview.restoredCount === 1 ? "it was" : "they were"}
                  {confirm.turn === 0 ? " before its first turn" : ` at the end of turn ${confirm.turn}`}:
                </p>
                <Files paths={preview.restored} total={preview.restoredCount} />
              </div>
            ) : <p className="mt-2 text-fg-secondary">No file needs to change: the agent’s files already match {where}.</p>
          )}
          {preview && preview.keptCount > 0 && (
            <div className="mt-3">
              <p className="text-fg-secondary">Kept as you left {preview.keptCount === 1 ? "it" : "them"}, because {preview.keptCount === 1 ? "it" : "they"} changed after the agent’s last edit:</p>
              <Files paths={preview.kept} total={preview.keptCount} />
            </div>
          )}
          {preview && <p className="mt-3 text-xs text-fg-tertiary">Later turns stay listed for 30 days, so you can rewind forward again.</p>}
          <div className="mt-3 flex gap-2">
            <Button variant="primary" disabled={!preview || !!blocked} onClick={() => void store.checkpoints.confirm(thread)}>
              <History size={13} />{lane.busy ? "Rewinding…" : "Rewind"}
            </Button>
            <Button variant="quiet" disabled={lane.busy} onClick={() => store.checkpoints.cancel(thread)}>Cancel</Button>
          </div>
        </div>
      </li>
    );
  }
  if (!last && !lane.error) return null;
  const undoBlocked = last && !last.undone ? store.checkpoints.blocker(thread, last.from) : null;
  return (
    <li data-key={rowKey} className="mt-4 text-xs" role="status">
      {last && (
        <div className="flex flex-wrap items-center gap-2">
          <History size={13} className="text-fg-secondary" />
          <span className="text-fg-secondary">{rewindLine(last.outcome)}</span>
          {!last.undone && (
            <Button variant="quiet" disabled={!!undoBlocked} title={undoBlocked ?? undefined} onClick={() => void store.checkpoints.undo(thread)}>
              <Undo2 size={13} />Undo rewind
            </Button>
          )}
        </div>
      )}
      {last && "keptCount" in last.outcome && last.outcome.keptCount > 0 && (
        <details className="mt-1.5 pl-5">
          <summary className="rounded-row py-0.5 text-fg-secondary hover:text-fg">Kept as you left {last.outcome.keptCount === 1 ? "it" : "them"}</summary>
          <Files paths={last.outcome.kept} total={last.outcome.keptCount} />
        </details>
      )}
      {lane.error && <p className="mt-1.5 text-danger" role="alert">{lane.error}</p>}
    </li>
  );
}
