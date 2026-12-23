import { Button, DIALOG, FIELD, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { useRef, useState } from "react";

import { TITLE_LENGTH, type Request } from "../model/request.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";

/** Rename: the person's own name for a request, only here. */
export function RenameRequest() {
  const [state] = useStore();
  const request = state.renaming ? state.requests[state.renaming] : undefined;
  return request ? <Rename key={request.id} request={request} /> : null;
}

function Rename({ request }: { request: Request }) {
  const [, store] = useStore();
  const box = useRef<HTMLFormElement>(null);
  const trap = useDialogFocus(box);
  const [name, setName] = useState(() => requestTitle(request));
  const close = () => store.askRename(null);
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <form ref={box} role="dialog" aria-modal="true" aria-labelledby="rename-title" aria-describedby="rename-body"
        onSubmit={(event) => { event.preventDefault(); store.rename(request.id, name); }}
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}
        className={`absolute top-[18vh] left-1/2 -translate-x-1/2 ${DIALOG}`}>
        <h2 id="rename-title" className={SHEET_TITLE}>Rename request</h2>
        <input autoFocus aria-label="Request name" className={`mt-4 w-full ${FIELD}`} maxLength={TITLE_LENGTH} spellCheck={false}
          value={name} onFocus={(event) => event.target.select()} onChange={(event) => setName(event.target.value)} />
        <p id="rename-body" className={`mt-2 ${SHEET_TEXT}`}>A branch or pull request it already has keeps its name. Leave this empty to use Vix Code’s title.</p>
        <div className={SHEET_ACTIONS}>
          <Button onClick={close}>Cancel</Button>
          <Button type="submit" variant="primary">Rename</Button>
        </div>
      </form>
    </div>
  );
}
