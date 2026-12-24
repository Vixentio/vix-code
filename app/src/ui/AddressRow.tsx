import { FIELD } from "@vixentio/ui";
import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { ArrowLeft, ArrowRight, RotateCw } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import type { BrowserTab } from "../model/browser.ts";

export const ICON = "grid size-7 shrink-0 place-items-center rounded-control text-fg-secondary hover:bg-hover hover:text-fg disabled:pointer-events-none disabled:opacity-40";

/** Back, forward, reload and the address (Enter goes there) of a page, in a lane's browser and in a browser tab. `children`
 *  end the row. */
export function AddressRow({ tab, placeholder, focused = false, go, back, forward, reload, children }: {
  tab: BrowserTab | null; placeholder: string;
  /** The caret starts in the address. */
  focused?: boolean;
  go: (address: string) => void; back: (tab: number) => void; forward: (tab: number) => void; reload: (tab: number) => void;
  children?: ReactNode;
}) {
  const [address, setAddress] = useState(tab?.url ?? "");
  const editing = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  // The field follows the page while the person isn't typing in it.
  useEffect(() => { if (!editing.current) setAddress(tab?.url ?? ""); }, [tab?.id, tab?.url]);
  useEffect(() => { if (focused) field.current?.focus(); }, [focused]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const typed = address.trim();
    if (!typed) return;
    editing.current = false;
    go(typed);
  };
  return (
    <form className="flex h-10 shrink-0 items-center gap-0.5 border-b border-hairline px-1.5" onSubmit={submit}>
      <Tooltip><button type="button" className={ICON} aria-label="Back" disabled={!tab?.canBack} onClick={() => tab && back(tab.id)}><ArrowLeft size={14} aria-hidden /></button></Tooltip>
      <Tooltip><button type="button" className={ICON} aria-label="Forward" disabled={!tab?.canForward} onClick={() => tab && forward(tab.id)}><ArrowRight size={14} aria-hidden /></button></Tooltip>
      <Tooltip><button type="button" className={ICON} aria-label="Reload" disabled={!tab} onClick={() => tab && reload(tab.id)}><RotateCw size={13} aria-hidden /></button></Tooltip>
      <input ref={field} aria-label="Address" spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder={placeholder}
        className={`${FIELD} mx-1 min-w-0 flex-1 font-mono text-xs`} value={address}
        onFocus={() => { editing.current = true; }} onBlur={() => { editing.current = false; }}
        onChange={(event) => setAddress(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Escape") { editing.current = false; setAddress(tab?.url ?? ""); } }} />
      {children}
    </form>
  );
}
