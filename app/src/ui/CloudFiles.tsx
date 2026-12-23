import { Card, CardState } from "@vixentio/ui";

import { FILES_HELD } from "../model/cloudFiles.ts";

/** A request the server keeps queued because the cloud can't open its files, and what to do. */
export function CloudFilesHeld() {
  return (
    <Card as="li" className="mt-5" aria-label="Files the cloud can’t open">
      <CardState context="Waiting to start" />
      <p className="mt-2 title-section">{FILES_HELD.title}</p>
      <p className="mt-1.5 text-fg-secondary">{FILES_HELD.detail}</p>
    </Card>
  );
}
