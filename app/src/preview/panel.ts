// Development only: a single agent's right panel, by address. &file=1 opens the followed lane's first changed file in
// Changes (as a click on its row does); &file=2 the second. &panel=hidden hides the panel; &panel=activity shows its
// Activity, &panel=changes its Changes (a worker's pane switches to it). Nothing here reaches past the preview.

import type { Store } from "../store.ts";
import { laneView } from "../terminal/laneView.ts";
import { rightPanel } from "../ui/rightPanel.ts";

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function until<T>(find: () => T | null | undefined, tries = 80): Promise<T | null> {
  for (let i = 0; i < tries; i += 1) {
    const found = find();
    if (found) return found;
    await later(50);
  }
  return null;
}

export async function seedPanel(store: Store) {
  const params = new URLSearchParams(location.search);
  const file = Number(params.get("file") ?? 0);
  const panel = params.get("panel");
  // The preview starts with the panel shown, whatever an earlier visit left in storage.
  rightPanel.set(panel === "hidden");
  if (!file && panel !== "activity" && panel !== "changes") return;
  const followed = await until(() => {
    const { view, requests } = store.get();
    return view.kind === "thread" ? requests[view.id]?.followed : null;
  });
  if (!followed) return;
  if (panel === "activity") return laneView.setTab(followed, "Activity");
  if (panel === "changes") {
    // A worker's pane: its view switch's Changes, as a person chooses it (its menu's item runs its own state too).
    const item = await until(() => [...document.querySelectorAll<HTMLButtonElement>('details summary[aria-label^="Show in"] + [role=menu] [role=menuitem]')]
      .find((button) => button.textContent?.trim().startsWith("Changes")));
    item?.click();
    return;
  }
  // Once the agent has written its files, so the list holds them all.
  await later(600);
  const rows = await until(() => {
    const found = document.querySelectorAll<HTMLElement>('[aria-label="Changed files"] [data-path]');
    return found.length >= file ? found : null;
  });
  const path = rows?.[file - 1]?.dataset.path;
  if (path) laneView.openFile(followed, path);
}
