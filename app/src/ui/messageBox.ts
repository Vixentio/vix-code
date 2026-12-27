/** After a button that goes away with its press (Cancel, Stop, an answer): the keys go on in the conversation's message box, or
 *  to what offers another try where there is none, instead of nowhere. */
export function toMessageBox(from: Element): void {
  const thread = from.closest('[aria-label="Thread"]');
  from.ownerDocument.defaultView?.requestAnimationFrame(() => {
    if (from.isConnected) return;
    [...(thread?.querySelectorAll<HTMLElement>("textarea:not(:disabled), [data-retry]") ?? [])].at(-1)?.focus({ preventScroll: true });
  });
}

/** A message box as tall as its words. Its place keeps its height while the box is measured: one that is a line tall for a
 *  moment lets the conversation above it grow, WebKit moves that, and it reads as the person leaving its newest line. */
export function fitToWords(box: HTMLTextAreaElement): void {
  const place = box.parentElement!;
  place.style.minHeight = `${place.offsetHeight}px`;
  box.style.height = "auto";
  box.style.height = `${box.scrollHeight}px`;
  place.style.minHeight = "";
}
