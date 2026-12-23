// Vix Code's own tools in words. The engine names one by its technical name ("Ask Vixentio (vixentio_web_open)"), and a
// person reads what it did. Pure.

// None starts with Read, Run or Search: those lines are counted as file reads, checks and searches.
const TOOLS: Record<string, string> = {
  web_start_server: "Start the dev server",
  web_open: "Open a page in the browser",
  web_navigate: "Go to a page in the browser",
  web_back: "Go back in the browser",
  web_forward: "Go forward in the browser",
  web_reload: "Reload the page",
  web_tabs: "List the browser’s tabs",
  web_switch_tab: "Switch browser tabs",
  web_close_tab: "Close a browser tab",
  web_page_size: "Change the page’s width",
  web_snapshot: "Look at the page",
  web_click: "Click on the page",
  web_hover: "Point at something on the page",
  web_type: "Type on the page",
  web_select: "Choose from a list on the page",
  web_drag: "Drag on the page",
  web_press: "Press a key on the page",
  web_scroll: "Scroll the page",
  web_screenshot: "Take a picture of the page",
  web_console: "Check the page’s console",
  web_wait: "Wait for the page",
  web_proof: "Save a picture for your review",
  find_component: "Find a component",
  component_usages: "Find where a component is used",
  design_tokens: "Look up the design tokens",
  routes_for_file: "Find the pages a file is on",
  memory_search: "Look through the project’s memory",
  memory_get: "Look in the project’s memory",
  history_search: "Look through earlier work",
  history_get: "Look at earlier work",
};
const OURS = /^Ask Vixentio \(vixentio_([a-z_]{1,60})\)$/;
const PHRASES = new Set(Object.values(TOOLS));

/** A tool call's line as it's shown and saved. A tool of ours without words here keeps its name, readable. */
export function toolLine(summary: string): string {
  const name = OURS.exec(summary)?.[1];
  if (!name) return summary;
  return Object.hasOwn(TOOLS, name) ? TOOLS[name]! : `Use Vixentio: ${name.replaceAll("_", " ")}`;
}

/** The verb and what it acts on, which is drawn as code; words of our own are all verb. */
export function toolParts(line: string): { action: string; target: string; browser: boolean } {
  if (PHRASES.has(line)) return { action: line, target: "", browser: /page|browser|picture/.test(line) };
  const space = line.indexOf(" ");
  return space < 0 ? { action: line, target: "", browser: false } : { action: line.slice(0, space), target: line.slice(space + 1), browser: false };
}
