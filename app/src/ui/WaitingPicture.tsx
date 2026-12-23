import { BrandMark, brandNamed } from "@vixentio/ui";
import { Plug } from "lucide-react";

/**
 * An idea that waits for connectors, its picture (New bot and Automations): the mark of the one app it waits for where
 * that app has a mark (BrandMark), else a plug, on a dashed tile.
 */
export function WaitingPicture({ needs }: { needs: readonly string[] }) {
  const brand = needs.length === 1 ? brandNamed(needs[0]!) : null;
  return (
    <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-control border border-dashed border-edge text-fg-tertiary">
      {brand ? <BrandMark kind={brand} size={14} /> : <Plug size={13} />}
    </span>
  );
}
