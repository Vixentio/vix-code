import { MenuItem } from "@vixentio/ui";

import type { View } from "../store.ts";
import { shortcutText } from "./shortcuts.ts";
import { useStore } from "./useStore.ts";
import { useWindows } from "./useWindows.ts";
import { pageOf } from "../windowStore.ts";

/** "Open in new window" in a menu, for a request, a terminal, a pull request or Tasks; its window comes forward when it
 *  has one. The shortcut is there when it acts on the page in front. */
export function WindowItem({ view }: { view: View }) {
  const [state] = useStore();
  const { windows, own, holder } = useWindows();
  if (own || !windows?.supported()) return null;
  return (
    <MenuItem onClick={() => void windows.open(view)}>
      {holder(view) ? "Show its window" : "Open in new window"}
      {pageOf(state.view) === pageOf(view) && <kbd className="ml-auto">{shortcutText("openWindow")}</kbd>}
    </MenuItem>
  );
}
