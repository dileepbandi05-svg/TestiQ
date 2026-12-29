import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

/** Compares two pictures. Where one is larger, the extra part counts as different. */
export function comparePictures(baseline: Buffer, actual: Buffer): { percent: number; pixels: number; resized?: string; difference: Buffer } {
  const [a, b] = [PNG.sync.read(baseline), PNG.sync.read(actual)];
  const [width, height] = [Math.max(a.width, b.width), Math.max(a.height, b.height)];
  const out = new PNG({ width, height });
  const same = a.width === b.width && a.height === b.height;
  // The threshold ignores differences that nobody can see. Smoothed edges of letters are ignored as well.
  let pixels = pixelmatch(same ? a.data : canvas(a, width, height), same ? b.data : canvas(b, width, height), out.data, width, height, { threshold: 0.1 });
  if (!same) pixels = Math.max(pixels, 1);
  return {
    pixels, percent: pixels / (width * height) * 100, difference: PNG.sync.write(out),
    ...(!same && { resized: `The page is now ${b.width} × ${b.height}, the approved picture is ${a.width} × ${a.height}.` }),
  };
}

/** Puts a picture on a larger area in a colour that pages hardly use, so that the extra part differs from any page. */
function canvas(png: PNG, width: number, height: number): Buffer {
  const data = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.writeUInt32BE(0xff00ffff, i);
  for (let y = 0; y < png.height; y++) png.data.copy(data, y * width * 4, y * png.width * 4, (y + 1) * png.width * 4);
  return data;
}
