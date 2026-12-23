import { clipAtWord } from "../model/treeText.ts";

/** A tree row's status line, cut at a word boundary (`clipAtWord`); whole while its row has keyboard focus, when it
 * may wrap (split.css: `.tree-line-clip` and `.tree-line-whole`); its tooltip says it whole for the pointer. */
export function TreeLine({ text, budget, className = "" }: { text: string; budget: number; className?: string }) {
  const clipped = clipAtWord(text, budget);
  if (clipped === text.trim()) return <span className={`truncate ${className}`}>{clipped}</span>;
  return (
    <>
      <span className={`tree-line-clip truncate ${className}`}>{clipped}</span>
      <span className={`tree-line-whole text-left whitespace-normal ${className}`}>{text}</span>
    </>
  );
}
