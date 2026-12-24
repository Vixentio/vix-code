import { CardState } from "@vixentio/ui";

import { FILES_HELD } from "../model/cloudFiles.ts";

/** A request the server keeps queued because the cloud can't open its files, and what to do. */
export function CloudFilesHeld() {
  return (
    <div role="group" aria-label="Files the cloud can’t open">
      <CardState context="Waiting to start" />
      <p className="mt-2 font-semibold">{FILES_HELD.title}</p>
      <p className="text-fg-secondary">{FILES_HELD.detail}</p>
    </div>
  );
}
