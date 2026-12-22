// Answers the background's engine requests ({target: "mplens-engine", op, body,
// device}). Every extension message reaches this page too: ignore the rest.
//
// It listens at once and loads the engine (and the model runtime, ~600 KB of
// script) in the background: "ping" answers immediately, other requests wait
// for the engine. Loading it before listening left the background thinking
// the page was dead while it was still loading.
const engine = import("./engine.js");
engine.catch(() => {});

const trace = [];

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.target !== "mplens-engine") return;
  if (msg.op === "ping") { sendResponse({ ok: true }); return; }
  const t0 = Date.now();
  const done = (r) => {
    // timing trace of the last requests (health shows it), for tuning
    trace.push({ op: msg.op, n: (msg.body && msg.body.items || []).length, at: t0, ms: Date.now() - t0, from: msg.body && msg.body.from });
    if (trace.length > 60) trace.shift();
    sendResponse(r);
  };
  const fail = (e) => done({ error: String((e && e.message) || e), code: (e && e.code) || "error", restart: !!(e && e.restart) });
  engine.then((engineModule) => {
    const { operations } = engineModule;
    const op = operations[msg.op];
    if (!op) return fail(new Error("unknown operation " + msg.op));
    engineModule.setTextModel(msg.text || "", msg.device || "");
    return op(msg.body || {}, msg.device || "").then((r) => done(msg.op === "health" ? { ...r, trace } : r), fail);
  }, (e) => fail(new Error("the image model's page couldn't load its code: " + ((e && e.message) || e))));
  return true;
});
