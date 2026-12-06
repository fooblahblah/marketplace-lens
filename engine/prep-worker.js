// Fetches and prepares listing photos off the model page's thread (several of
// these run in parallel): {id, url} -> {id, rgb} (224x224 RGB, transferred) or
// {id, error}. See engine.js (prepPool) and preprocess.js.
import { prepare } from "./preprocess.js";

const FETCH_TIMEOUT_MS = 6000, MAX_IMAGE_BYTES = 8 * 1024 * 1024;

self.onmessage = async ({ data: { id, url } }) => {
  try {
    const r = await fetch(url, { credentials: "omit", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const blob = await r.blob();
    if (blob.size > MAX_IMAGE_BYTES) throw new Error("too large");
    const rgb = await prepare(blob);
    self.postMessage({ id, rgb }, [rgb.buffer]);
  } catch (e) {
    self.postMessage({ id, error: String((e && e.message) || e) });
  }
};
