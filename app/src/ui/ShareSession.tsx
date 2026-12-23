// Share this session… (the request's menu): the messages exactly as they will be sent, what was taken out of them, who
// will read them and how to take them back. Nothing leaves before Share; without a team, Copy and Save are all there is.

import { useWindow } from "@vixentio/ui/window";
import { Button, DIALOG, SCRIM, SHEET_ACTIONS, SHEET_TEXT, SHEET_TITLE, SwitchTrack } from "@vixentio/ui";
import { useRef } from "react";

import { localLanes, markdownOf, otherWords, removalWords } from "../model/shareSession.ts";
import { ago } from "../model/words.ts";
import type { SharedSession, ShareSheet } from "../shareStore.ts";
import { useDialogFocus } from "./dialogFocus.ts";
import { requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";

const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
const NAMED = 6;
/** "Ada, Bo and Cem"; a large team's first six and how many more. */
const nameList = (names: readonly string[]) => names.length > NAMED ? `${names.slice(0, NAMED).join(", ")} and ${names.length - NAMED} more`
  : names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]!;

export function ShareSession() {
  const [state] = useStore();
  // Mounted only while it's open, so the focus it gives back is the one from this opening.
  return state.shares.sheet ? <Sheet sheet={state.shares.sheet} /> : null;
}

function Sheet({ sheet }: { sheet: ShareSheet }) {
  const [state, store] = useStore();
  const box = useRef<HTMLDivElement>(null);
  const trap = useDialogFocus(box);
  const request = state.requests[sheet.request];
  if (!request) return null;
  const shared = state.shares.shared[sheet.request];
  const close = () => store.shares.close();
  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="share-title" aria-describedby="share-body"
        onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); close(); } else trap(event); }}
        className={`absolute top-[6vh] left-1/2 flex max-h-[88vh] -translate-x-1/2 flex-col ${DIALOG} w-[min(760px,calc(100vw-48px))]`}>
        <p className="shrink-0 truncate text-xs text-fg-tertiary">{requestTitle(request)}</p>
        <h2 id="share-title" className={`mt-1 ${SHEET_TITLE}`}>Share this session</h2>
        {shared ? <Shared shared={shared} sheet={sheet} /> : <Preview sheet={sheet} lanes={localLanes(request).length} />}
      </div>
    </div>
  );
}

/** What was shared, and Remove. A share that stopped half way can go on from its text or be removed. */
function Shared({ shared, sheet }: { shared: SharedSession; sheet: ShareSheet }) {
  const [state, store] = useStore();
  const team = state.teamProjects.find((each) => each.share === shared.share)?.teamTitle ?? sheet.to?.team ?? "the team";
  const whole = shared.sent === shared.messages;
  const goOn = !whole && sheet.text && sheet.to?.share === shared.share;
  return (
    <>
      <p id="share-body" className={`mt-1.5 ${SHEET_TEXT}`}>
        {whole ? `You shared this with ${team} ${ago(shared.at)}, as ${plural(shared.messages, "message")} in the project’s channel of its chat.`
          : `Sharing with ${team} stopped after ${shared.sent} of ${plural(shared.messages, "message")}.`}
        {" "}Removing it deletes those messages. Teammates may already have read them, and their own replies stay.
      </p>
      <Said sheet={sheet} />
      <div className={SHEET_ACTIONS}>
        <Button autoFocus disabled={!!sheet.busy} onClick={() => store.shares.close()}>Close</Button>
        <Button variant={goOn ? "quiet" : "danger"} disabled={!!sheet.busy} onClick={() => void store.shares.remove()}>
          {sheet.busy === "remove" ? "Removing…" : "Remove from the team"}
        </Button>
        {goOn && <Button variant="primary" disabled={!!sheet.busy} onClick={() => void store.shares.share()}>{sheet.busy === "share" ? "Sharing…" : "Send the rest"}</Button>}
      </div>
    </>
  );
}

function Preview({ sheet, lanes }: { sheet: ShareSheet; lanes: number }) {
  const [, store] = useStore();
  const win = useWindow();
  const { text, to, busy } = sheet;
  const removed = text ? removalWords(text.removals) : null;
  const other = text ? otherWords(text) : [];
  const copy = () => { if (text) void win.navigator.clipboard?.writeText(markdownOf(text.parts)).then(() => store.shares.copied()); };
  return (
    <>
      <p id="share-body" className={`mt-1.5 ${SHEET_TEXT}`}>
        {to ? <>Everyone in {to.team} can read it{sheet.people ? <> ({nameList(sheet.people)})</> : null}, in the {to.name} channel of the team’s chat on the web.
          {" "}You can remove it later, but teammates may already have read it.</> : sheet.why}
      </p>
      <div className="mt-4 flex flex-wrap gap-x-8 gap-y-2">
        <Choice label="Whole history" note={sheet.options.whole ? "Messages and the agent’s steps" : "Off: the request and the result"} on={sheet.options.whole}
          disabled={!!busy} choose={(whole) => void store.shares.choose({ whole })} />
        <Choice label="Code" note={sheet.codeOff ?? (sheet.options.code ? "The changed files’ lines" : "Off: no code is included")} on={sheet.options.code}
          disabled={!!busy || !!sheet.codeOff} choose={(code) => void store.shares.choose({ code })} />
      </div>
      <h3 id="share-preview" className="mt-4 text-xs text-fg-secondary">
        {text ? `What ${to ? "will be sent" : "you copy or save"}${text.parts.length > 1 ? `: ${text.parts.length} messages` : ""}` : "What will be sent"}
      </h3>
      <div role="region" aria-labelledby="share-preview" tabIndex={0} aria-busy={!text && !sheet.problem}
        className="mt-1.5 min-h-32 flex-1 overflow-y-auto rounded-panel border border-hairline bg-surface-content">
        {text ? text.parts.map((part, index) => (
          <div key={index} className={index ? "border-t border-hairline" : ""}>
            {text.parts.length > 1 && <p className="px-3 pt-2 text-[11px] text-fg-tertiary">Message {index + 1} of {text.parts.length}</p>}
            <pre className="px-3 py-2 font-sans text-[13px] leading-5 break-words whitespace-pre-wrap select-text">{part}</pre>
          </div>
        )) : sheet.problem ? <p role="alert" className="px-3 py-3 text-danger">{sheet.problem}</p>
          : <p role="status" className="px-3 py-3 text-fg-secondary">Reading the session and checking it for passwords and keys…</p>}
      </div>
      {text && (
        <div className="mt-3 max-h-32 shrink-0 overflow-y-auto text-xs text-fg-secondary" role="status" tabIndex={removed ? 0 : undefined}>
          {removed ? <p className="text-warning">{removed.count}: check the rest before you share it.</p> : <p>No passwords or keys were found. Read it once yourself before you share it.</p>}
          {removed && <ul className="mt-0.5">{removed.where.map((words, index) => <li key={index}>{words}</li>)}</ul>}
          {other.length > 0 && <p className="mt-0.5">{other.join(" · ")}.</p>}
          <p className="mt-0.5">Attached files and pictures aren’t included.{lanes > 1 ? ` All ${lanes} agents’ work is.` : ""}</p>
        </div>
      )}
      <Said sheet={sheet} />
      <div className={SHEET_ACTIONS}>
        <Button autoFocus disabled={!!busy} onClick={() => store.shares.close()}>Cancel</Button>
        <Button disabled={!!busy || !text} onClick={copy}>Copy as Markdown</Button>
        <Button disabled={!!busy || !text} onClick={() => void store.shares.saveFile()}>Save as file…</Button>
        {to && <Button variant="primary" disabled={!!busy || !text} onClick={() => void store.shares.share()}>{busy === "share" ? "Sharing…" : `Share with ${to.team}`}</Button>}
      </div>
    </>
  );
}

function Said({ sheet }: { sheet: ShareSheet }) {
  return (
    <>
      {sheet.error && <p role="alert" className="mt-3 text-danger">{sheet.error}</p>}
      {sheet.done && <p role="status" className="mt-3 text-fg-secondary">{sheet.done}</p>}
    </>
  );
}

function Choice({ label, note, on, disabled, choose }: { label: string; note: string; on: boolean; disabled: boolean; choose: (on: boolean) => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} disabled={disabled} onClick={() => choose(!on)}
      className="flex items-center gap-2.5 rounded-control text-left disabled:opacity-50">
      <SwitchTrack on={on} />
      <span><span className="block">{label}</span><span className="block text-xs text-fg-secondary">{note}</span></span>
    </button>
  );
}
