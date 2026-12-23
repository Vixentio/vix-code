// Draws the pictures of a terminal's output (pictures.ts) in an xterm: blank rows make room, and each row carries its
// slice of the picture, so it scrolls, clears and goes with the lines like text does. Everything through xterm's public
// functions: markers, and decorations over them.

import type { IDecoration, Terminal } from "@xterm/xterm";
import { windowOf } from "@vixentio/ui/window";
import { atPicture, pictureCells, type Pictures, type TerminalPicture } from "./pictures.ts";

const LABEL = "Picture a program printed";

/** Writes output into the terminal in order, pictures drawn in their place. */
export function pictureWriter(terminal: Terminal, node: HTMLElement, pictures: Pictures) {
  let waiting: { data: string; done?: () => void }[] = [];
  let busy = false;
  let closed = false;

  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));

  async function draw(picture: TerminalPicture) {
    const image = await decoded(picture, node);
    const screen = node.querySelector<HTMLElement>(".xterm-screen");
    // A full-screen program draws its own screen over and over: pictures belong to lines that stay.
    if (!image || closed || !screen || terminal.buffer.active.type !== "normal") return;
    const box = screen.getBoundingClientRect();
    const cell = { width: box.width / terminal.cols, height: box.height / terminal.rows };
    if (!(cell.width > 0) || !(cell.height > 0)) return;
    const left = Math.min(terminal.buffer.active.cursorX, terminal.cols - 1);
    const { cols, rows, drawn } = pictureCells(picture, cell, { cols: terminal.cols - left, rows: terminal.rows });
    await write("\n".repeat(rows - 1));
    if (closed) return;
    const { document, devicePixelRatio } = windowOf(node);
    for (let row = 0; row < rows; row += 1) {
      const marker = terminal.registerMarker(row - (rows - 1));
      const slice = marker && terminal.registerDecoration({ marker, x: left, width: cols, height: 1, layer: "top" });
      if (!slice) continue;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(cols * cell.width * devicePixelRatio));
      canvas.height = Math.max(1, Math.round(cell.height * devicePixelRatio));
      const across = canvas.width / (cols * cell.width);
      const down = canvas.height / cell.height;
      canvas.getContext("2d")?.drawImage(image, 0, -row * canvas.height, drawn.width * across, drawn.height * down);
      if (row === 0) {
        canvas.setAttribute("role", "img");
        canvas.setAttribute("aria-label", LABEL);
      } else canvas.setAttribute("aria-hidden", "true");
      show(slice, canvas);
    }
    // As iTerm2 leaves it: after the picture, on its last row.
    await write(`\x1b[${cols}C`);
  }

  async function run() {
    busy = true;
    for (let next = waiting.shift(); next && !closed; next = waiting.shift()) {
      let rest = next.data;
      for (let found = atPicture(rest); found && !closed; found = atPicture(rest)) {
        if (found.before) await write(found.before);
        const picture = pictures.get(found.id);
        if (picture) await draw(picture);
        // Let go to keep the others: a word where it was.
        else await write("\x1b[2m[picture]\x1b[0m");
        rest = found.after;
      }
      if (closed) return;
      await write(rest);
      next.done?.();
    }
    busy = false;
  }

  return {
    write(data: string, done?: () => void) {
      if (!busy && !atPicture(data)) { terminal.write(data, done); return; }
      waiting.push({ data, ...(done && { done }) });
      if (!busy) void run();
    },
    dispose() {
      closed = true;
      waiting = [];
    },
  };
}

/** Each row's box is xterm's; the slice fills it, also after the font or the window changes. */
function show(slice: IDecoration, canvas: HTMLCanvasElement) {
  slice.onRender((element) => {
    if (canvas.parentElement === element) return;
    canvas.className = "vix-terminal-picture";
    element.append(canvas);
  });
}

async function decoded(picture: TerminalPicture, node: HTMLElement): Promise<HTMLImageElement | null> {
  const { document, FileReader, Blob } = windowOf(node);
  const image = document.createElement("img");
  try {
    // The window's policy allows pictures from `data:` and nowhere else.
    image.src = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new Blob([picture.bytes as Uint8Array<ArrayBuffer>], { type: picture.type }));
    });
    await image.decode();
    return image;
  } catch {
    return null;
  }
}
