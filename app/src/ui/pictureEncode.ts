// Draws a picture and saves it again for guidance (model/guidancePictures.ts): a canvas keeps only pixels, so whatever
// metadata the file carried (where and when it was taken, the camera, comments) is gone. PNG first; JPEG, then a smaller
// JPEG, when PNG is over the server's 5 MB. Rust checks the result again before it uploads anything.
import { nextEncoding, PICTURE_BYTES, type Encoding, type PictureType } from "../model/guidancePictures.ts";

/** Pictures larger than this on their long side are drawn at this size: an agent reads a screenshot, not a poster. */
const LONG_SIDE = 4_096;

function canvasBlob(canvas: HTMLCanvasElement, encoding: Encoding): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("encode"))), encoding.type, encoding.quality));
}

export async function encodePicture(bytes: ArrayBuffer): Promise<{ type: PictureType; bytes: Uint8Array }> {
  const bitmap = await createImageBitmap(new Blob([bytes]));
  try {
    const fit = Math.min(1, LONG_SIDE / Math.max(bitmap.width, bitmap.height, 1));
    let encoding = nextEncoding(null);
    let last: { type: PictureType; bytes: Uint8Array } | null = null;
    for (let tries = 0; encoding; tries++) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * fit * encoding.scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * fit * encoding.scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("canvas");
      if (encoding.type === "image/jpeg") {
        // JPEG has no transparency: what was clear reads as white, as a screenshot's page would.
        context.fillStyle = "white";
        context.fillRect(0, 0, canvas.width, canvas.height);
      }
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await canvasBlob(canvas, encoding);
      last = { type: encoding.type, bytes: new Uint8Array(await blob.arrayBuffer()) };
      if (last.bytes.length <= PICTURE_BYTES) return last;
      encoding = nextEncoding(encoding, last.bytes.length, tries + 1);
    }
    return last!;
  } finally {
    bitmap.close();
  }
}
