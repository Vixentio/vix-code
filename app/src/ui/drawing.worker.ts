// Draws one Mermaid diagram at a time, away from the window (ui/drawing.ts starts this and stops it when a drawing takes
// too long). Mermaid 13 draws without a page: words in, an SVG picture out.
import mermaid from "mermaid";

import type { Drawing, DrawingRequest } from "./drawing.ts";

self.onmessage = async (event: MessageEvent<DrawingRequest>) => {
  const { id, source, colours } = event.data;
  let drawing: Drawing | null = null;
  try {
    const { svg, width, height } = await mermaid.render(`diagram-${id}`, source, {
      config: { theme: "base", fontFamily: "Helvetica, Arial, sans-serif", fontSize: 14, themeVariables: colours },
    });
    drawing = { svg, width: Math.ceil(width), height: Math.ceil(height) };
  } catch { /* not a diagram Mermaid can read: its source is shown */ }
  self.postMessage({ id, drawing });
};
