// The Keyboard shortcuts sheet (`?`, the palette, Help › Keyboard Shortcuts): every key the registry has, by where it
// works. It reads only shortcuts.ts, so it can't list a key that doesn't exist.

import { useWindow } from "@vixentio/ui/window";
import { SCRIM, SHEET, SHEET_TITLE } from "@vixentio/ui";
import { X } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";

import { matchesShortcut, SCOPE_LABELS, shortcutBinding, shortcutLabel, shortcutsOf, type ShortcutId, type ShortcutScope } from "./shortcuts.ts";
import { useComfort } from "../comfortStore.ts";
import { laneFeature } from "../model/engineFeatures.ts";
import { useStore } from "./useStore.ts";

const COLUMNS: readonly (readonly ShortcutScope[])[] = [["app", "lanes"], ["terminal", "needsYou", "composer", "diff", "grid"]];

function Keys({ id }: { id: ShortcutId }) {
  const { keys, after } = shortcutBinding(id);
  if (after) {
    return <span className="flex shrink-0 items-center gap-1.5 text-xs text-fg-tertiary"><kbd>{keys[0]}</kbd>then<kbd>{keys[1]}</kbd></span>;
  }
  return <span className="flex shrink-0 items-center gap-1">{keys.map((key, index) => <kbd key={index}>{key}</kbd>)}</span>;
}

export function ShortcutsSheet({ onClose }: { onClose: () => void }) {
  useComfort();
  const [state] = useStore();
  const engine = { pause: laneFeature(state.engine, "pause") };
  const sheet = useRef<HTMLDivElement>(null);
  const win = useWindow();
  const opener = useRef<Element | null>(null);
  if (opener.current === null) opener.current = win.document?.activeElement ?? null;

  useEffect(() => { sheet.current?.focus(); }, []);

  function close() {
    onClose();
    const back = opener.current;
    if (back instanceof win.HTMLElement && back.isConnected) back.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" || matchesShortcut(event, "shortcuts")) {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Tab") {
      // The sheet's one control keeps focus while it's open.
      event.preventDefault();
      sheet.current?.querySelector<HTMLButtonElement>("button")?.focus();
    }
  }

  return (
    <div className={`fixed inset-0 z-50 ${SCRIM}`} onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div ref={sheet} role="dialog" aria-modal="true" aria-labelledby="shortcuts-title" tabIndex={-1} onKeyDown={onKeyDown}
        className={`absolute top-[8vh] left-1/2 flex max-h-[84vh] w-[min(880px,calc(100vw-48px))] -translate-x-1/2 flex-col overflow-hidden outline-none ${SHEET} [&_kbd]:h-5! [&_kbd]:min-w-5! [&_kbd]:border-edge! [&_kbd]:text-fg-secondary!`}>
        <header className="flex shrink-0 items-start gap-3 border-b border-hairline pt-5 pr-4 pb-4 pl-6">
          <div className="min-w-0 flex-1">
            <h2 id="shortcuts-title" className={SHEET_TITLE}>Keyboard shortcuts</h2>
            <p className="mt-0.5 text-[13px] text-fg-secondary">Letters work when you aren’t typing in a field.</p>
          </div>
          <button type="button" aria-label="Close" title="Close (Esc)" onClick={close}
            className="grid size-7 shrink-0 place-items-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg">
            <X size={15} />
          </button>
        </header>
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-x-12 overflow-auto px-6 pt-1 pb-6 md:grid-cols-2">
          {COLUMNS.map((column, index) => (
            <div key={index}>
              {column.map((scope) => (
                <section key={scope} aria-labelledby={`keys-${scope}`} className="mt-5">
                  <h3 id={`keys-${scope}`} className="mb-1 text-xs font-medium text-fg-tertiary">{SCOPE_LABELS[scope]}</h3>
                  <dl className="divide-y divide-hairline">
                    {shortcutsOf(scope).map((id) => (
                      <div key={id} className="flex min-h-9 items-center gap-4">
                        <dt className="min-w-0 flex-1 truncate" title={shortcutLabel(id, engine)}>{shortcutLabel(id, engine)}</dt>
                        <dd><Keys id={id} /></dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
