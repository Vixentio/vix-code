// Arrow keys in a segmented control (a radio group): one Tab stop, the arrows move to the next usable segment and
// choose it, wrapping at either end, as native radio buttons do; Home and End go to the first and the last.

/** The segment the key goes to from `index`, skipping disabled ones; null when the key isn't one of the group's. */
export function segmentStep(disabled: readonly boolean[], index: number, key: string): number | null {
  const count = disabled.length;
  if (!count || disabled.every(Boolean)) return null;
  const forward = key === "ArrowRight" || key === "ArrowDown" || key === "Home";
  if (!forward && key !== "ArrowLeft" && key !== "ArrowUp" && key !== "End") return null;
  let at = key === "Home" ? -1 : key === "End" ? count : index;
  for (let i = 0; i < count; i++) {
    at = ((forward ? at + 1 : at - 1) + count) % count;
    if (!disabled[at]) return at;
  }
  return null;
}
