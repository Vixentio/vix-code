// How many of a strip's icon buttons fit the room it has. The ones that don't go into the strip's "More views"
// menu, so nothing is drawn over what ends the strip. Pure; `PaneTabs` measures the room and draws the answer.

/** An icon button and the gap after it, and the strip's padding on both sides, as `PaneTabs` draws them. */
export const ICON = 28, GAP = 2, PADDING = 12;

/** The positions drawn as icons, in order. All of them when they fit; else as many as leave room for that menu's
 *  button, and always the chosen one (it takes the last place when it would be hidden). `chosenWidth` is the chosen button's own width when it
 *  also writes its name. */
export function fittingIcons(count: number, chosen: number, room: number, chosenWidth = ICON): number[] {
  const all = Array.from({ length: count }, (_, index) => index);
  const width = (buttons: number) => PADDING + buttons * (ICON + GAP) - GAP + (chosenWidth - ICON);
  if (width(count) <= room) return all;
  let shown = count - 1;
  // That button is one more button of the same size.
  while (shown > 1 && width(shown + 1) > room) shown -= 1;
  return chosen < shown ? all.slice(0, shown) : [...all.slice(0, shown - 1), chosen];
}
