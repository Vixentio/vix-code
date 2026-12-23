// Development only: a request tried in the person's own folder (`?preview=review`), answered as an engine with
// `folderTryV1` would.
//   &try=changed   the person changed a file the request changes      &try=mine   they edited one while it's in, and it stays

import type { FolderTry } from "../model/folderTry.ts";

const word = () => new URLSearchParams(location.search).get("try");
const wait = <T>(value: T, ms = 250) => new Promise<T>((resolve) => { setTimeout(() => resolve(value), ms); });

export function previewFolderTry(command: string, args: Record<string, unknown>, changed: string[]): Promise<FolderTry | FolderTry[]> {
  const mine = word() === "mine" ? changed.slice(0, 1) : [];
  switch (command) {
    case "folder_try":
      if (word() === "changed") {
        return Promise.reject({ reason: "folderChanged", message: "You changed files here that this request changes too, so nothing was put in.", files: changed.slice(0, 1) });
      }
      return wait({ project: "p1", threads: args.threads as string[], files: changed.length, left: mine });
    case "folder_put_back": return wait({ project: args.project as string, threads: ["t"], files: 0, left: mine });
    default: return wait([]);
  }
}
