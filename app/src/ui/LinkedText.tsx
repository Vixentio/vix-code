import { Button } from "@vixentio/ui";
import { Link } from "lucide-react";
import { useEffect, type ReactNode } from "react";

import { useStore } from "./useStore.ts";

/**
 * Words a link brought for a new request (linkStore.ts). An empty composer takes them as a draft, with a line saying
 * where they came from; one with words in it, or opened for a goal or a draft in To do, keeps its own until the person
 * chooses. Nothing here sends, or picks an agent, a model or a mode.
 */
export function useLinkedText(draft: string, edit: (text: string) => void): ReactNode {
  const [{ links: { offer, came }, requestPrefill }, store] = useStore();
  const empty = !draft.trim();
  const take = offer !== null && empty && !requestPrefill;
  useEffect(() => {
    if (!take) return;
    edit(offer);
    store.links.settle(true);
  }, [take, offer]);
  // Its words are gone (sent, or cleared): what is typed next is the person's.
  useEffect(() => { if (empty && !take) store.links.came(false); }, [empty, take]);
  // Chosen over a draft, they came with this page. Leaving it without keeping its words ends that (store.keepNewRequest).
  useEffect(() => { if (requestPrefill?.link) store.links.came(true); }, []);

  if (offer !== null && !take) {
    return (
      <section aria-label="Words from a link" className="mb-2 rounded-card border border-hairline text-xs">
        <div className="flex min-h-9 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1 pr-1.5 pl-3">
          <Link size={13} aria-hidden className="shrink-0 text-fg-tertiary" />
          <p role="status" className="min-w-0 flex-1 text-fg-secondary">A link brought words for a new request. Yours are unchanged.</p>
          <Button size="sm" title="Starts New request again with the link’s words. Yours go." onClick={() => store.links.use()}>Replace mine</Button>
          <Button size="sm" variant="plain" onClick={() => store.links.settle()}>Keep mine</Button>
        </div>
        <pre className="selectable max-h-[18vh] overflow-auto border-t border-hairline px-3 py-2 font-sans text-[13px] leading-5 whitespace-pre-wrap text-fg-secondary wrap-anywhere">{offer}</pre>
      </section>
    );
  }
  return came && !empty ? (
    <p role="status" className="mb-2 flex items-center gap-2 px-3 text-xs text-fg-secondary">
      <Link size={13} aria-hidden className="shrink-0 text-fg-tertiary" />These words came from a link. Read them before you send.</p>
  ) : null;
}
