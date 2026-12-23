// Development only: a lane's preview window over `?preview=environment&state=running` (the followed lane's dev server
// running), answering the preview window's commands as Rust would (src-tauri/src/preview_window.rs):
//   &window=open        the window open: Reload · Pick an element · Close
//   &window=picking     picking: the row says to click an element in the window, Esc cancels
//   &window=picked      design mode: three elements picked, each with its picture (but one off screen), its component
//                       and source line, two with notes, under the lane's composer
//   &window=full        four picked: Pick an element is off and says why
//   &window=cancelled   the last pick cancelled; &window=navigated, the page changed while picking
//   &window=nopick      open on a macOS without WebKit's content worlds: Pick is off and says why
//   &window=unsupported a computer without the preview window (Windows): the row says Open preview uses the browser
//   &window=refused     Open refused (the address rule), said plainly
// Without &state=running the row says to start the dev server. Nothing here reaches past the preview.

import { emit } from "@tauri-apps/api/event";

import type { Store } from "../store.ts";

const params = () => new URLSearchParams(location.search);
const mode = () => params().get("window");

const shot = (n: number, tag: string) => ({
  draft: `6f1c8a2e-1d2b-4c3d-8e4f-5a6b7c8d9e0${n}`, id: `element-${tag}-0a1b2c3${n}.png`, name: `element-${tag}.png`, size: 18_204 + n * 977, kind: "image",
});

/** What Rust answers for each pick in turn: an element, its styles, its component and source, its picture. */
const PICKS = [
  {
    outcome: "picked",
    element: {
      tag: "button", classes: ["refund-submit", "primary"], role: "button", name: "Issue refund", text: "Issue refund",
      box: { x: 912, y: 604, width: 128, height: 32, viewportWidth: 1280, viewportHeight: 800 },
      path: ["main#refunds", "form.refund-form", "footer.actions", "button.refund-submit"],
      attributes: [],
      styles: [
        { name: "display", value: "inline-flex" }, { name: "padding", value: "6px 14px" }, { name: "font-size", value: "13px" },
        { name: "font-weight", value: "500" }, { name: "color", value: "rgb(255, 255, 255)" }, { name: "background-color", value: "rgb(220, 38, 38)" },
        { name: "border-radius", value: "6px" },
      ],
      component: { name: "SubmitButton", owners: ["RefundForm", "RefundPage"], source: { path: "src/refunds/RefundForm.tsx", line: 142, column: 9, approximate: false } },
    },
    shot: shot(1, "button"),
  },
  {
    outcome: "picked",
    element: {
      tag: "h2", classes: ["section-title"], text: "Refund details",
      box: { x: 48, y: 120, width: 420, height: 28, viewportWidth: 1280, viewportHeight: 800 },
      path: ["main#refunds", "section.details", "h2.section-title"], attributes: [],
      styles: [{ name: "font-family", value: "Inter, system-ui, sans-serif" }, { name: "font-size", value: "18px" }, { name: "font-weight", value: "600" }],
      component: { name: "SectionHeader", owners: ["RefundDetails"], source: { path: "src/components/SectionHeader.tsx", line: 18, approximate: true } },
    },
    shot: shot(2, "h2"),
  },
  {
    outcome: "picked",
    element: {
      tag: "div", classes: ["summary-card"], text: "Order 4821 · 3 items · $129.00",
      box: { x: 880, y: 960, width: 360, height: 180, viewportWidth: 1280, viewportHeight: 800 },
      path: ["main#refunds", "aside", "div.summary-card"], attributes: [],
      styles: [{ name: "display", value: "grid" }, { name: "gap", value: "12px" }, { name: "padding", value: "16px" }],
      component: { name: "OrderSummary", owners: ["RefundPage"] },
    },
  },
  {
    outcome: "picked",
    element: { tag: "a", classes: ["help-link"], text: "How refunds work", path: ["footer", "a.help-link"], attributes: [], styles: [] },
  },
];
const NOTES = ["Use the danger style from the design system", "", "Match the card padding to the form"];
let picked = 0;

/** A made-up picture of each picked element (a crop of the page), drawn once. */
const drawn = new Map<string, Promise<ArrayBuffer>>();
function elementPicture(id: string): Promise<ArrayBuffer> {
  const found = drawn.get(id);
  if (found) return found;
  const work = new Promise<ArrayBuffer>((resolve) => {
    const button = id.startsWith("element-button");
    const canvas = document.createElement("canvas");
    canvas.width = button ? 256 : 840;
    canvas.height = button ? 64 : 56;
    const g = canvas.getContext("2d")!;
    g.fillStyle = button ? "#dc2626" : "#ffffff";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.fillStyle = button ? "#ffffff" : "#18181b";
    g.font = button ? "500 26px sans-serif" : "600 36px sans-serif";
    g.textBaseline = "middle";
    g.fillText(button ? "Issue refund" : "Refund details", button ? 40 : 4, canvas.height / 2);
    canvas.toBlob((blob) => void blob!.arrayBuffer().then(resolve), "image/png");
  });
  drawn.set(id, work);
  return work;
}

/** The picked elements' pictures, before the general attachment previews; undefined for anything else. */
export function previewWindowPicture(command: string, args: Record<string, unknown>): unknown {
  if (command !== "attachment_preview" || typeof args.id !== "string" || !args.id.startsWith("element-")) return undefined;
  return elementPicture(args.id);
}

/** Rust's answers to the preview window's commands; undefined for any other command. */
export function previewWindowCommand(command: string, args: Record<string, unknown>): unknown {
  switch (command) {
    case "preview_support":
      return mode() === "unsupported" ? { window: false, pick: false } : { window: true, pick: mode() !== "nopick" };
    case "preview_open_window":
      if (mode() === "refused") {
        throw { reason: "previewAddressRefused", message: "Vix Code opens a preview window only for this lane's own address on this computer." };
      }
      return null;
    case "preview_reload":
      return null;
    case "preview_close":
      void emit("preview://closed", { thread: args.thread });
      return null;
    case "preview_pick":
      if (mode() === "picking") return new Promise(() => undefined);
      if (mode() === "cancelled") return { outcome: "cancelled" };
      if (mode() === "navigated") return { outcome: "navigated" };
      return new Promise((resolve) => setTimeout(() => resolve(PICKS[picked++ % PICKS.length]), 120));
    default:
      return undefined;
  }
}

/** Opens the followed lane's window (and picks) once its dev server runs, as the person would. */
export async function seedPreviewWindow(store: Store, request: string) {
  const window = mode();
  if (!window || window === "unsupported") return;
  const thread = store.get().requests[request]?.followed;
  const name = store.get().requests[request]?.lanes.find((lane) => lane.threadId === thread)?.name ?? "Lane";
  if (!thread) return;
  for (let tries = 0; tries < 50 && store.get().environments.lanes[thread]?.state !== "running"; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  await store.preview.open(thread, name);
  if (["picking", "cancelled", "navigated"].includes(window)) void store.preview.pick(thread);
  if (window === "picked" || window === "full") {
    for (let n = 0; n < (window === "full" ? 4 : 3); n++) await store.preview.pick(thread);
    for (const [index, pick] of (store.get().previewWindows.picked[thread] ?? []).entries()) {
      if (NOTES[index]) store.preview.note(thread, pick.key, NOTES[index]);
    }
  }
}
