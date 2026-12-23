import { Button, DIALOG, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { FolderCheck, Trash2 } from "lucide-react";
import { useRef, useState } from "react";

import type { Project } from "../ipc.ts";
import { shownFolder } from "../model/terminalTabs.ts";
import { THIS_HOST } from "../model/words.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { useStore } from "./useStore.ts";

/** Settings › Projects › Remove…: the folder isn't touched, and what Vix Code forgets with it (store.ts › removeProject,
 *  and commands.rs › projects_remove). Cancel has the focus. */
export function RemoveProject({ project, close }: { project: Project; close: () => void }) {
  const [, store] = useStore();
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const cancel = () => { if (!busy) close(); };
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) cancel(); }}>
      <div ref={box} role="alertdialog" aria-modal="true" aria-labelledby="remove-project-title" aria-describedby="remove-project-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); cancel(); } else trap(event); }}
        className={`absolute top-[18vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <h2 id="remove-project-title" className={`wrap-anywhere ${SHEET_TITLE}`}>Remove {project.name} from Vix Code?</h2>
        <div id="remove-project-body" className="mt-5 space-y-4">
          <div className="flex gap-3">
            <FolderCheck size={15} className="mt-0.5 shrink-0 text-fg-tertiary" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">The folder isn’t touched</p>
              <p className="selectable mt-0.5 font-mono text-[11px] wrap-anywhere text-fg-secondary">{shownFolder(project.root)}</p>
            </div>
          </div>
          <div className="flex gap-3">
            <Trash2 size={15} className="mt-0.5 shrink-0 text-fg-tertiary" aria-hidden />
            <div className="min-w-0">
              <p className="font-medium">Forgotten on {THIS_HOST.inSentence}</p>
              <p className={`mt-0.5 ${SHEET_TEXT}`}>
                Your variables for it, with their values, its drafts and review notes, and its own settings. This can’t be undone. Its dev servers stop, and a bot that reads it loses the folder.
              </p>
            </div>
          </div>
        </div>
        <div className={SHEET_ACTIONS}>
          <Button autoFocus disabled={busy} onClick={cancel}>Cancel</Button>
          <Button variant="danger" disabled={busy} onClick={async () => { setBusy(true); await store.removeProject(project.id); close(); }}>
            {busy ? "Removing…" : "Remove project"}
          </Button>
        </div>
      </div>
    </div>
  );
}
