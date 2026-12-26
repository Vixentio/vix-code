import { Button, DIALOG, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { ShieldCheck, Trash2 } from "lucide-react";
import { useRef } from "react";

import { hostName } from "../model/codeHost.ts";
import { pullName } from "../model/mergeRequest.ts";
import { removalSummary } from "../model/restore.ts";
import { THIS_HOST } from "../model/words.ts";
import { siteOf } from "../model/pushOnly.ts";
import { requestTitle } from "./selectors.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { useStore } from "./useStore.ts";

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** Remove request's confirmation: what goes (the copies on this Mac and their unpublished changes) and what stays. */
export function RemoveRequest() {
  const [state] = useStore();
  // Mounted only while asked, so the focus it gives back is the one from this opening.
  return state.removing ? <Confirm /> : null;
}

function Confirm() {
  const [state, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const removing = state.removing;
  const request = removing ? state.requests[removing.id] : undefined;
  if (!removing || !request) return null;
  const { local, cloud, gone, published, running } = removalSummary(request);
  const { pullRequest, pushed } = request.publication ?? {};
  const teardown = local ? state.workspaces.runs[request.projectId]?.teardown : undefined;
  const stays = [
    "your project folder and its git history",
    ...(published && pullRequest ? [`${pullName(pullRequest)} on ${hostName(pullRequest.url)}`] : []),
    ...(published && pushed ? [`the branch ${pushed.branch} on ${siteOf(pushed)}`] : []),
    ...(cloud ? [`the cloud ${cloud === 1 ? "run" : "runs"} and the team’s copy of the request`] : []),
    ...(state.shares.shared[request.id] ? ["the session you shared with the team (remove it there first if it should go)"] : []),
    ...(request.localTeam?.status === "shared" ? [`what ${request.localTeam.teamTitle} already sees`] : []),
  ];
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) store.cancelRemove(); }}>
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="remove-title" aria-describedby="remove-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); store.cancelRemove(); } else trap(event); }}
        className={`absolute top-[18vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <p className="truncate text-xs text-fg-tertiary">{requestTitle(request)}</p>
        <h2 id="remove-title" className={`mt-1 ${SHEET_TITLE}`}>Remove this request?</h2>
        <div id="remove-body" className="mt-5 space-y-4">
          <div className="flex gap-3">
            <Trash2 size={15} className="mt-0.5 shrink-0 text-fg-tertiary" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">Deleted from {THIS_HOST.inSentence}</p>
              <p className={`mt-0.5 ${SHEET_TEXT}`}>
                {local
                  ? `The ${local === 1 ? "agent’s copy" : `${plural(local, "agent’s copy", "agents’ copies")}`} of the project, with ${local === 1 ? "its" : "their"} changes that weren’t published, ${local === 1 ? "its" : "their"} checkpoints and the chat.`
                  : "The request’s chat and plan."}
                {teardown && <> The project’s teardown command runs in {local === 1 ? "it" : "each"} before it goes: <code className="font-mono text-[11px]">{teardown}</code></>}
                {gone ? ` ${plural(gone, "agent’s copy was", "agents’ copies were")} already gone from ${THIS_HOST.inSentence}.` : ""}
              </p>
            </div>
          </div>
          <div className="flex gap-3">
            <ShieldCheck size={15} className="mt-0.5 shrink-0 text-fg-tertiary" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">Not deleted</p>
              <p className={`mt-0.5 ${SHEET_TEXT}`}>{stays.join(", ").replace(/^./, (c) => c.toUpperCase())}.</p>
            </div>
          </div>
        </div>
        {running.length > 0 && <p role="status" className="mt-4 text-warning">Stop {running.join(", ")} first: an agent is still working.</p>}
        {removing.error && <p role="alert" className="mt-4 text-danger">{removing.error}</p>}
        <div className={SHEET_ACTIONS}>
          <Button autoFocus disabled={removing.busy} onClick={() => store.cancelRemove()}>Cancel</Button>
          <Button variant="danger" disabled={removing.busy || running.length > 0} onClick={() => void store.confirmRemove()}>
            {removing.busy ? "Removing…" : "Remove request"}
          </Button>
        </div>
      </div>
    </div>
  );
}
