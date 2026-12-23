import { MenuItem } from "@vixentio/ui";
import type { ReactNode } from "react";

import type { LinkPlace } from "../model/links.ts";
import { useStore } from "./useStore.ts";

/** "Copy link" in a menu: a link that shows this place in Vix Code, on a computer that has it (docs/links.md). */
export function CopyLinkItem({ place, icon }: { place: Exclude<LinkPlace, { kind: "new" }>; icon?: ReactNode }) {
  const [, store] = useStore();
  if (!store.links.to(place)) return null;
  return (
    <MenuItem title="A link that opens this in Vix Code, on a computer that has it" onClick={() => void store.links.copy(place)}>{icon}Copy link</MenuItem>
  );
}
