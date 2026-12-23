// What the buttons that send work to an agent ask for ("Send to the agent" on a failing check, on open review
// comments, and on merge conflicts): the person may put their own words in place of Vix Code's. Only the ask changes.
// The facts in front of it and the rules after it (the agent's own copy only, no push, what's quoted is data) are
// always Vix Code's (model/pullPage.ts). Kept on this computer. Pure.

export const ASKS_KEY = "buttonAsks";
/** Short enough that a check's log and the review comments still fit in one message beside it. */
export const ASK_LIMIT = 600;

export type ButtonAsk = "check" | "reviews" | "conflicts";
/** The person's own words; one that isn't here is Vix Code's. */
export type ButtonAsks = Partial<Record<ButtonAsk, string>>;

export const BUTTON_ASKS: readonly { id: ButtonAsk; label: string; about: string; words: string }[] = [
  { id: "check", label: "A failing check", about: "After the check’s name, with its log", words: "Find out why and fix it." },
  { id: "reviews", label: "Open review comments", about: "Before the comments themselves", words: "Address each one, or say why not." },
  { id: "conflicts", label: "Merge conflicts", about: "After the list of files with conflicts", words: "In each one, keep what both sides meant." },
];

export const askWords = (asks: ButtonAsks, ask: ButtonAsk): string => asks[ask] ?? BUTTON_ASKS.find((each) => each.id === ask)!.words;

/** One line, bounded; empty words, or Vix Code's own, are none of the person's. */
export function withAsk(asks: ButtonAsks, ask: ButtonAsk, words: string): ButtonAsks {
  const clean = Array.from(words.replace(/\p{Cc}/gu, " ").replace(/\s+/gu, " ").trim()).slice(0, ASK_LIMIT).join("").trim();
  const { [ask]: _old, ...rest } = asks;
  return !clean || clean === askWords({}, ask) ? rest : { ...rest, [ask]: clean };
}

export function parseAsks(raw: string | null): ButtonAsks {
  try {
    const value = JSON.parse(raw ?? "{}") as Record<string, unknown> | null;
    return BUTTON_ASKS.reduce<ButtonAsks>((asks, { id }) => (typeof value?.[id] === "string" ? withAsk(asks, id, value[id]) : asks), {});
  } catch {
    return {};
  }
}
