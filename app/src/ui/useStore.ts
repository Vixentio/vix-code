import { createContext, use, useSyncExternalStore } from "react";

import type { State, Store } from "../store.ts";

export const StoreContext = createContext<Store | null>(null);

export function useStore(): [State, Store] {
  const store = use(StoreContext);
  if (!store) throw new Error("No store");
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);
  return [state, store];
}
