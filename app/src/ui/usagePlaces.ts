// Where the usage panel and the one beside it go (UsagePanel.tsx): above the status bar's meters, side by side, and
// always whole inside the window. In a window too narrow for both, the second lies over the first at the window's edge.
// Pure, so it's tested without a browser.

export interface Places {
  /** Both stand on the same line: this far from the window's bottom. */
  bottom: number;
  maxHeight: number;
  main: { left: number; width: number };
  side: { left: number; width: number; over: boolean };
}

const EDGE = 8;
const GAP = 4;
export const MAIN_WIDTH = 384;
export const SIDE_WIDTH = 344;

export function usagePlaces(trigger: { left: number; top: number }, window: { width: number; height: number }): Places {
  const room = Math.max(0, window.width - 2 * EDGE);
  const [main, side] = [Math.min(MAIN_WIDTH, room), Math.min(SIDE_WIDTH, room)];
  const both = main + GAP + side;
  const over = both > room;
  // The first leaves room for the second from the start, so it never moves when the second opens.
  const left = Math.max(EDGE, Math.min(trigger.left, window.width - EDGE - (over ? main : both)));
  return {
    bottom: window.height - trigger.top + GAP,
    maxHeight: Math.max(0, trigger.top - GAP - EDGE),
    main: { left, width: main },
    side: { left: over ? window.width - EDGE - side : left + main + GAP, width: side, over },
  };
}
