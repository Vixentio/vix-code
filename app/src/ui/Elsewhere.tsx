import { Button } from "@vixentio/ui";
import { AppWindow } from "lucide-react";

import type { OwnWindow, Windows } from "../windowStore.ts";

/** In the main window, where a page would be that is in a window of its own. */
export function Elsewhere({ held, windows, what }: { held: OwnWindow; windows: Windows; what: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-4 overflow-auto px-8 py-10 text-center">
      <AppWindow size={20} aria-hidden className="text-fg-tertiary" />
      <div className="max-w-sm space-y-1">
        <h2 className="title-pane text-fg">Open in its own window</h2>
        <p className="text-fg-secondary">{what} stays there until you close that window or bring it back here. What you typed comes with it.</p>
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="primary" onClick={() => windows.focus(held.id)}>Show window</Button>
        <Button variant="quiet" onClick={() => windows.bringBack(held.id)}>Bring it back</Button>
      </div>
    </div>
  );
}
