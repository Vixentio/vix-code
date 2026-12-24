// Back and Forward (⌘[ and ⌘], the arrows beside the sidebar switch, the palette): where the work area has been this
// session. Every change of what it shows records the place it left and forgets the places ahead; Back and Forward
// step along the record, past places that are gone (a removed request, a deleted bot, a hosted run that ended).
// Memory only, bounded. Pure, for the tests: the store calls it on every change of its view (store.ts `set`).

/** The fields of a view (store.ts `View`) that say which place it is. */
export interface Place {
  kind: string;
  id?: string;
  review?: boolean;
  item?: { id: string; share: string };
  session?: string;
}

export interface ViewHistory<V extends Place = Place> {
  /** Places left, oldest first: Back goes to the last one. */
  back: readonly V[];
  /** Places Back left, farthest first: Forward goes to the last one. */
  forward: readonly V[];
}

/** How many places each way the record keeps. */
export const HISTORY_LIMIT = 50;
export const EMPTY_HISTORY: ViewHistory<never> = { back: [], forward: [] };

/**
 * Which place a view is. A page's own tabs are one place (a bot's panel, Tasks' and Automations' tabs, Settings'
 * sections, the bot chosen on Bots), so Back leaves the page rather than walking its tabs, and comes back to the tab it
 * was left on. A request's Review is a place of its own.
 */
export function placeKey(view: Place): string {
  switch (view.kind) {
    case "thread":
      return `thread:${view.id ?? ""}${view.review ? ":review" : ""}`;
    case "bot":
    case "goal":
    case "terminal":
    case "browser":
    case "hosted":
      return `${view.kind}:${view.id ?? ""}`;
    case "session":
      return `session:${view.session ?? ""}`;
    case "shared":
      return `shared:${view.item?.share ?? ""}:${view.item?.id ?? ""}`;
    default:
      return view.kind;
  }
}

/** What the places can be checked against: the store's requests, this computer's bots, the runs hosted here,
 *  the project terminals and the browser tabs. */
export interface Places {
  requests: Readonly<Record<string, unknown>>;
  localBots?: { list: readonly { id: string }[] };
  goals?: { list: readonly { id: string }[] };
  host?: { live: { tasks: readonly { id: string }[] } };
  terminalPages?: readonly { id: string }[];
  browser?: { pages: readonly string[] };
}

/** Whether a place can still be shown: its request, bot or hosted run is still here. Pages always can. */
export function placeExists(view: Place, places: Places): boolean {
  switch (view.kind) {
    case "thread":
      return !!view.id && Object.hasOwn(places.requests, view.id) && !!places.requests[view.id];
    case "bot":
      return !!places.localBots?.list.some((bot) => bot.id === view.id);
    case "goal":
      return !!places.goals?.list.some((goal) => goal.id === view.id);
    case "hosted":
      return !!places.host?.live.tasks.some((task) => task.id === view.id);
    case "terminal":
      return !!places.terminalPages?.some((page) => page.id === view.id);
    case "browser":
      return !!view.id && !!places.browser?.pages.includes(view.id);
    default:
      return true;
  }
}

/**
 * The record once the work area went from `from` to `to`: `from` is the last place left (unless it's gone, as a
 * request removed while on screen is) and nothing is ahead any more. The same record when it stayed in one place.
 */
export function recordVisit<V extends Place>(history: ViewHistory<V>, from: V, to: V, places: Places, limit = HISTORY_LIMIT): ViewHistory<V> {
  if (placeKey(from) === placeKey(to)) return history;
  const back = placeExists(from, places) ? [...history.back, from].slice(-limit) : history.back;
  if (back === history.back && history.forward.length === 0) return history;
  return { back, forward: [] };
}

/** Where Back goes from `current`, and the record after: null when every place left is gone or is this one. */
export function stepBack<V extends Place>(history: ViewHistory<V>, current: V, places: Places, limit = HISTORY_LIMIT): { view: V; history: ViewHistory<V> } | null {
  const step = nearest(history.back, current, places);
  if (!step) return null;
  return { view: step.view, history: { back: step.rest, forward: leaving(history.forward, current, places, limit) } };
}

/** Where Forward goes from `current`, and the record after: null when nothing ahead can be shown. */
export function stepForward<V extends Place>(history: ViewHistory<V>, current: V, places: Places, limit = HISTORY_LIMIT): { view: V; history: ViewHistory<V> } | null {
  const step = nearest(history.forward, current, places);
  if (!step) return null;
  return { view: step.view, history: { back: leaving(history.back, current, places, limit), forward: step.rest } };
}

/** The nearest place on one side that still exists and isn't the one on screen; the ones passed are dropped. */
function nearest<V extends Place>(side: readonly V[], current: V, places: Places): { view: V; rest: V[] } | null {
  const here = placeKey(current);
  for (let index = side.length - 1; index >= 0; index -= 1) {
    const view = side[index]!;
    if (placeKey(view) !== here && placeExists(view, places)) return { view, rest: side.slice(0, index) };
  }
  return null;
}

/** The other side with the place on screen added as its nearest (unless it's gone). */
function leaving<V extends Place>(side: readonly V[], current: V, places: Places, limit: number): V[] {
  return placeExists(current, places) ? [...side, current].slice(-limit) : [...side];
}
