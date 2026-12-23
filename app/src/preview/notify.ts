// Development only (&notify=1): a small list of the notifications the attention rule (src/attention.ts) would send as
// the scripted run goes on, and whether each would reach the person. The tray and real notifications need the app.

import { decideNotices, keyOf, noticeText, type Seen } from "../attention.ts";
import { attentionOf, looking } from "../attentionLink.ts";
import { remoteAttention, remoteStore } from "../remote/live.ts";
import type { Store } from "../store.ts";

export function previewNotices(store: Store) {
  const panel = document.createElement("section");
  panel.setAttribute("aria-label", "Notifications the rule would send");
  panel.className = "fixed right-4 bottom-10 z-50 w-80 rounded-panel border border-hairline bg-surface-raised p-3 text-xs shadow-raised";
  const heading = document.createElement("h2");
  heading.className = "mb-2 font-medium text-fg";
  heading.textContent = "Notifications (preview)";
  const list = document.createElement("ol");
  const empty = document.createElement("p");
  empty.className = "text-fg-tertiary";
  empty.textContent = "None yet.";
  panel.append(heading, list, empty);
  document.body.append(panel);

  let seen: Seen | null = null;
  const update = () => {
    const state = store.get();
    const decided = decideNotices(seen, attentionOf(state, remoteAttention.signals()).signals, { enabled: true, looking: new Set() });
    seen = decided.seen;
    const onScreen = looking(state, document.hasFocus());
    if (document.hasFocus()) for (const key of remoteAttention.looking(state.view)) onScreen.add(key);
    for (const notice of decided.notices) {
      const row = document.createElement("li");
      row.className = "flex items-baseline gap-2 border-t border-hairline py-1.5";
      const text = document.createElement("span");
      text.className = "min-w-0 flex-1 text-fg";
      text.textContent = noticeText(notice);
      const note = document.createElement("span");
      note.className = "shrink-0 text-fg-tertiary";
      note.textContent = !state.notifications.on ? "Off in Settings" : onScreen.has(keyOf(notice)) ? "Not sent: on screen" : "Sent";
      row.append(text, note);
      list.prepend(row);
      empty.hidden = true;
    }
  };
  store.subscribe(update);
  remoteStore.subscribe(update);
  update();
}
