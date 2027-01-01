/** Downscale to max 1568px and re-encode JPEG unless it's already small (what the model is
 *  shown); null = keep the file as it is. Browser only. */
export async function downscaleImage(f: File): Promise<Blob | null> {
  const MAX = 1568;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    if (scale === 1 && f.size < 300_000) {
      bmp.close?.();
      return null;
    }
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    return await new Promise<Blob | null>((ok) => c.toBlob(ok, 'image/jpeg', 0.85));
  } catch {
    return null;
  }
}

/** A picked file as it goes to the brain: a photo made small, anything else as it is. */
export async function readied(f: File): Promise<{ blob: Blob; name: string; mime: string }> {
  const name = f.name || 'file';
  const mime = f.type || 'application/octet-stream';
  if (/^image\//i.test(mime) && mime !== 'image/gif' && mime !== 'image/svg+xml') {
    const small = await downscaleImage(f);
    if (small)
      return { blob: small, name: `${name.replace(/\.[^.]*$/, '')}.jpg`, mime: 'image/jpeg' };
  }
  return { blob: f, name, mime };
}
