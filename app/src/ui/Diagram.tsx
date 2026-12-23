import { ChartNetwork, Code } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";

import { drawing, type Drawing } from "./drawing.ts";

// A Mermaid diagram in an agent's words. It's shown as a picture in an <img>, where an SVG runs no script, follows no
// link and loads nothing, whatever the source asked for; never as part of the page. Until it's drawn, and when it can't
// be, its source is there instead.

const root = () => document.documentElement;
const theme = () => root().dataset.theme ?? "";
function onTheme(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(root(), { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

/** Mermaid's colours, from the theme's tokens. */
function coloursNow(): Record<string, string> {
  const style = getComputedStyle(root());
  const of = (name: string) => style.getPropertyValue(`--vx-${name}`).trim();
  const text = of("text-primary"), box = of("surface-raised"), edge = of("border-control"), page = of("surface-content");
  return {
    background: page, mainBkg: box, primaryColor: box, secondaryColor: of("surface-chrome"), tertiaryColor: page,
    primaryTextColor: text, secondaryTextColor: text, tertiaryTextColor: text, textColor: text, nodeTextColor: text,
    primaryBorderColor: edge, nodeBorder: edge, lineColor: of("text-secondary"), edgeLabelBackground: page,
  };
}

export function Diagram({ source, code }: { source: string; code: (props: { note?: string; action?: ReactNode }) => ReactNode }) {
  const mode = useSyncExternalStore(onTheme, theme);
  const [drawn, setDrawn] = useState<Drawing | null | "drawing">("drawing");
  const [asSource, setAsSource] = useState(false);
  useEffect(() => {
    let live = true;
    void drawing(source, coloursNow()).then((next) => { if (live) setDrawn(next); }, () => { if (live) setDrawn(null); });
    return () => { live = false; };
  }, [source, mode]);
  const address = useMemo(() => (drawn && drawn !== "drawing" ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawn.svg)}` : null), [drawn]);
  if (drawn === "drawing") return code({});
  if (!drawn || !address) return code({ note: "Vix Code couldn’t draw this diagram, so here’s its source." });
  if (asSource) {
    return code({ action: <button type="button" className="md-copy" onClick={() => setAsSource(false)}><ChartNetwork aria-hidden size={12} />Diagram</button> });
  }
  return (
    <div className="md-codeblock">
      <div className="md-codeblock-bar">
        <span className="md-lang">Diagram</span>
        <button type="button" className="md-copy" onClick={() => setAsSource(true)}><Code aria-hidden size={12} />Source</button>
      </div>
      <div className="md-diagram"><img src={address} width={drawn.width} height={drawn.height} alt="Diagram. Its source has the same content as text." onError={() => setDrawn(null)} /></div>
    </div>
  );
}
