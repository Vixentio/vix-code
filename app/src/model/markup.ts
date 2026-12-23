// Marking up an attached picture before it's sent (gap 3.6): arrows, boxes, words and covered areas, in the picture's
// own pixels. Pure: the drawing itself is ui/MarkupSheet.tsx's. A covered area keeps nothing of what was under it: every
// pixel in it is replaced by one drawn from the area's single average colour and noise that has nothing to do with the
// picture, so there's nothing to sharpen or guess back, as there would be under a plain blur or a mosaic.

export type MarkTool = "arrow" | "box" | "text" | "blur";

export interface Point { x: number; y: number }
export interface Area { x: number; y: number; width: number; height: number }

export type Mark =
  | { kind: "arrow"; from: Point; to: Point }
  | { kind: "box"; area: Area }
  | { kind: "text"; at: Point; text: string }
  /** `seed` for its noise, so it looks the same each time it's drawn. */
  | { kind: "blur"; area: Area; seed: number };

export const TEXT_CHARS = 200;

export const areaOf = (from: Point, to: Point): Area =>
  ({ x: Math.min(from.x, to.x), y: Math.min(from.y, to.y), width: Math.abs(to.x - from.x), height: Math.abs(to.y - from.y) });

/** Whole pixels inside the picture that hold all of `area`; null when none do. */
export function pixelArea(area: Area, width: number, height: number): Area | null {
  const x = Math.max(0, Math.floor(area.x)), y = Math.max(0, Math.floor(area.y));
  const right = Math.min(width, Math.ceil(area.x + area.width)), bottom = Math.min(height, Math.ceil(area.y + area.height));
  return right > x && bottom > y ? { x, y, width: right - x, height: bottom - y } : null;
}

/** The mark a drag makes, or null for one too small to be meant. `unit`: a line's width in this picture. */
export function dragged(tool: Exclude<MarkTool, "text">, from: Point, to: Point, unit: number, seed = 0): Mark | null {
  const area = areaOf(from, to);
  if (tool === "arrow") return Math.hypot(area.width, area.height) < unit * 3 ? null : { kind: "arrow", from, to };
  if (area.width < unit * 2 || area.height < unit * 2) return null;
  return tool === "box" ? { kind: "box", area } : { kind: "blur", area, seed };
}

/** A line's width for a picture this big: about 3 points when it fills a window. */
export const strokeUnit = (width: number, height: number) => Math.max(2, Math.round(Math.max(width, height) / 260));

/** The two ends of an arrow's head. */
export function arrowHead(from: Point, to: Point, size: number): [Point, Point] {
  const angle = Math.atan2(to.y - from.y, to.x - from.x);
  const end = (turn: number) => ({ x: to.x - size * Math.cos(angle + turn), y: to.y - size * Math.sin(angle + turn) });
  return [end(Math.PI / 6), end(-Math.PI / 6)];
}

/** Numbers in [0, 1) from a seed (mulberry32). */
export function noise(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** Covers the whole of these RGBA pixels (one area cut from the picture), soft like a blur. */
export function cover(pixels: Uint8ClampedArray, width: number, height: number, seed: number) {
  let r = 0, g = 0, b = 0;
  const count = width * height;
  for (let i = 0; i < pixels.length; i += 4) { r += pixels[i]!; g += pixels[i + 1]!; b += pixels[i + 2]!; }
  const average = [r / count, g / count, b / count];
  // A coarse grid of light and dark, blended between its points.
  const step = Math.max(6, Math.round(Math.min(width, height) / 3));
  const columns = Math.ceil(width / step) + 2, rows = Math.ceil(height / step) + 2;
  const random = noise(seed);
  const grid = Array.from({ length: columns * rows }, () => (random() - 0.5) * 44);
  for (let y = 0; y < height; y += 1) {
    const gy = Math.floor(y / step), fy = y / step - gy;
    for (let x = 0; x < width; x += 1) {
      const gx = Math.floor(x / step), fx = x / step - gx;
      const at = gy * columns + gx;
      const top = grid[at]! * (1 - fx) + grid[at + 1]! * fx;
      const bottom = grid[at + columns]! * (1 - fx) + grid[at + columns + 1]! * fx;
      const shade = top * (1 - fy) + bottom * fy;
      const i = (y * width + x) * 4;
      pixels[i] = average[0]! + shade;
      pixels[i + 1] = average[1]! + shade;
      pixels[i + 2] = average[2]! + shade;
      pixels[i + 3] = 255;
    }
  }
}

/** "Screenshot 1 marked.png": a PNG whatever the picture was, and never "marked marked". */
export function markedName(name: string): string {
  const stem = name.replace(/\.[a-z0-9]+$/iu, "").replace(/ marked$/u, "");
  return `${[...stem].slice(0, 100).join("")} marked.png`;
}

/** What the marks are, for a screen reader: "2 arrows, 1 covered area". */
export function marksWords(marks: readonly Mark[]): string {
  const names: Record<MarkTool, [string, string]> = { arrow: ["arrow", "arrows"], box: ["box", "boxes"], text: ["text", "texts"], blur: ["covered area", "covered areas"] };
  const parts = (Object.keys(names) as MarkTool[]).flatMap((kind) => {
    const count = marks.filter((mark) => mark.kind === kind).length;
    return count ? [`${count} ${names[kind][count === 1 ? 0 : 1]}`] : [];
  });
  return parts.join(", ") || "No marks";
}
