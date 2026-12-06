// Answers the background's engine requests ({target: "mplens-engine", op, body,
// device}). Every extension message reaches this page too: ignore the rest.
import { operations } from "./engine.js";

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "mplens-engine") return;
  const op = operations[msg.op];
  if (!op) { sendResponse({ error: "unknown operation " + msg.op, code: "error" }); return; }
  op(msg.body || {}, msg.device || "").then(sendResponse,
    (e) => sendResponse({ error: String((e && e.message) || e), code: (e && e.code) || "error" }));
  return true;
});
