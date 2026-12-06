// Photo preparation for the in-browser image model, made to match the image
// service bit for bit: decode without colour management or EXIF rotation
// (Pillow does neither), resize to 224x224 with Pillow's bilinear filter
// (libImaging/Resample.c, fixed-point, horizontal pass first), then scale to
// [-1, 1]. Measured: embeddings match PyTorch's at cosine 1.000; the
// browser's own canvas resize only reached ~0.97, which flips decisions.

export const SIZE = 224;
const PRECISION_BITS = 22, ONE = 2 ** PRECISION_BITS, HALF = 2 ** (PRECISION_BITS - 1);

function coeffs(inSize, outSize) {
  const scale = inSize / outSize, filterscale = Math.max(scale, 1);
  const support = 1.0 * filterscale, ss = 1 / filterscale;
  const bounds = [], kk = [];
  for (let xx = 0; xx < outSize; xx++) {
    const center = (xx + 0.5) * scale;
    let xmin = Math.trunc(center - support + 0.5); if (xmin < 0) xmin = 0;
    let xmax = Math.trunc(center + support + 0.5); if (xmax > inSize) xmax = inSize;
    xmax -= xmin;
    const k = new Float64Array(xmax);
    let ww = 0;
    for (let x = 0; x < xmax; x++) {
      const t = Math.abs((x + xmin - center + 0.5) * ss);
      k[x] = t < 1 ? 1 - t : 0;
      ww += k[x];
    }
    const ki = new Float64Array(xmax);      // normalized, then fixed point (normalize_coeffs_8bpc)
    for (let x = 0; x < xmax; x++) {
      const w = ww !== 0 ? k[x] / ww : k[x];
      ki[x] = w < 0 ? Math.trunc(-0.5 + w * ONE) : Math.trunc(0.5 + w * ONE);
    }
    bounds.push([xmin, xmax]); kk.push(ki);
  }
  return { bounds, kk };
}

const clip8 = (v) => { v = Math.floor(v / ONE); return v < 0 ? 0 : v > 255 ? 255 : v; };

// rgb: Uint8Array RGB (3 per pixel), w x h -> Uint8Array RGB, SIZE x SIZE
export function pilResize(rgb, w, h) {
  let src = rgb, sw = w;
  if (w !== SIZE) {
    const { bounds, kk } = coeffs(w, SIZE);
    const out = new Uint8Array(SIZE * h * 3);
    for (let y = 0; y < h; y++) {
      for (let xx = 0; xx < SIZE; xx++) {
        const [xmin, n] = bounds[xx], k = kk[xx];
        let r = HALF, g = HALF, b = HALF;
        for (let x = 0; x < n; x++) {
          const p = (y * w + xmin + x) * 3;
          r += src[p] * k[x]; g += src[p + 1] * k[x]; b += src[p + 2] * k[x];
        }
        const o = (y * SIZE + xx) * 3;
        out[o] = clip8(r); out[o + 1] = clip8(g); out[o + 2] = clip8(b);
      }
    }
    src = out; sw = SIZE;
  }
  if (h !== SIZE) {
    const { bounds, kk } = coeffs(h, SIZE);
    const out = new Uint8Array(SIZE * SIZE * 3);
    for (let yy = 0; yy < SIZE; yy++) {
      const [ymin, n] = bounds[yy], k = kk[yy];
      for (let x = 0; x < sw; x++) {
        let r = HALF, g = HALF, b = HALF;
        for (let y = 0; y < n; y++) {
          const p = ((ymin + y) * sw + x) * 3;
          r += src[p] * k[y]; g += src[p + 1] * k[y]; b += src[p + 2] * k[y];
        }
        const o = (yy * SIZE + x) * 3;
        out[o] = clip8(r); out[o + 1] = clip8(g); out[o + 2] = clip8(b);
      }
    }
    src = out;
  }
  return src;
}

// Blob -> { rgb, w, h, bmp }
export async function decode(blob) {
  let bmp;
  try {
    bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none", imageOrientation: "none" });
  } catch {
    bmp = await createImageBitmap(blob, { colorSpaceConversion: "none", premultiplyAlpha: "none" });
  }
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext("2d");
  ctx.drawImage(bmp, 0, 0);
  const rgba = ctx.getImageData(0, 0, bmp.width, bmp.height).data;
  const rgb = new Uint8Array(bmp.width * bmp.height * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) { rgb[j] = rgba[i]; rgb[j + 1] = rgba[i + 1]; rgb[j + 2] = rgba[i + 2]; }
  return { rgb, w: bmp.width, h: bmp.height, bmp };
}

// Blob -> 224x224 RGB, as the service prepares it
export async function prepare(blob) {
  const d = await decode(blob);
  const out = pilResize(d.rgb, d.w, d.h);
  d.bmp.close?.();
  return out;
}

// list of 224x224 RGB -> Float32Array [n,3,224,224] data, (x/255 - 0.5) / 0.5
export function pixelData(list) {
  const plane = SIZE * SIZE, data = new Float32Array(list.length * 3 * plane);
  list.forEach((rgb, n) => {
    const base = n * 3 * plane;
    for (let i = 0; i < plane; i++) {
      data[base + i] = (rgb[i * 3] / 255 - 0.5) / 0.5;
      data[base + plane + i] = (rgb[i * 3 + 1] / 255 - 0.5) / 0.5;
      data[base + 2 * plane + i] = (rgb[i * 3 + 2] / 255 - 0.5) / 0.5;
    }
  });
  return data;
}
