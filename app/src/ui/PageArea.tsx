// Where a page of the built-in browser is drawn in this window (src-tauri/src/browser_tabs.rs): a tab of the strip's
// (BrowserPage.tsx) or one a lane's agent opened (BrowserPane.tsx). pagePlace.ts says when it steps aside.

import { Button } from "@vixentio/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { pageWait } from "../model/browser.ts";
import { followArea } from "./pagePlace.ts";
import { useStore } from "./useStore.ts";

/** In the page's place while there is none to show. */
export function PageWait({ wait, reload, children }: { wait: NonNullable<ReturnType<typeof pageWait>>; reload: () => void; children?: ReactNode }) {
  return (
    <div role="status" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-surface-content px-6 text-sm text-fg-secondary">
      {wait.line}
      {wait.reload && <Button size="sm" onClick={reload}>Reload</Button>}
      {children}
    </div>
  );
}

/** Who moves a page: the last to show it, so one that just left the screen doesn't put away what the next shows. */
const mover = new Map<string, object>();

/** Where the page is drawn, and its picture while something of the window's is over it. `tab`: a page of the lane `id`, which
 *  is drawn whole, so it may be smaller than the area; without it, the page of the strip's tab `id`, which fills it. */
export function PageArea({ id, tab, name }: { id: string; tab?: number; name: string }) {
  const [, store] = useStore();
  const area = useRef<HTMLDivElement>(null);
  const [still, setStill] = useState<string | null>(null);
  useEffect(() => {
    const element = area.current!;
    const win = element.ownerDocument.defaultView!;
    const self = {};
    const page = `${id} ${tab ?? ""}`;
    mover.set(page, self);
    return followArea(element, {
      place: async (at) => { if (mover.get(page) === self) await store.browser.placePage(id, at, tab); },
      picture: () => store.browser.pagePicture(id, tab),
      async still(picture) {
        if (picture) {
          const image = new win.Image();
          image.src = picture;
          await image.decode();
        }
        setStill(picture);
        // On screen after the next frame.
        await new Promise((resolve) => { win.requestAnimationFrame(() => win.requestAnimationFrame(resolve)); });
      },
    });
  }, [store, id, tab]);
  return (
    <div ref={area} role="group" aria-label={name} className="min-h-0 flex-1 overflow-hidden bg-surface-content">
      {still && <img src={still} alt="" draggable={false} className={`block size-full ${tab === undefined ? "object-cover object-left-top" : "object-contain object-top"}`} />}
    </div>
  );
}
