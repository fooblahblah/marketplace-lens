// Minimal Chrome DevTools Protocol driver for the extension's tests.
// Launches headless Chrome with a throwaway profile, loads the unpacked
// extension through CDP (Extensions.loadUnpacked), and gives helpers to open
// targets and evaluate code in them. No dependencies (Node's child_process).
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// profile: a directory to keep between runs (e.g. so a downloaded model stays
// cached); default a throwaway one
export async function launch({ extension, chrome = process.env.MPLENS_CHROME || "/usr/bin/google-chrome-stable", args = [],
                               profile: keep } = {}) {
  const profile = keep || mkdtempSync(join(process.env.MPLENS_TEST_TMP || tmpdir(), "mplens-chrome-"));
  const proc = spawn(chrome, [
    "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging",
    `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", ...args, "about:blank"
  ], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });

  const out = proc.stdio[3], inp = proc.stdio[4];
  let id = 0, buf = "";
  const waiters = new Map();
  inp.on("data", (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf("\0")) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      if (msg.id && waiters.has(msg.id)) { waiters.get(msg.id)(msg); waiters.delete(msg.id); }
    }
  });

  function send(method, params = {}, sessionId) {
    const m = { id: ++id, method, params };
    if (sessionId) m.sessionId = sessionId;
    return new Promise((res, rej) => {
      waiters.set(m.id, (r) => (r.error ? rej(new Error(method + ": " + JSON.stringify(r.error))) : res(r.result)));
      out.write(JSON.stringify(m) + "\0");
    });
  }
  async function ev(expression, sessionId) {
    const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true }, sessionId);
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception?.description || r.exceptionDetails));
    return r.result.value;
  }
  async function open(url = "about:blank") {
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    if (url !== "about:blank") await send("Page.navigate", { url }, sessionId);
    return { targetId, sessionId };
  }
  function kill() {
    proc.kill();
    if (!keep) setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
  }

  const extId = extension ? (await send("Extensions.loadUnpacked", { path: extension })).id : null;
  return { send, ev, open, kill, sleep, extId };
}
