// Where a browser tab's page goes in the window, and when it steps aside. The system draws the page over the tab's area,
// above everything the window draws itself (src-tauri/src/browser_tabs.rs), so a menu, a sheet or anything else that
// comes over the area would be under it. The area is watched for that in general, by asking the window what is on top at
// points across it, and the page then gives its place to a picture of itself. No framework, for the tests.

import type { PageArea } from "../model/browser.ts";

interface Box { left: number; top: number; width: number; height: number }

/** Closer together than anything the window lays over a page is small. */
const STEP = 32;
/** The page waits this long for its picture before it steps aside without one: what's over it must show at once. */
const PICTURE_MS = 250;

/** Whether something else is on top of the area anywhere: `at` says what the window has on top at a point, and `own`
 *  whether that is the area's. */
export function covered<E>(area: Box, at: (x: number, y: number) => E | null, own: (found: E) => boolean): boolean {
  if (area.width <= 2 || area.height <= 2) return false;
  // Just inside the edges, and evenly between them.
  const along = (from: number, size: number) => {
    const count = Math.ceil((size - 2) / STEP);
    return Array.from({ length: count + 1 }, (_, index) => from + 1 + (index * (size - 2)) / count);
  };
  const across = along(area.left, area.width);
  return along(area.top, area.height).some((y) => across.some((x) => {
    const found = at(x, y);
    return found !== null && !own(found);
  }));
}

/** The area in shares of the window's page, so the page's zoom doesn't matter. */
export function shareOf(area: Box, whole: Box): PageArea {
  return { x: (area.left - whole.left) / whole.width, y: (area.top - whole.top) / whole.height, width: area.width / whole.width, height: area.height / whole.height };
}

const sameArea = (one: PageArea | null, other: PageArea | null) =>
  one === other || (!!one && !!other && one.x === other.x && one.y === other.y && one.width === other.width && one.height === other.height);

const within = <T>(work: Promise<T>, ms: number): Promise<T | null> =>
  Promise.race([work.catch(() => null), new Promise<null>((resolve) => { setTimeout(() => resolve(null), ms); })]);

export interface PlacePorts {
  /** Puts the page over the area, or aside with null. */
  place: (area: PageArea | null) => Promise<void>;
  /** What the page shows now. */
  picture: () => Promise<string | null>;
  /** Draws the picture where the page is, or takes it away; done once it's on screen. */
  still: (picture: string | null) => Promise<void>;
}

/** Moves the page to where it was last wanted, one step at a time: stepping aside, its picture is on screen before the page
 *  goes, and coming back, the page is before the picture goes. */
export function pagePlacer(ports: PlacePorts) {
  let want: PageArea | null = null;
  let placed: PageArea | null = null;
  let still = false;
  let ended = false;
  let busy = false;

  async function settle() {
    if (busy) return;
    busy = true;
    while (!sameArea(want, placed)) {
      const next = want;
      if (!next && !ended) {
        const picture = await within(ports.picture(), PICTURE_MS);
        if (want) continue;
        if (picture && !ended) {
          still = true;
          await within(ports.still(picture), PICTURE_MS);
        }
      }
      // A page that couldn't be moved is tried again at the next change.
      await ports.place(next).catch(() => undefined);
      placed = next;
      if (next && still && !ended) {
        still = false;
        await ports.still(null);
      }
    }
    busy = false;
  }

  return {
    /** Over this area, or aside while null. */
    set(area: PageArea | null) {
      if (ended) return;
      want = area;
      void settle();
    },
    /** The tab isn't on screen any more: the page goes at once. */
    end() {
      want = null;
      ended = true;
      void settle();
    },
  };
}

/** Keeps the page over `area` for as long as nothing else is. The answer stops it, and puts the page away. */
export function followArea(area: HTMLElement, ports: PlacePorts): () => void {
  const page = area.ownerDocument;
  const win = page.defaultView!;
  const root = page.getElementById("root") ?? page.documentElement;
  const placer = pagePlacer(ports);
  let frame = 0;
  let timer = 0;
  const look = () => {
    win.cancelAnimationFrame(frame);
    win.clearTimeout(timer);
    frame = timer = 0;
    const box = area.getBoundingClientRect();
    const whole = root.getBoundingClientRect();
    if (!whole.width || !whole.height) return;
    // Points are asked for in the window's own pixels, whichever ones the boxes are in while the page is zoomed.
    const zoom = win.innerWidth / whole.width;
    const over = covered(box, (x, y) => page.elementFromPoint(x * zoom, y * zoom), (found) => area.contains(found));
    placer.set(over || !box.width || !box.height ? null : shareOf(box, whole));
  };
  // A window that's covered or minimized gets no frames: what opens in it then must not be under the page when it shows.
  const soon = () => {
    if (page.hidden) timer ||= win.setTimeout(look);
    else frame ||= win.requestAnimationFrame(look);
  };
  const changes = new win.MutationObserver(soon);
  changes.observe(page.documentElement, { subtree: true, childList: true, attributes: true });
  const sizes = new win.ResizeObserver(soon);
  sizes.observe(area);
  sizes.observe(root);
  // A popover shows without a change to the document.
  page.addEventListener("toggle", soon, true);
  look();
  return () => {
    win.cancelAnimationFrame(frame);
    win.clearTimeout(timer);
    changes.disconnect();
    sizes.disconnect();
    page.removeEventListener("toggle", soon, true);
    placer.end();
  };
}
