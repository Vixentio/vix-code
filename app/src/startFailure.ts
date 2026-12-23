// A failure before the first draw (a module that throws while loading) must not
// leave an empty window: nothing has been drawn yet, so React's error boundary can't help. This module is imported
// first and listens from then on; once the window has drawn, later errors are the boundary's and the views' to show.

let drawn = false;

/** React can now show start-up failures inside the window. */
export function markDrawn() {
  drawn = true;
}

/** The error's own words, bounded: they are this window's, shown only on this computer and never sent anywhere. */
export function words(error: unknown): string {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : typeof error === "string" ? error : JSON.stringify(error) ?? String(error);
  return text.length > 600 ? text.slice(0, 600) + "…" : text;
}

export const failureTitle = "Vix Code couldn't start its window";
export const failureAdvice = "Agents that were running keep running. Try again. If it happens again, quit and open Vix Code once more.";

function show(error: unknown) {
  if (drawn) return;
  drawn = true;
  const root = document.getElementById("root") ?? document.body;
  const add = (parent: Element, tag: string, className: string, text?: string) => {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    parent.append(node);
    return node;
  };
  root.replaceChildren();
  const main = add(root, "main", "flex h-screen flex-col items-center justify-center gap-3 bg-surface-content px-8 text-center");
  main.setAttribute("role", "alert");
  add(main, "h1", "title-pane text-fg", failureTitle);
  add(main, "p", "max-w-md text-sm text-fg-secondary", failureAdvice);
  const again = add(main, "button", "inline-flex h-8 items-center justify-center rounded-control bg-accent-fill px-3 text-sm font-medium text-on-accent hover:bg-accent-fill-hover", "Try again");
  again.addEventListener("click", () => window.location.reload());
  const details = add(main, "details", "max-w-xl text-xs");
  add(details, "summary", "cursor-default text-fg-tertiary", "Technical details");
  add(details, "code", "mt-1 block select-text whitespace-pre-wrap break-words text-fg-tertiary", words(error));
}

window.addEventListener("error", (event) => show(event.error ?? event.message));
window.addEventListener("unhandledrejection", (event) => show(event.reason));
