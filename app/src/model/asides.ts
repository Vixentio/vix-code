// A question that is answered from what is known of the request, by nobody who works on it: what was done, found or left,
// or how it gets on. Nothing starts and nothing stops for it, so it is no message of the request (model/exchange.ts): the
// work before it, its app and its review stay as they are, and it stands beside them. Whether the record answers it is the
// planner's to say (store.ts `askAside`, `askPlanner`); one it can't goes on as every other message. Pure.

import type { Request } from "./request.ts";

export interface Aside {
  /** Its run's, so the words that are being written find it. */
  id: string;
  at: number;
  question: string;
  /** Absent while it is looked up. */
  answer?: string;
  /** The message whose work it was asked about, and that this was done: it stands after it, not among what is said while
   *  that goes on. */
  exchange: number;
  rest?: true;
}

const KEPT = 40;
export const QUESTION = 2_000, ANSWER = 4_000;

/** A question mark, not one inside an address. */
const MARK = /\?[?!"'”’)\]]*(?:\s|$)/;
/** Without one, only words in the order of a question: "which issues did it find", "is it done". "What I want is red", "do the
 *  header first" and "when it is empty, say so" tell somebody what to do, and those wait for nobody. */
const ASKS = [
  /^(?:what|which|who|whose|why|how)(?:['’]s| (?:(?!(?:i|we|you|it|they|he|she|the|this|that|a|an)\b)[\w-]+ ){0,3}(?:is|are|was|were|did|does|do|has|have|can|could|should|will|would)\b)/i,
  /^(?:(?:is|are|was|were|did|does|has|should) (?:it|this|that|there|they|we|you|the|all|any\w*|every\w*)|(?:have|do) (?:we|you|they|i)|(?:can|could|will|would) (?:it|this|that|they|we|i))\b/i,
  /^(?:the )?status(?: update| report)?[.!]?$/i,
];
/** "What's missing is a save button" says it, and "is there a header, remove it" asks for something: what comes after the
 *  comma isn't more of the question. */
const TELLS = [/^what(?:['’]s| is) (?:[\w-]+ ){1,3}(?:is|are)\b/i, /,\s+(?!(?:and|or|nor|if|when|while|once|since|because|as|like|for|in|on|at|by|which|what|who|whose|why|how|is|are|was|were|did|does|do|has|have)\b)\S/i];
/** The person's words without what they quote: a heading they want can end in a question mark. */
const unquoted = (words: string): string => words.replace(/“[^”]*”|"[^"]*"|(^|\s)[‘'][^‘’'\n]*[’'](?=[\s.,;:!?)]|$)/g, "$1…");
/** Whether words may be a question about the work. Only then is somebody asked before they go to the agents. */
export const mayAsk = (words: string): boolean => {
  const own = unquoted(words).trim();
  return words.length <= QUESTION && (MARK.test(own) || (ASKS.some((order) => order.test(own)) && !TELLS.some((order) => order.test(own))));
};

export const withAside = (request: Request, aside: Aside): Request =>
  ({ ...request, asides: [...(request.asides ?? []).filter(({ id }) => id !== aside.id), aside].slice(-KEPT) });
export const withoutAside = (request: Request, id: string): Request => {
  const left = (request.asides ?? []).filter((aside) => aside.id !== id), { asides: _asides, ...rest } = request;
  return left.length ? { ...rest, asides: left } : rest;
};
/** Those of one message: asked while it went on, or after it was done. */
export const asidesOf = (request: Pick<Request, "asides">, exchange: number, rest: boolean): Aside[] => (request.asides ?? []).filter((aside) => aside.exchange === exchange && !!aside.rest === rest);

/** Where each stands among rows that say when they came: before the first one that came after it was asked (the row's place),
 *  the rest behind them all (`rows.length`). */
export function placeAsides(asides: readonly Aside[], rows: readonly (number | undefined)[]): Map<number, Aside[]> {
  const places = new Map<number, Aside[]>();
  for (const aside of asides) {
    const after = rows.findIndex((at) => at !== undefined && at > aside.at), place = after < 0 ? rows.length : after;
    places.set(place, [...places.get(place) ?? [], aside]);
  }
  return places;
}

/** One that was being looked up when the app closed isn't answered any more, and the person's words stay. */
export function savedAsides(value: unknown): Aside[] {
  return (Array.isArray(value) ? value : []).slice(-KEPT).flatMap((each): Aside[] => {
    const raw = each && typeof each === "object" ? each as Record<string, unknown> : {};
    if (typeof raw.id !== "string" || !raw.id || typeof raw.question !== "string" || !raw.question || typeof raw.at !== "number" || !Number.isInteger(raw.exchange)) return [];
    return [{ id: raw.id.slice(0, 64), at: raw.at, question: raw.question.slice(0, QUESTION), answer: typeof raw.answer === "string" && raw.answer ? raw.answer.slice(0, ANSWER) : "Vix Code closed before this was answered. Ask again.",
      exchange: raw.exchange as number, ...(raw.rest === true ? { rest: true as const } : {}) }];
  });
}
