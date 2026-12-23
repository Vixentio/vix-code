// The native menu bar's side of the webview: it tells the core which items can run now (`menu_state`) and hears the
// item someone chose (`menu://command`). The ids are the palette's command ids; the core refuses any other.

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { isCommandId, type CommandId } from "./items.ts";

export const nativeMenu = {
  setState: (enabled: readonly CommandId[], checked: readonly CommandId[]) =>
    invoke<void>("menu_state", { enabled, checked }).catch(() => undefined),
  setAccelerators: (bindings: Record<string, string | null>) =>
    invoke<void>("menu_accelerators", { bindings }).catch(() => undefined),
  onCommand: (handler: (id: CommandId) => void): Promise<UnlistenFn> =>
    listen<unknown>("menu://command", (event) => {
      if (isCommandId(event.payload)) handler(event.payload);
    }),
};
