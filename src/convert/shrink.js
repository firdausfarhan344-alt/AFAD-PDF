/**
 * Make files smaller: re-encode images, pack anything into a ZIP.
 */
import JSZip from 'jszip';
import { baseName } from '../lib/util.js';
import { canvasToBytes } from '../lib/render.js';

const EXT = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

/**
 * Resize (keeping proportions) and re-encode one image.
 * opts: { format: 'jpeg'|'webp'|'keep', quality: 0..1, maxSide: px or 0 }
 * Returns { name, bytes, mime, before }. Never returns a bigger file than
 * the original when nothing else changed.
 */
export async function compressImage(file, { format = 'jpeg', quality = 0.7, maxSide = 0 } = {}) {
  const original = new Uint8Array(await file.arrayBuffer());
  let bmp;
  try {
    bmp = await createImageBitmap(new Blob([original], { type: file.type || 'image/*' }));
  } catch {
    throw new Error(`"${file.name}" could not be opened as an image.`);
  }
  const k = maxSide && Math.max(bmp.width, bmp.height) > maxSide ? maxSide / Math.max(bmp.width, bmp.height) : 1;
  const w = Math.max(1, Math.round(bmp.width * k));
  const h = Math.max(1, Math.round(bmp.height * k));
  let mime = format === 'webp' ? 'image/webp' : format === 'keep' ? (EXT[file.type] ? file.type : 'image/png') : 'image/jpeg';

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (mime === 'image/jpeg') { // JPEG has no transparency: put the image on white
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close?.();
  let bytes = await canvasToBytes(canvas, mime, quality);
  // some browsers silently fall back to PNG for unsupported types
  if (mime === 'image/webp' && !(bytes[8] === 0x57 && bytes[9] === 0x45)) {
    mime = 'image/jpeg';
    bytes = await canvasToBytes(canvas, mime, quality);
  }
  canvas.width = canvas.height = 0;

  const sameType = mime === file.type;
  if (bytes.length >= original.length && (k === 1 || sameType)) {
    return { name: file.name, bytes: original, mime: file.type || mime, before: original.length };
  }
  return { name: `${baseName(file.name)}-small.${EXT[mime]}`, bytes, mime, before: original.length };
}

/** Pack files into one ZIP. level: 1 (fast) .. 9 (smallest). */
export async function zipAll(files, level = 9, onProgress) {
  if (!files.length) throw new Error('Add at least one file.');
  const zip = new JSZip();
  const used = new Set();
  for (const f of files) {
    let name = f.name;
    for (let i = 2; used.has(name.toLowerCase()); i++) name = f.name.replace(/(\.[^.]+)?$/, ` (${i})$1`);
    used.add(name.toLowerCase());
    zip.file(name, f.bytes);
  }
  return zip.generateAsync(
    { type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level } },
    (meta) => onProgress?.(meta.percent / 100),
  );
}
