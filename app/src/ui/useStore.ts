import { createContext, use, useSyncExternalStore } from "react";

import type { State, Store } from "../store.ts";

export const StoreContext = createContext<Store | null>(null);

/** What can be done, for a part that shows nothing of the state itself: it isn't drawn again when that changes. */
export function useActions(): Store {
  const store = use(StoreContext);
  if (!store) throw new Error("No store");
  return store;
}

/** One value of the state: what reads it is drawn again only when that changes. */
export function useStoreValue<T>(select: (state: State) => T): T {
  const store = useActions(), read = () => select(store.get());
  return useSyncExternalStore(store.subscribe, read, read);
}

export function useStore(): [State, Store] {
  const store = useActions();
  const state = useSyncExternalStore(store.subscribe, store.get, store.get);
  return [state, store];
}
