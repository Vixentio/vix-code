import { useEffect, useRef, useState } from "react";

import { MAX_MATH } from "../model/markdown.ts";

// Math in an agent's words. KaTeX (its own chunk, loaded with the first formula) reads the TeX and builds MathML nodes,
// which the webview draws itself: no HTML string, no styles, no fonts to ship. Its commands that would link, load a
// picture or write HTML are refused (`trust` throws), macros and sizes are bounded, and what can't be drawn is shown as
// it was written.

type Katex = typeof import("katex").default;
let loading: Promise<Katex> | null = null;

export function MathText({ tex, block = false }: { tex: string; block?: boolean }) {
  const holder = useRef<HTMLElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    let live = true;
    setDrawn(false);
    if (tex.length > MAX_MATH) return;
    loading ??= import("katex").then((module) => module.default);
    loading.then((katex) => {
      if (!live || !holder.current) return;
      try {
        katex.render(tex, holder.current, {
          output: "mathml", displayMode: block, throwOnError: true, strict: "ignore", maxExpand: 200, maxSize: 20,
          trust: () => { throw new Error("refused"); },
        });
        setDrawn(true);
      } catch { /* shown as written */ }
    }, () => { loading = null; });
    return () => { live = false; };
  }, [tex, block]);
  const source = drawn ? null : <code className="md-code">{tex}</code>;
  return block
    ? <div className="md-math" title={tex}>{source}<span ref={holder} hidden={!drawn} /></div>
    : <span className="md-math" title={tex}>{source}<span ref={holder} hidden={!drawn} /></span>;
}
