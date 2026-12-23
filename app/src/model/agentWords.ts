// What an agent says to a person is shown whole. The engine bounds a message at 100,000 characters and says so where it
// stops (`AgentWords`); this is the window's own bound behind it, past anything the engine sends, and it says so too:
// words are never cut silently. Pure.

/** UTF-16 units: a message of the engine's longest (each character at most two units) and its last line always fit. */
export const AGENT_WORDS_LIMIT = 210_000;

/** Agent text from the engine: a string whole, or cut with a last line that says so; "" for anything else. */
export function agentWords(value: unknown, limit = AGENT_WORDS_LIMIT): string {
  if (typeof value !== "string") return "";
  if (value.length <= limit) return value;
  // Never half of a character.
  const end = /[\uD800-\uDBFF]/u.test(value.charAt(limit - 1)) ? limit - 1 : limit;
  return `${value.slice(0, end)}\n\n… (${value.length - end} more characters aren't shown.)`;
}
