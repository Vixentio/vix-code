// "Share this page with the team…" (Preview page's bar): the page exactly as it will be shared, who will see it, what
// won't show, and anything in it that looks like a password. Nothing leaves before Share.

import { Button, DIALOG, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE } from "@vixentio/ui";
import { useRef } from "react";

import { PAGE_BYTES } from "../model/pageHtml.ts";
import { TITLE_MAX } from "../model/teamPages.ts";
import type { PageSheet } from "../teamPageStore.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { useStore } from "./useStore.ts";

export function SharePage() {
  const [state] = useStore();
  return state.teamPages.sheet ? <Sheet sheet={state.teamPages.sheet} /> : null;
}

function Sheet({ sheet }: { sheet: PageSheet }) {
  const [, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const { html, to, before, secrets, busy, shared } = sheet;
  const close = () => store.teamPages.close();
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="share-page-title" aria-describedby="share-page-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}
        className={`absolute top-[6vh] left-1/2 flex max-h-[88vh] -translate-x-1/2 flex-col ${DIALOG} w-[min(760px,calc(100vw-48px))]`}>
        <p className="shrink-0 truncate text-xs text-fg-tertiary">{sheet.path}</p>
        <h2 id="share-page-title" className={`mt-1 ${SHEET_TITLE}`}>{before ? "Share a new version of this page" : "Share this page with the team"}</h2>
        {shared ? <>
          <p id="share-page-body" role="status" className={`mt-1.5 ${SHEET_TEXT}`}>
            {to?.team} can see “{shared.title}” now{shared.version > 1 ? `, at version ${shared.version}` : ""}, here in Vix Code and on the web. Their comments show on its page.
          </p>
          <div className={SHEET_ACTIONS}>
            <Button autoFocus onClick={close}>Close</Button>
            <Button variant="primary" onClick={() => { close(); store.show({ kind: "page", id: shared.id }); }}>Open its page</Button>
          </div>
        </> : <>
          <p id="share-page-body" className={`mt-1.5 ${SHEET_TEXT}`}>
            {to ? <>
              Everyone in {to.team} who can see {to.name} will be able to read it, in Vix Code and on the web. Nobody outside the team can.
              {before ? ` It takes the place of version ${before.version}; comments stay and say which version they were about.` : " You can remove it later."}
            </> : sheet.problem}
          </p>
          {to && sheet.problem && <p role="alert" className="mt-3 text-danger">{sheet.problem}</p>}
          {to && !sheet.problem && !html && <p role="status" className="mt-3 text-fg-secondary">Reading the page and checking it for passwords and keys…</p>}
          {html && <>
            <label className="mt-4 block text-xs text-fg-secondary" htmlFor="share-page-name">Name</label>
            <input id="share-page-name" value={sheet.title} maxLength={TITLE_MAX} disabled={busy} onChange={(event) => store.teamPages.rename(event.target.value)}
              className="mt-1 w-full rounded-control border border-hairline bg-surface-content px-2 py-1.5 text-[13px] text-fg outline-none focus:border-control" />
            {secrets.length > 0 && (
              <div role="alert" className="mt-3 text-xs text-danger">
                <p>This can’t be shared: it looks like it has a password or key in it. Take it out of the file, then share again. In the text below:</p>
                <ul className="mt-0.5">{secrets.map((each, index) => <li key={index}>{each}</li>)}</ul>
              </div>
            )}
            {html.missing.length > 0 && (
              <div className="mt-3 text-xs text-fg-secondary">
                <p>Teammates see the page without:</p>
                <ul className="mt-0.5">{html.missing.map((each) => <li key={each}>· {each}</li>)}</ul>
              </div>
            )}
            <div className="mt-4 flex items-center gap-3">
              <h3 id="share-page-text" className="flex-1 text-xs text-fg-secondary">Exactly what will be shared: {Math.ceil(html.bytes / 1000).toLocaleString("en")} KB of at most {PAGE_BYTES / 1000} KB</h3>
              <Button size="sm" onClick={() => void store.teamPages.preview()}>See it as a page</Button>
            </div>
            <div role="region" aria-labelledby="share-page-text" tabIndex={0} className="mt-1.5 min-h-32 flex-1 overflow-auto rounded-panel border border-hairline bg-surface-content">
              <Text html={html.html} />
            </div>
            {!secrets.length && <p className="mt-2 text-xs text-fg-secondary">No passwords or keys were found. Look it over once yourself before you share it.</p>}
          </>}
          {sheet.error && <p role="alert" className="mt-3 text-danger">{sheet.error}</p>}
          <div className={SHEET_ACTIONS}>
            <Button autoFocus disabled={busy} onClick={close}>Cancel</Button>
            {to && <Button variant="primary" disabled={busy || !html || secrets.length > 0 || !sheet.title.trim()} onClick={() => void store.teamPages.share()}>
              {busy ? "Sharing…" : `Share with ${to.team}`}
            </Button>}
          </div>
        </>}
      </div>
    </div>
  );
}

/** The page's text with its line numbers, so a finding's line can be found. A very long line is cut on screen only. */
function Text({ html }: { html: string }) {
  const lines = html.split("\n");
  const shown = lines.slice(0, 5_000);
  return (
    <pre className="selectable px-3 py-2 font-mono text-[11px] leading-[1.6]">
      {shown.map((line, index) => <div key={index}><span className="mr-3 inline-block w-10 text-right text-fg-tertiary select-none">{index + 1}</span>{line.length > 2_000 ? `${line.slice(0, 2_000)}… (${(line.length - 2_000).toLocaleString("en")} more characters)` : line}</div>)}
      {lines.length > shown.length && <p className="font-sans text-fg-secondary">{(lines.length - shown.length).toLocaleString("en")} more lines are shared too.</p>}
    </pre>
  );
}
