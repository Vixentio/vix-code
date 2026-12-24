// Development only: the followed agent on the right, by address: &panel=open. &file=1 opens the followed lane's first changed file in
// Changes (as a click on its row does); &file=2 the second. &panel=activity shows its
// Activity, &panel=changes its Changes. Nothing here reaches past the preview.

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
  if (!file && !panel) return;
  const followed = await until(() => {
    const { view, requests } = store.get();
    return view.kind === "thread" ? requests[view.id]?.followed : null;
  });
  if (!followed) return;
  rightPanel.open(followed);
  if (panel === "activity") return laneView.setTab(followed, "Activity");
  if (panel === "changes") return laneView.setTab(followed, "Diff");
  if (!file) return;
  // Once the agent has written its files, so the list holds them all.
  await later(600);
  const rows = await until(() => {
    const found = document.querySelectorAll<HTMLElement>('[aria-label="Changed files"] [data-path]');
    return found.length >= file ? found : null;
  });
  const path = rows?.[file - 1]?.dataset.path;
  if (path) laneView.openFile(followed, path);
}
