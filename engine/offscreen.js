// Answers the background's engine requests ({target: "mplens-engine", op, body,
// device}). Every extension message reaches this page too: ignore the rest.
import { operations } from "./engine.js";

const trace = [];

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "mplens-engine") return;
  const op = operations[msg.op];
  if (!op) { sendResponse({ error: "unknown operation " + msg.op, code: "error" }); return; }
  const t0 = Date.now();
  const done = (r) => {
    // timing trace of the last requests (health shows it), for tuning
    trace.push({ op: msg.op, n: (msg.body && msg.body.items || []).length, at: t0, ms: Date.now() - t0, from: msg.body && msg.body.from });
    if (trace.length > 60) trace.shift();
    sendResponse(r);
  };
  op(msg.body || {}, msg.device || "").then((r) => done(msg.op === "health" ? { ...r, trace } : r),
    (e) => done({ error: String((e && e.message) || e), code: (e && e.code) || "error" }));
  return true;
});
