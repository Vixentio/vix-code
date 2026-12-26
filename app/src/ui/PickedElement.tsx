import { Button, FIELD, OBJECT } from "@vixentio/ui";
import { MousePointerClick } from "lucide-react";
import { useEffect, useState } from "react";

import type { Attachment } from "../model/attachments.ts";
import { NOTE_LIMIT, pickedCard, type Pick } from "../model/pickedElement.ts";
import { cachedThumbnail, loadThumbnail } from "./useAttachments.ts";

/** The element's picture, small and whole (an element is often wide and short), read from Rust's draft copy. */
function PickPicture({ shot }: { shot: Attachment | undefined }) {
  const [picture, setPicture] = useState(() => (shot ? cachedThumbnail([shot.draft], shot.id) : undefined));
  useEffect(() => {
    if (!shot || picture) return;
    let live = true;
    void loadThumbnail([shot.draft], shot.id).then((found) => { if (live && found) setPicture(found); });
    return () => { live = false; };
  }, [shot, picture]);
  if (picture) return <img src={picture} alt="" className="h-6.5 w-11 shrink-0 rounded-[5px] border border-hairline bg-fill object-contain" />;
  return (
    <span aria-hidden className="grid h-6.5 w-11 shrink-0 place-items-center rounded-[5px] bg-fill text-fg-tertiary">
      <MousePointerClick size={13} />
    </span>
  );
}

/** The elements picked in the lane's preview window, under its composer: each with its picture, its component and
 * where its code is, and a note of the person's; they all go with the next message (↩ or ⌥↩). Every word here but
 * the note is the page's own, shown as text only. */
export function PickedElements({ picks, note, remove }: {
  picks: readonly Pick[];
  note: (key: string, note: string) => void;
  remove: (key: string) => void;
}) {
  const several = picks.length > 1;
  return (
    <section aria-label={several ? `${picks.length} picked elements` : "Picked element"} className="mt-2">
      {several && <span className="sr-only">{picks.length} elements go with your next message to this agent.</span>}
      {/* A pane in Split is short: past two rows the list scrolls, so the composer keeps its place. */}
      <div className="flex max-h-[4.75rem] flex-col gap-1 overflow-y-auto">
        {picks.map((pick, index) => (
          <PickedElementCard key={pick.key} pick={pick} label={several ? `Element ${index + 1}` : null}
            note={(text) => note(pick.key, text)} remove={() => remove(pick.key)} />
        ))}
      </div>
    </section>
  );
}

/** One row per element: its picture, its short selector (its words in the title), its component and source line, the
 * person's note, and Remove. */
function PickedElementCard({ pick, label, note, remove }: { pick: Pick; label: string | null; note: (note: string) => void; remove: () => void }) {
  const card = pickedCard(pick.element);
  const where = [card.component, card.source].filter(Boolean).join(" · ");
  return (
    <div aria-label={label ?? "Picked element"} title="Picked in the preview. Goes with your next message to this agent."
      className={`${OBJECT} flex h-9 min-w-0 shrink-0 items-center gap-2 pr-1 pl-1 text-xs`}>
      <PickPicture shot={pick.shot} />
      <span className="sr-only">Picked in the preview:</span>
      <code className="min-w-0 max-w-[28%] shrink truncate font-mono text-[11px] text-fg @max-[30rem]:max-w-[40%]"
        title={[card.selector, card.words, where].filter(Boolean).join(" ")}>
        {card.selector}
      </code>
      {card.words && <span className="sr-only">{card.words}</span>}
      {/* A narrow composer keeps the selector and the note; the component and its line stay in the selector's title. */}
      <code className="selectable min-w-0 max-w-[30%] shrink truncate font-mono text-[11px] text-fg-tertiary @max-[30rem]:sr-only" title={where || card.path}>{where || card.path}</code>
      {pick.shot && <span className="sr-only">Its picture goes with the message.</span>}
      <input type="text" className={`${FIELD} min-w-24 flex-1`} value={pick.note} maxLength={NOTE_LIMIT}
        aria-label={label ? `Note for ${label.toLowerCase()}` : "Note for this element"} placeholder="What should change here?"
        onChange={(event) => note(event.target.value)} />
      <span className="sr-only">Goes with your next message to this agent.</span>
      <Button variant="plain" size="sm" className="shrink-0" onClick={remove}>Remove</Button>
    </div>
  );
}
