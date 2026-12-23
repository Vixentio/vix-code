// To do: requests written now and started later (the board's first column). Each is the person's own words for one
// project, kept in this window's storage on this computer; nothing is sent until it's started from New request.

export interface Todo {
  id: string;
  project: string;
  text: string;
  at: number;
}

export const TODO_KEY = "vix.todo";
export const TODO_LIMITS = { count: 200, /** One draft's characters: a request's most. */ length: 20_000, /** All of them together. */ total: 800_000 } as const;
export const TODO_FULL = "To do is full. Start or delete a draft first.";

const chars = (list: readonly Todo[]) => list.reduce((sum, todo) => sum + todo.text.length, 0);

/** With one more, at the top; null when there's no room (nothing is ever dropped to make some). */
export function addTodo(list: readonly Todo[], todo: Todo): readonly Todo[] | null {
  const text = todo.text.trim().slice(0, TODO_LIMITS.length);
  if (!text) return list;
  if (list.length >= TODO_LIMITS.count || chars(list) + text.length > TODO_LIMITS.total) return null;
  return [{ ...todo, text }, ...list];
}

/** New words for one; blank words leave it as it was (Delete removes it). */
export function editTodo(list: readonly Todo[], id: string, words: string): readonly Todo[] {
  const text = words.trim().slice(0, TODO_LIMITS.length);
  const current = list.find((todo) => todo.id === id);
  if (!current || !text || current.text === text) return list;
  return list.map((todo) => (todo.id === id ? { ...todo, text } : todo));
}

export const removeTodo = (list: readonly Todo[], id: string): readonly Todo[] => (list.some((todo) => todo.id === id) ? list.filter((todo) => todo.id !== id) : list);
export const forgetTodos = (list: readonly Todo[], project: string): readonly Todo[] => (list.some((todo) => todo.project === project) ? list.filter((todo) => todo.project !== project) : list);

/** The saved drafts, checked; anything it can't read is left out. */
export function parseTodos(raw: string | null): readonly Todo[] {
  if (!raw) return [];
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const seen = new Set<string>();
    return list.filter((todo): todo is Todo => {
      const fine = !!todo && typeof todo.id === "string" && !!todo.id && !seen.has(todo.id) && typeof todo.project === "string" && !!todo.project
        && typeof todo.text === "string" && !!todo.text.trim() && todo.text.length <= TODO_LIMITS.length && Number.isFinite(todo.at);
      if (fine) seen.add(todo.id);
      return fine;
    }).slice(0, TODO_LIMITS.count).map(({ id, project, text, at }) => ({ id, project, text, at }));
  } catch {
    return [];
  }
}
