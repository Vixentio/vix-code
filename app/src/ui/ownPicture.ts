// The person's picture before it's sent: its middle square, drawn again at 512 px. Drawing keeps only pixels, so what the
// file said about itself (where and when it was taken) is gone. Rust checks and cleans the result again (profile.rs).
const SIDE = 512;
const FILE_BYTES = 40_000_000;

/** Null when it isn't a picture this window can read. */
export async function ownPicture(file: Blob, page: Document): Promise<Uint8Array | null> {
  if (file.size > FILE_BYTES) return null;
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" }).catch(() => null);
  if (!bitmap) return null;
  try {
    const from = Math.min(bitmap.width, bitmap.height);
    const side = Math.min(SIDE, from);
    const canvas = page.createElement("canvas");
    canvas.width = canvas.height = side;
    const pen = canvas.getContext("2d");
    if (!pen || !side) return null;
    pen.fillStyle = "white";
    pen.fillRect(0, 0, side, side);
    pen.imageSmoothingQuality = "high";
    pen.drawImage(bitmap, (bitmap.width - from) / 2, (bitmap.height - from) / 2, from, from, 0, 0, side, side);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
    return blob ? new Uint8Array(await blob.arrayBuffer()) : null;
  } finally {
    bitmap.close();
  }
}
