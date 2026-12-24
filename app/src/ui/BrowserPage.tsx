// A browser tab: a tab of the window's strip beside the requests and the terminals, opened from the + like a terminal. Its
// page is a web view of its own that can call nothing in Vix Code (src-tauri/src/browser_tabs.rs), drawn by the system over
// the area under the address row; pagePlace.ts says where that is and when the page steps aside. Titles and addresses are
// the page's words, shown only as text.

import { AppWindow } from "lucide-react";
import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { useEffect, useRef, useState } from "react";

import { addressPlaceholder, BROWSER_WORDS, shownTab, tabName } from "../model/browser.ts";
import { AddressRow, ICON } from "./AddressRow.tsx";
import { BrowserStart } from "./BrowserStart.tsx";
import { followArea } from "./pagePlace.ts";
import { useStore } from "./useStore.ts";

export default function BrowserPage({ id }: { id: string }) {
  const [state, store] = useStore();
  const tab = shownTab(state.browser.lanes[id]);
  const { error, busy } = state.browser.ui[id] ?? {};
  const go = (address: string) => void store.browser.goPage(id, address);
  return (
    <section aria-label="Browser tab" className="flex h-full min-h-0 flex-col">
      <AddressRow tab={tab} placeholder={addressPlaceholder(null)} focused={!tab} go={go}
        back={(page) => void store.browser.back(id, page)} forward={(page) => void store.browser.forward(id, page)} reload={(page) => void store.browser.reload(id, page)}>
        <Tooltip><button type="button" className={ICON} aria-label={BROWSER_WORDS.popOut} disabled={!tab}
          onClick={() => void store.browser.popOutPage(id)}><AppWindow size={14} aria-hidden /></button></Tooltip>
      </AddressRow>
      {error && <p role="alert" className="shrink-0 border-b border-hairline px-3 py-1.5 text-xs text-danger">{error}</p>}
      {tab ? <PageArea id={id} name={tabName(tab)} /> : (
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-8 pb-6">
          <BrowserStart go={go} busy={busy} />
        </div>
      )}
    </section>
  );
}

/** Who moves a tab's page: the last to show it, so one that just left the screen doesn't put away what the next shows. */
const mover = new Map<string, object>();

/** Where the page is drawn, and its picture while something of the window's is over it. */
function PageArea({ id, name }: { id: string; name: string }) {
  const [, store] = useStore();
  const area = useRef<HTMLDivElement>(null);
  const [still, setStill] = useState<string | null>(null);
  useEffect(() => {
    const element = area.current!;
    const win = element.ownerDocument.defaultView!;
    const self = {};
    mover.set(id, self);
    return followArea(element, {
      place: async (at) => { if (mover.get(id) === self) await store.browser.placePage(id, at); },
      picture: () => store.browser.pagePicture(id),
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
  }, [store, id]);
  return (
    <div ref={area} role="group" aria-label={name} className="min-h-0 flex-1 overflow-hidden bg-surface-content">
      {still && <img src={still} alt="" draggable={false} className="block size-full object-cover object-left-top" />}
    </div>
  );
}
