// Pictures for the author's AIs (js/views/ai-connect.js): whatever image the author picks is cropped to a square in the
// middle and shrunk to PICTURE_SIZE pixels before it's kept, so each one takes a few kilobytes in their cloud.

/** Width and height of a kept picture: twice the largest size it's shown at (the 36px pill), for sharp screens. */
export const PICTURE_SIZE = 96;
/** The most a kept picture may take, as a data: URL. */
export const PICTURE_MAX_CHARS = 24_000;

/**
 * The square in the middle of an image: where to cut it from.
 * @returns {{ sx: number, sy: number, side: number }}
 */
export function centerSquare(width, height) {
  const side = Math.min(width, height);
  return { sx: Math.round((width - side) / 2), sy: Math.round((height - side) / 2), side };
}

/**
 * Turns an image file into a small square picture.
 * @param {Blob} file
 * @returns {Promise<string>} a data: URL (WebP, or JPEG where the browser can't make WebP)
 */
export async function shrinkPicture(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error("That isn't a picture. Choose a PNG, JPEG, GIF or WebP file.");
  if (file.size > 20 * 1024 * 1024) throw new Error("That picture is too big to open (over 20 MB).");
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Couldn't open that picture. Try a PNG or JPEG.");
  }
  const { sx, sy, side } = centerSquare(bitmap.width, bitmap.height);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = PICTURE_SIZE;
  const g = canvas.getContext("2d");
  g.imageSmoothingQuality = "high";
  g.fillStyle = "#fff"; // transparent parts on white: JPEG has no transparency
  g.fillRect(0, 0, PICTURE_SIZE, PICTURE_SIZE);
  g.drawImage(bitmap, sx, sy, side, side, 0, 0, PICTURE_SIZE, PICTURE_SIZE);
  bitmap.close?.();
  for (const quality of [0.85, 0.7, 0.5]) {
    let url = canvas.toDataURL("image/webp", quality);
    if (!url.startsWith("data:image/webp")) url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= PICTURE_MAX_CHARS) return url;
  }
  throw new Error("Couldn't make that picture small enough. Try a simpler one.");
}
