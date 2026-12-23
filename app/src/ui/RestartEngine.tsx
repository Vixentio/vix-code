import { Button, DIALOG, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { useRef } from "react";

import { attentionOf } from "../attentionLink.ts";
import { restartQuestion } from "../model/engineHealth.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { useStore } from "./useStore.ts";

/** Restart engine's confirmation while agents work on this computer: it names how many stop. */
export function RestartEngine() {
  const [state] = useStore();
  // Mounted only while asked, so the focus it gives back is the one from this opening.
  return state.restartingEngine && !state.restartingEngine.quiet ? <Confirm /> : null;
}

function Confirm() {
  const [state, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const asked = state.restartingEngine;
  if (!asked) return null;
  const agents = attentionOf(state).localAgents;
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) store.cancelRestartEngine(); }}>
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="restart-engine-title" aria-describedby="restart-engine-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); store.cancelRestartEngine(); } else trap(event); }}
        className={`absolute top-[18vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <h2 id="restart-engine-title" className={SHEET_TITLE}>Restart the engine?</h2>
        <p id="restart-engine-body" className={`mt-1.5 ${SHEET_TEXT}`}>{restartQuestion(agents)}</p>
        {asked.error && (
          <div role="alert" className="mt-4">
            <p className="text-danger">{asked.error}</p>
            <p className="mt-1 text-xs text-fg-secondary">Try once more. If it still won’t start, quit Vix Code and open it again; agents come back stopped, with their changes kept.</p>
          </div>
        )}
        <div className={SHEET_ACTIONS}>
          <Button autoFocus disabled={asked.busy} onClick={() => store.cancelRestartEngine()}>Cancel</Button>
          <Button variant="primary" disabled={asked.busy} onClick={() => void store.restartEngine()}>
            {asked.busy ? "Restarting…" : agents === 1 ? "Stop the agent and restart" : agents > 1 ? `Stop ${agents} agents and restart` : "Restart engine"}
          </Button>
        </div>
      </div>
    </div>
  );
}
