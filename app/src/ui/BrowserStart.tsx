// What a browser shows before a page is open: the web servers running on this computer, the bookmarks, and the pages
// visited lately. A browser tab and a request's browser share it. Titles are the pages' own words, shown only as text.

import { useWindow } from "@vixentio/ui";
import { Tooltip } from "@vixentio/ui/affect/tooltip-clean";
import { RotateCw, X } from "lucide-react";
import { useEffect, type ReactNode } from "react";

import { devServers } from "../model/browser.ts";
import { placeLetter, placeName, serverCards, shortAddress } from "../model/browserPlaces.ts";
import { ago, THIS_HOST } from "../model/words.ts";
import { ICON } from "./AddressRow.tsx";
import { requestTitle } from "./selectors.ts";
import { useStore } from "./useStore.ts";

const RECENT = 12;
const CARD = "flex min-w-0 items-center gap-2.5 rounded-card border border-hairline px-3 py-2.5 text-left hover:bg-hover disabled:opacity-40";

export function BrowserStart({ go, busy = false }: { go: (address: string) => void; busy?: boolean }) {
  const [state, store] = useStore();
  const win = useWindow();
  const { places, servers, reading } = state.browser;
  const own = devServers(state.environments.lanes, Object.values(state.requests)).map(({ port, request }) => ({ port, name: requestTitle(request) }));
  const cards = serverCards(servers ?? [], own);
  // What runs changes while the person is elsewhere: read when this shows and when the window comes back in front.
  useEffect(() => {
    void store.browser.readServers();
    const again = () => void store.browser.readServers();
    win.addEventListener("focus", again);
    return () => win.removeEventListener("focus", again);
  }, [store, win]);
  return (
    <div className="@container mx-auto w-full max-w-[760px]">
      <Part title={`Running on ${THIS_HOST.inSentence}`} action={
        <Tooltip><button type="button" className={ICON} aria-label="Look again" disabled={reading} onClick={() => void store.browser.readServers()}>
          <RotateCw size={12} aria-hidden className={reading ? "motion-safe:animate-spin" : ""} /></button></Tooltip>}>
        {cards.length > 0 ? (
          <ul className="grid grid-cols-1 gap-2 @md:grid-cols-2 @2xl:grid-cols-3">
            {cards.map((card) => (
              <li key={card.port} className="grid">
                <button type="button" disabled={busy} className={CARD} onClick={() => go(card.url)}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-fg">{card.name}</span>
                    <span className="block truncate text-xs text-fg-tertiary">{card.about}</span>
                  </span>
                  <span className="shrink-0 self-start pt-px font-mono text-[11px] text-fg-secondary tabular-nums">:{card.port}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : <p className="text-xs text-fg-tertiary">{servers === null ? "Looking…" : "Nothing serves a page right now. Start a dev server and it shows up here."}</p>}
      </Part>
      <Part title="Bookmarks">
        {places.bookmarks.length > 0 ? (
          <ul className="grid grid-cols-1 gap-2 @md:grid-cols-2 @2xl:grid-cols-3">
            {places.bookmarks.map((place) => (
              <li key={place.url} className="group relative grid">
                <button type="button" disabled={busy} title={place.url} className={`${CARD} pr-9`} onClick={() => go(place.url)}>
                  <span aria-hidden className="grid size-7 shrink-0 place-items-center rounded-control bg-hover text-xs font-semibold text-fg-secondary">{placeLetter(place)}</span>
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-fg">{placeName(place)}</span>
                    <span className="block truncate text-xs text-fg-tertiary">{shortAddress(place.url)}</span>
                  </span>
                </button>
                <Remove name={`Remove ${placeName(place)} from bookmarks`} remove={() => store.browser.bookmark(place.url, place.title)} />
              </li>
            ))}
          </ul>
        ) : <p className="text-xs text-fg-tertiary">Open a page and press the star beside its address to keep it here.</p>}
      </Part>
      {places.recent.length > 0 && (
        <Part title="Recently visited" action={<button type="button" className="rounded-control px-1.5 py-1 text-xs text-fg-secondary hover:bg-hover hover:text-fg" onClick={() => store.browser.forgetVisits()}>Clear</button>}>
          <ul className="-mx-2">
            {places.recent.slice(0, RECENT).map((place) => (
              <li key={place.url} className="group relative">
                <button type="button" disabled={busy} title={place.url} className="flex h-8 w-full items-center gap-3 rounded-control px-2 pr-9 text-left hover:bg-hover disabled:opacity-40" onClick={() => go(place.url)}>
                  <span className="min-w-0 shrink truncate text-fg">{placeName(place)}</span>
                  {place.title && <span className="min-w-0 flex-1 truncate text-xs text-fg-tertiary">{shortAddress(place.url)}</span>}
                  <span className="ml-auto shrink-0 text-xs text-fg-tertiary tabular-nums group-focus-within:opacity-0 group-hover:opacity-0">{ago(place.at)}</span>
                </button>
                <Remove name={`Remove ${placeName(place)} from recently visited`} remove={() => store.browser.forgetVisits(place.url)} />
              </li>
            ))}
          </ul>
        </Part>
      )}
    </div>
  );
}

function Part({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} className="mb-8">
      <div className="mb-2 flex h-7 items-center justify-between gap-2"><h2 className="font-medium text-fg">{title}</h2>{action}</div>
      {children}
    </section>
  );
}

function Remove({ name, remove }: { name: string; remove: () => void }) {
  return (
    <button type="button" aria-label={name} title="Remove" onClick={remove}
      className="absolute top-1/2 right-1.5 grid size-6 -translate-y-1/2 place-items-center rounded-control text-fg-tertiary opacity-0 group-hover:opacity-100 hover:bg-hover hover:text-fg focus-visible:opacity-100">
      <X size={12} aria-hidden />
    </button>
  );
}
