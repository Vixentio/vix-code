// Unsent words over a reload of the main window (docs/architecture.md › More than one window): every window is drawn from
// its page, so a reload closes the extra ones. What was typed is put in the page's session storage as it goes, taken out
// again when it comes back, and never written to a file.

import type { State, Store } from "./store.ts";

const KEY = "vix.typed";

/** A half-written comment or reply on a pull request's page, by its address (`ui/useTyped.ts`): it moves with the page
 *  between windows. */
export const comments = new Map<string, string>();

export function keepTyped(state: Pick<State, "drafts" | "newRequestDraft">, storage: Pick<Storage, "setItem">) {
  const { drafts, newRequestDraft } = state;
  const words = newRequestDraft || comments.size || Object.values(drafts).some((lanes) => Object.values(lanes).some(Boolean));
  if (!words) return;
  try { storage.setItem(KEY, JSON.stringify({ drafts, newRequestDraft, comments: Object.fromEntries(comments) })); } catch { /* Full: the words go with the page. */ }
}

/** Once the requests are back: each draft where its request and lane still are, unless something is typed there. */
export function restoreTyped(store: Pick<Store, "get" | "editDraft" | "keepNewRequest">, storage: Pick<Storage, "getItem" | "removeItem">) {
  let kept: unknown;
  try {
    kept = JSON.parse(storage.getItem(KEY) ?? "null");
    storage.removeItem(KEY);
  } catch { return; }
  if (!kept || typeof kept !== "object") return;
  const { drafts, newRequestDraft, comments: said } = kept as { drafts?: unknown; newRequestDraft?: unknown; comments?: unknown };
  for (const [place, words] of Object.entries(said && typeof said === "object" ? said : {})) {
    if (typeof words === "string" && words && !comments.has(place)) comments.set(place, words);
  }
  const { requests, removedRequests, drafts: now, newRequestDraft: typed } = store.get();
  for (const [id, lanes] of Object.entries(drafts && typeof drafts === "object" ? drafts : {})) {
    const request = Object.hasOwn(requests, id) ? requests[id] : removedRequests.find((each) => each.id === id);
    for (const [thread, words] of Object.entries((lanes ?? {}) as Record<string, unknown>)) {
      if (typeof words === "string" && words && request?.lanes.some((lane) => lane.threadId === thread) && !now[id]?.[thread]) store.editDraft(id, thread, words);
    }
  }
  if (typeof newRequestDraft === "string" && newRequestDraft && !typed) store.keepNewRequest(newRequestDraft);
}
