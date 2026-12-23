import { windowOf } from "@vixentio/ui/window";
import { Button, SCRIM, SHEET } from "@vixentio/ui";
import { ArrowUpRight, Eraser, Square, Type, Undo2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";

import { arrowHead, cover, dragged, marksWords, pixelArea, strokeUnit, TEXT_CHARS, type Mark, type MarkTool, type Point } from "../model/markup.ts";
import { useDialogFocus } from "./dialogFocus.ts";

// Mark up an attached picture (model/markup.ts): draws on a copy at the picture's own size. What Done answers is that
// copy, drawn again from the pixels on screen, so a covered area is gone from the file and nothing the file carried
// besides its pixels (where and when it was taken) comes along.

const TOOLS: { tool: MarkTool; name: string; hint: string; Icon: typeof Square }[] = [
  { tool: "arrow", name: "Arrow", hint: "Drag to point at something", Icon: ArrowUpRight },
  { tool: "box", name: "Box", hint: "Drag around something", Icon: Square },
  { tool: "text", name: "Text", hint: "Click where the words go", Icon: Type },
  { tool: "blur", name: "Blur", hint: "Drag over what the agent shouldn’t see: it’s removed from the picture", Icon: Eraser },
];

/** Bigger pictures are drawn at this long side: an agent reads a screenshot, not a poster. */
const LONG_SIDE = 8_192;

const fontOf = (unit: number) => `600 ${unit * 7}px Inter, system-ui, sans-serif`;

function draw(canvas: HTMLCanvasElement, picture: ImageBitmap, marks: readonly Mark[], ink: { line: string; edge: string }) {
  const g = canvas.getContext("2d", { willReadFrequently: true })!;
  const { width, height } = canvas;
  g.clearRect(0, 0, width, height);
  g.drawImage(picture, 0, 0, width, height);
  // Covered areas change the pixels themselves, under every other mark.
  for (const mark of marks) {
    const area = mark.kind === "blur" ? pixelArea(mark.area, width, height) : null;
    if (mark.kind !== "blur" || !area) continue;
    const pixels = g.getImageData(area.x, area.y, area.width, area.height);
    cover(pixels.data, area.width, area.height, mark.seed);
    g.putImageData(pixels, area.x, area.y);
  }
  const unit = strokeUnit(width, height);
  g.lineCap = "round";
  g.lineJoin = "round";
  g.font = fontOf(unit);
  g.textBaseline = "top";
  // Each mark twice: a wider edge that shows on any picture, then its line.
  for (const mark of marks) {
    for (const [colour, lineWidth] of [[ink.edge, unit * 2], [ink.line, unit]] as const) {
      g.strokeStyle = colour;
      g.fillStyle = ink.line;
      g.lineWidth = lineWidth;
      if (mark.kind === "box") g.strokeRect(mark.area.x, mark.area.y, mark.area.width, mark.area.height);
      if (mark.kind === "arrow") {
        const [a, b] = arrowHead(mark.from, mark.to, unit * 6);
        g.beginPath();
        g.moveTo(mark.from.x, mark.from.y);
        g.lineTo(mark.to.x, mark.to.y);
        g.moveTo(a.x, a.y);
        g.lineTo(mark.to.x, mark.to.y);
        g.lineTo(b.x, b.y);
        g.stroke();
      }
      if (mark.kind === "text") {
        if (colour === ink.edge) g.strokeText(mark.text, mark.at.x, mark.at.y);
        else g.fillText(mark.text, mark.at.x, mark.at.y);
      }
    }
  }
}

function inkOf(element: Element) {
  const style = windowOf(element).getComputedStyle(element);
  return { line: style.getPropertyValue("--vx-danger").trim() || "red", edge: "white" };
}

export function MarkupSheet({ name, load, marks: before, onDone, onClose }: {
  name: string;
  /** The picture without marks, as its own copy holds it. */
  load: () => Promise<Blob>;
  marks: readonly Mark[];
  /** Keeps the marked copy; why it couldn't, or null. */
  onDone: (picture: Blob, marks: Mark[]) => Promise<string | null>;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const trap = useDialogFocus(box);
  const [picture, setPicture] = useState<ImageBitmap | null>(null);
  const [marks, setMarks] = useState<Mark[]>([...before]);
  const [tool, setTool] = useState<MarkTool>("arrow");
  const [drag, setDrag] = useState<{ from: Point; to: Point; seed: number } | null>(null);
  const [writing, setWriting] = useState<{ at: Point; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const loader = useRef(load);

  useEffect(() => {
    let live = true;
    loader.current().then((blob) => createImageBitmap(blob)).then((bitmap) => { if (live) setPicture(bitmap); else bitmap.close(); },
      () => { if (live) setProblem("Vix Code couldn’t open this picture."); });
    return () => { live = false; };
  }, []);

  const unit = picture ? strokeUnit(picture.width, picture.height) : 2;
  const preview = drag && tool !== "text" ? dragged(tool, drag.from, drag.to, unit, drag.seed) : null;
  useEffect(() => {
    const element = canvas.current;
    if (!element || !picture) return;
    const scale = Math.min(1, LONG_SIDE / Math.max(picture.width, picture.height));
    const width = Math.max(1, Math.round(picture.width * scale)), height = Math.max(1, Math.round(picture.height * scale));
    if (element.width !== width) element.width = width;
    if (element.height !== height) element.height = height;
    draw(element, picture, preview ? [...marks, preview] : marks, inkOf(element));
  }, [picture, marks, preview]);

  const pointOf = (event: PointerEvent): Point => {
    const element = canvas.current!;
    const rect = element.getBoundingClientRect();
    return { x: ((event.clientX - rect.left) / rect.width) * element.width, y: ((event.clientY - rect.top) / rect.height) * element.height };
  };
  const write = useCallback(() => {
    if (writing?.text.trim()) setMarks((all) => [...all, { kind: "text", at: writing.at, text: writing.text.trim() }]);
    setWriting(null);
  }, [writing]);
  const undo = () => setMarks((all) => all.slice(0, -1));
  const done = async () => {
    const element = canvas.current;
    if (!element || !picture || busy) return;
    const all: Mark[] = writing?.text.trim() ? [...marks, { kind: "text", at: writing.at, text: writing.text.trim() }] : marks;
    setBusy(true);
    setProblem(null);
    draw(element, picture, all, inkOf(element));
    const blob = await new Promise<Blob | null>((resolve) => element.toBlob(resolve, "image/png"));
    const failed = blob ? await onDone(blob, [...all]) : "Vix Code couldn’t save the marked picture.";
    setBusy(false);
    if (failed) setProblem(failed);
    else onClose();
  };
  const chosen = TOOLS.find((each) => each.tool === tool)!;
  return (
    <div className={`fixed inset-0 z-50 flex items-center justify-center p-8 ${SCRIM}`}>
      <div ref={box} role="dialog" aria-modal="true" aria-labelledby="markup-title"
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); if (writing) setWriting(null); else if (!busy) onClose(); return; }
          if (!writing && event.key.toLowerCase() === "z" && (event.metaKey || event.ctrlKey) && !event.shiftKey) { event.preventDefault(); undo(); return; }
          trap(event);
        }}
        className={`flex max-h-full min-h-0 w-full max-w-[1040px] flex-col overflow-hidden ${SHEET}`}>
        <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-3 py-2">
          <h2 id="markup-title" className="min-w-0 max-w-64 truncate px-1 font-medium" title={name}>Mark up {name}</h2>
          <div role="radiogroup" aria-label="Tool" className="flex items-center gap-0.5 rounded-control bg-fill p-0.5"
            onKeyDown={(event) => {
              const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
              if (!step) return;
              event.preventDefault();
              const next = TOOLS[(TOOLS.indexOf(chosen) + step + TOOLS.length) % TOOLS.length]!;
              setTool(next.tool);
              event.currentTarget.querySelector<HTMLElement>(`[data-tool='${next.tool}']`)?.focus();
            }}>
            {TOOLS.map(({ tool: each, name: label, hint, Icon }) => (
              <button key={each} type="button" role="radio" data-tool={each} aria-checked={tool === each} tabIndex={tool === each ? 0 : -1} title={hint}
                onClick={() => { write(); setTool(each); }}
                className={`flex h-6 items-center gap-1.5 rounded-control px-2 text-xs ${tool === each ? "bg-surface-raised text-fg" : "text-fg-secondary hover:text-fg"}`}>
                <Icon size={13} aria-hidden />{label}
              </button>
            ))}
          </div>
          <Button size="sm" variant="plain" aria-label="Undo the last mark" title="Undo the last mark" disabled={!marks.length} onClick={undo}><Undo2 size={13} />Undo</Button>
          <span className="ml-auto flex items-center gap-2">
            <Button disabled={busy} onClick={onClose}>Cancel</Button>
            <Button variant="primary" disabled={busy || !picture || (!marks.length && !writing?.text.trim() && !before.length)} onClick={() => void done()}>{busy ? "Saving…" : "Done"}</Button>
          </span>
        </div>
        <div className="relative flex min-h-64 flex-1 items-center justify-center overflow-hidden bg-surface-chrome p-4">
          {picture ? (
            <canvas ref={canvas} role="img" aria-label={`${name}: ${marksWords(marks)}`}
              className={`block max-h-[calc(100vh-220px)] max-w-full touch-none border border-hairline ${tool === "text" ? "cursor-text" : "cursor-crosshair"}`}
              onPointerDown={(event) => {
                if (event.button !== 0 || busy) return;
                event.preventDefault();
                const at = pointOf(event);
                if (tool === "text") { write(); setWriting({ at, text: "" }); return; }
                if (event.nativeEvent.isTrusted) event.currentTarget.setPointerCapture(event.pointerId);
                setDrag({ from: at, to: at, seed: crypto.getRandomValues(new Uint32Array(1))[0]! });
              }}
              onPointerMove={(event) => { if (drag) setDrag({ ...drag, to: pointOf(event) }); }}
              onPointerUp={() => { if (preview) setMarks((all) => [...all, preview]); setDrag(null); }}
              onPointerCancel={() => setDrag(null)} />
          ) : <p className="text-fg-secondary">{problem ? "" : "Opening…"}</p>}
          {writing && canvas.current && <Words canvas={canvas.current} at={writing.at} text={writing.text} change={(text) => setWriting({ ...writing, text })} done={write} />}
        </div>
        <div className="flex min-h-9 items-center gap-3 border-t border-hairline px-4 py-2 text-xs text-fg-secondary">
          {problem ? <p role="alert" className="text-danger">{problem}</p> : <p>{chosen.hint}. The agent gets only the marked copy; your picture isn’t changed.</p>}
          <p role="status" className="ml-auto shrink-0 text-fg-tertiary">{marksWords(marks)}</p>
        </div>
      </div>
    </div>
  );
}

/** The words being written, over the place they'll be drawn. */
function Words({ canvas, at, text, change, done }: { canvas: HTMLCanvasElement; at: Point; text: string; change: (text: string) => void; done: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const element = field.current;
    const parent = canvas.parentElement;
    if (!element || !parent) return;
    const rect = canvas.getBoundingClientRect(), room = parent.getBoundingClientRect();
    const scale = rect.width / canvas.width;
    element.style.left = `${Math.min(rect.left - room.left + at.x * scale, room.width - 190)}px`;
    element.style.top = `${rect.top - room.top + at.y * scale}px`;
    element.focus();
  }, [canvas, at]);
  return (
    <input ref={field} aria-label="Words on the picture" value={text} maxLength={TEXT_CHARS} placeholder="Type, then press Return"
      onChange={(event) => change(event.target.value)} onBlur={done}
      onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); done(); } }}
      className="absolute h-7 w-44 rounded-control border border-control bg-surface-content px-2 text-[13px] text-fg shadow-raised" />
  );
}
