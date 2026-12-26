// Vix Code's own tools in words. The engine names one by its technical name ("Ask Vixentio (vixentio_web_open)"), and a
// person reads what it did. Pure.

// What it's asked to do (as it's saved), while it does it, and once it did. None starts with Read, Run or Search: those lines
// are counted as file reads, checks and searches.
const TOOLS: Record<string, readonly [asked: string, now: string, done: string]> = {
  web_start_server: ["Start the dev server", "Starting the dev server", "Started the dev server"],
  web_open: ["Open a page in the browser", "Opening a page in the browser", "Opened a page in the browser"],
  web_navigate: ["Go to a page in the browser", "Going to a page in the browser", "Went to a page in the browser"],
  web_back: ["Go back in the browser", "Going back in the browser", "Went back in the browser"],
  web_forward: ["Go forward in the browser", "Going forward in the browser", "Went forward in the browser"],
  web_reload: ["Reload the page", "Reloading the page", "Reloaded the page"],
  web_tabs: ["List the browser’s tabs", "Listing the browser’s tabs", "Listed the browser’s tabs"],
  web_switch_tab: ["Switch browser tabs", "Switching browser tabs", "Switched browser tabs"],
  web_close_tab: ["Close a browser tab", "Closing a browser tab", "Closed a browser tab"],
  web_page_size: ["Change the page’s width", "Changing the page’s width", "Changed the page’s width"],
  web_snapshot: ["Look at the page", "Looking at the page", "Looked at the page"],
  web_click: ["Click on the page", "Clicking on the page", "Clicked on the page"],
  web_hover: ["Point at something on the page", "Pointing at something on the page", "Pointed at something on the page"],
  web_type: ["Type on the page", "Typing on the page", "Typed on the page"],
  web_select: ["Choose from a list on the page", "Choosing from a list on the page", "Chose from a list on the page"],
  web_drag: ["Drag on the page", "Dragging on the page", "Dragged on the page"],
  web_press: ["Press a key on the page", "Pressing a key on the page", "Pressed a key on the page"],
  web_scroll: ["Scroll the page", "Scrolling the page", "Scrolled the page"],
  web_screenshot: ["Take a picture of the page", "Taking a picture of the page", "Took a picture of the page"],
  web_console: ["Check the page’s console", "Checking the page’s console", "Checked the page’s console"],
  web_wait: ["Wait for the page", "Waiting for the page", "Waited for the page"],
  web_proof: ["Save a picture for your review", "Saving a picture for your review", "Saved a picture for your review"],
  find_component: ["Find a component", "Finding a component", "Found a component"],
  component_usages: ["Find where a component is used", "Finding where a component is used", "Found where a component is used"],
  design_tokens: ["Look up the design tokens", "Looking up the design tokens", "Looked up the design tokens"],
  routes_for_file: ["Find the pages a file is on", "Finding the pages a file is on", "Found the pages a file is on"],
  memory_search: ["Look through the project’s memory", "Looking through the project’s memory", "Looked through the project’s memory"],
  memory_get: ["Look in the project’s memory", "Looking in the project’s memory", "Looked in the project’s memory"],
  history_search: ["Look through earlier work", "Looking through earlier work", "Looked through earlier work"],
  history_get: ["Look at earlier work", "Looking at earlier work", "Looked at earlier work"],
};
const OURS = /^Ask Vixentio \(vixentio_([a-z_]{1,60})\)$/;
const PHRASES = new Map(Object.values(TOOLS).map(([asked, now, done]) => [asked, [now, done] as [now: string, done: string]]));

/** A tool call's line as it's shown and saved. A tool of ours without words here keeps its name, readable. */
export function toolLine(summary: string): string {
  const name = OURS.exec(summary)?.[1];
  if (!name) return summary;
  return Object.hasOwn(TOOLS, name) ? TOOLS[name]![0] : `Use Vixentio: ${name.replaceAll("_", " ")}`;
}

/** The verb and what it acts on, which is drawn as code; words of our own are all verb. */
export function toolParts(line: string): { action: string; target: string; browser: boolean } {
  if (PHRASES.has(line)) return { action: line, target: "", browser: /page|browser|picture/.test(line) };
  const space = line.indexOf(" ");
  return space < 0 ? { action: line, target: "", browser: false } : { action: line.slice(0, space), target: line.slice(space + 1), browser: false };
}

/** One of our own lines while it happens and once it did; undefined for another tool's. */
export const toolTenses = (line: string): [now: string, done: string] | undefined => PHRASES.get(line);

const ACTS = new Set(["web_click", "web_type", "web_select", "web_drag", "web_press"].map((name) => TOOLS[name]![0]));
const SEES = new Set(Object.entries(TOOLS).flatMap(([name, [asked]]) => (name.startsWith("web_") && name !== "web_start_server" ? [asked] : [])));
/** What a call did in the browser: used the page as a person would, or only looked at it. Null for any other call. */
export const inBrowser = (line: string): "acts" | "looks" | null => (ACTS.has(line) ? "acts" : SEES.has(line) ? "looks" : null);
