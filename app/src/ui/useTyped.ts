import { useState } from "react";

import { comments } from "../typedWords.ts";

/** The words in a comment box, kept by its place while they're unsent: leaving the page, or moving it to a window of its
 *  own, doesn't lose them. */
export function useTyped(place: string) {
  const [text, show] = useState(() => comments.get(place) ?? "");
  return [text, (words: string) => {
    if (words) comments.set(place, words);
    else comments.delete(place);
    show(words);
  }] as const;
}
