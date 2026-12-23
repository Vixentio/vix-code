import { useWindow } from "@vixentio/ui";
import { useEffect } from "react";

import type { OwnWindow, Windows } from "../windowStore.ts";
import { Workbench } from "./App.tsx";
import { ErrorBoundary } from "./ErrorBoundary.tsx";
import { requestTitle } from "./selectors.ts";
import { usePullPage } from "./usePullPage.ts";
import { StoreContext, useStore } from "./useStore.ts";
import { WindowsContext, windowTitle } from "./useWindows.ts";
import { mergePlace } from "../model/mergeRequest.ts";

/** One page of the work area in a window of its own: the same workbench without the rail, the sidebar and the tabs. */
export function ExtraWindow({ windows, own }: { windows: Windows; own: OwnWindow }) {
  return (
    <ErrorBoundary scope="window">
      <WindowsContext value={{ windows, own }}>
        <StoreContext value={own.store}>
          <Title />
          <Workbench />
        </StoreContext>
      </WindowsContext>
    </ErrorBoundary>
  );
}

function Title() {
  const [state] = useStore();
  const win = useWindow();
  const { page } = usePullPage(state.view.kind === "pull" && !mergePlace(state.view.url) ? state.view.url : null);
  const title = windowTitle(state.view, state, (id) => requestTitle(state.requests[id]!), page);
  useEffect(() => { win.document.title = title; }, [win, title]);
  return null;
}
