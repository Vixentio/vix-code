// Development only: browser tabs in the window's strip (BrowserPage.tsx), on any preview, answering as Rust would
// (src-tauri/src/browser_tabs.rs):
//   &web=empty            a new tab: the address and the dev servers running now (with ?preview=environment&state=running)
//   &places=1             bookmarks and pages visited lately on the new tab
//   &web=page             a page open
//   &web=linked           a link of that page opened a tab after it
//   &web=menu             the arrow beside + open over the page, which gives its place to its picture
//   &web=refused          a typed file: address refused
// The page itself is the system's: a drawing stands in for it, over everything the window draws as the real one is.

import { emit } from "@tauri-apps/api/event";

import type { PageArea } from "../model/browser.ts";
import type { Store } from "../store.ts";
import { laneFor, lanes, tab } from "./browser.ts";

/** What the page looks like: the picture the window gets of it, and what stands where the system draws it. */
let drawing: string | null = null;
function drawPage(): string {
  if (drawing) return drawing;
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [1400, 1000];
  const pen = canvas.getContext("2d")!;
  const box = (color: string, x: number, y: number, width: number, height: number) => {
    pen.fillStyle = color;
    pen.fillRect(x, y, width, height);
  };
  const words = (text: string, x: number, y: number, font: string, color = "#1f2937") => {
    pen.font = `${font} -apple-system, sans-serif`;
    pen.fillStyle = color;
    pen.fillText(text, x, y);
  };
  box("#ffffff", 0, 0, 1400, 1000);
  box("#0f766e", 0, 0, 1400, 64);
  words("Acme admin", 32, 41, "600 22px", "#ffffff");
  words("Refunds", 32, 124, "600 30px");
  words("Stand-in for the page (preview only)", 32, 156, "16px", "#6b7280");
  ["Ada Lovelace", "Grace Hopper", "Alan Turing", "Katherine Johnson"].forEach((name, row) => {
    box(row % 2 ? "#ffffff" : "#f3f4f6", 32, 190 + row * 56, 1336, 56);
    words(name, 52, 225 + row * 56, "17px");
    words(`$${129 + row * 41}.00`, 520, 225 + row * 56, "17px");
  });
  drawing = canvas.toDataURL("image/jpeg", 0.9);
  return drawing;
}

let standIn: HTMLElement | null = null;
function place(area: PageArea | null) {
  if (!standIn) {
    standIn = document.createElement("div");
    document.body.append(standIn);
  }
  const share = (value: number) => `${value * 100}%`;
  Object.assign(standIn.style, area ? {
    display: "block", position: "fixed", zIndex: "2147483647", pointerEvents: "none", backgroundImage: `url(${drawPage()})`, backgroundSize: "cover",
    left: share(area.x), top: share(area.y), width: share(area.width), height: share(area.height),
  } : { display: "none" });
}

/** Rust's answers to a browser tab's commands; undefined for any other command. */
export function previewBrowserTabCommand(command: string, args: Record<string, unknown>): unknown {
  if (!command.startsWith("browser_page_")) return undefined;
  const thread = String(args.thread ?? "");
  if (command === "browser_page_picture") return drawPage();
  if (command === "browser_page_place") place(args.area as PageArea | null);
  if (command === "browser_page_pop_out") {
    const lane = lanes.get(thread);
    const tabs = (lane?.tabs as { id: number }[] | undefined)?.map((item) => (args.tab === undefined || item.id === args.tab ? { ...item, window: true } : item));
    if (tabs) {
      lanes.set(thread, { ...lane, tabs });
      void emit("browser://state", { thread, lane: { ...lane, tabs } });
    }
  }
  if (command !== "browser_page_open") return null;
  const address = String(args.address);
  if (address.startsWith("file:")) throw { reason: "browserAddressRefused", message: "Vix Code's browser opens web addresses (http or https) only." };
  const lane = { ...laneFor(thread), tabs: [tab(1, address, "Refunds · Acme admin")], active: 1 };
  lanes.set(thread, lane);
  return lane;
}

const pause = (ms: number) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** `&web=`: a browser tab of the strip, through the same actions the strip and Rust use. */
export async function playBrowserTabs(store: Store) {
  const scene = new URLSearchParams(location.search).get("web");
  if (!scene) return;
  await pause(900);
  if (new URLSearchParams(location.search).has("places")) {
    store.browser.bookmark("https://github.com/acme/web/pulls", "Pull requests · acme/web");
    store.browser.bookmark("https://linear.app/acme/team/web/active", "Web › Active issues");
    store.browser.bookmark("https://staging.acme.test/refunds", "Refunds · Acme staging");
  }
  store.browser.newPage();
  const { view } = store.get();
  if (scene === "empty" || view.kind !== "browser") return;
  await store.browser.goPage(view.id, scene === "refused" ? "file:///Users/someone/notes.txt" : "http://127.0.0.1:41000/refunds");
  if (scene === "linked") {
    const thread = "70000000-0000-4000-a000-0000000000bb";
    const lane = { ...laneFor(thread), tabs: [tab(1, "http://127.0.0.1:41000/refunds/129", "Refund 129 · Acme admin", { canBack: false })], active: 1 };
    lanes.set(thread, lane);
    void emit("browser://state", { thread, lane });
    void emit("browser://tab", { thread, from: view.id });
  }
  if (scene === "menu") {
    await pause(600);
    const menu = document.querySelector('summary[aria-label="New tab"]')?.parentElement as HTMLDetailsElement | null;
    if (menu) menu.open = true;
  }
}
