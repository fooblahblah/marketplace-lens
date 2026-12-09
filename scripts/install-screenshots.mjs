// Screenshots for INSTALL.md, made in headless Chrome:
//   node scripts/install-screenshots.mjs <unzipped extension folder> [out dir]
// (unzip dist/marketplace-lens.zip first: the folder should be the one
// friends load). chrome://extensions is shown with only this extension
// listed, and the thing to click outlined in red.
import { writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { launch, sleep } from "../test/cdp.mjs";

const ext = resolve(process.argv[2] || "");
const out = resolve(process.argv[3] || resolve(import.meta.dirname, "../docs/install"));
mkdirSync(out, { recursive: true });
const b = await launch();                   // loaded after the first two shots
try {
  const page = await b.open("chrome://extensions");
  const s = page.sessionId;
  await b.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 700, deviceScaleFactor: 1, mobile: false }, s);
  await sleep(1500);
  const q = `const m = document.querySelector("extensions-manager").shadowRoot;
    const tb = m.querySelector("extensions-toolbar").shadowRoot;
    const items = [...m.querySelector("extensions-item-list").shadowRoot.querySelectorAll("extensions-item")];`;
  // only this extension in the list, and none of this machine's own state
  // ("managed by your organization", other installed extensions)
  const tidy = () => b.ev(`(() => { ${q}
    for (const i of items) if (!/Marketplace Lens/.test(i.shadowRoot.querySelector("#name").textContent)) i.remove();
    const walk = (root) => { for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (/browser is managed/i.test(el.textContent || "") && !el.querySelector("*:not(a):not(span):not(cr-icon):not(iron-icon)")) el.remove();
    } };
    walk(document);
    m.querySelector("extensions-item-list").shadowRoot.querySelectorAll("managed-footnote").forEach((e) => e.remove());
  })()`, s);
  await tidy();
  // a red box around an element (found in the page's shadow DOM)
  const mark = (find, pad = 6) => b.ev(`(() => { ${q}
    document.querySelectorAll(".shot-mark").forEach((e) => e.remove());
    const els = [${find}].filter(Boolean);
    const rs = els.map((e) => e.getBoundingClientRect());
    const x = Math.min(...rs.map((r) => r.left)) - ${pad}, y = Math.min(...rs.map((r) => r.top)) - ${pad};
    const w = Math.max(...rs.map((r) => r.right)) + ${pad} - x, h = Math.max(...rs.map((r) => r.bottom)) + ${pad} - y;
    const d = document.createElement("div"); d.className = "shot-mark";
    d.style.cssText = "position:fixed;z-index:99999;pointer-events:none;border:4px solid #e0342b;border-radius:10px;box-shadow:0 0 0 4px rgba(224,52,43,.25);"
      + "left:" + x + "px;top:" + y + "px;width:" + w + "px;height:" + h + "px";
    document.body.append(d);
    return { x, y, w, h };
  })()`, s);
  const shot = async (name, clip) => {
    const { data } = await b.send("Page.captureScreenshot", { format: "png", clip: { ...clip, scale: 1 } }, s);
    writeFileSync(resolve(out, name), Buffer.from(data, "base64"));
    console.log("wrote", name);
  };
  const top = { x: 0, y: 0, width: 1100, height: 330 };

  await mark(`tb.querySelector("#devModeLabel"), tb.querySelector("#devMode")`);
  await shot("1-developer-mode.png", top);

  await b.ev(`(() => { ${q} tb.querySelector("#devMode").click(); })()`, s);
  await sleep(800);
  await tidy();
  await mark(`tb.querySelector("#loadUnpacked")`);
  await shot("2-load-unpacked.png", top);

  // what "Load unpacked" does, then the page as it looks afterwards
  const { id } = await b.send("Extensions.loadUnpacked", { path: ext });
  await b.send("Page.reload", {}, s);
  await sleep(1500);
  await tidy();

  const card = await mark(`items.find((i) => i.isConnected).shadowRoot.querySelector("#card") || items.find((i) => i.isConnected)`, 4);
  await shot("3-installed.png", { x: 0, y: 0, width: 1100, height: Math.min(700, Math.ceil(card.y + card.h + 24)) });

  // the settings panel (the same page opens from the pill on Marketplace)
  const pop = await b.open(`chrome-extension://${id}/popup.html`);
  await b.send("Emulation.setDeviceMetricsOverride", { width: 380, height: 640, deviceScaleFactor: 1, mobile: false }, pop.sessionId);
  await sleep(1000);
  const [w, h] = await b.ev("[document.body.getBoundingClientRect().width, Math.min(900, document.documentElement.scrollHeight)]", pop.sessionId);
  const { data } = await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: Math.ceil(w), height: h, scale: 1 } }, pop.sessionId);
  writeFileSync(resolve(out, "4-settings.png"), Buffer.from(data, "base64"));
  console.log("wrote 4-settings.png");

  // the Image filter section, with the filter ticked (as the guide says)
  await b.ev(`document.getElementById("imageFilter").checked = true`, pop.sessionId);
  const box = await b.ev(`(() => { const sec = document.getElementById("imageFilter").closest("section");
    const r = sec.getBoundingClientRect(); return { y: Math.round(r.top + scrollY), h: Math.ceil(r.height), w: Math.ceil(document.body.getBoundingClientRect().width) }; })()`, pop.sessionId);
  const shot5 = await b.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true,
    clip: { x: 0, y: box.y, width: box.w, height: box.h, scale: 1 } }, pop.sessionId);
  writeFileSync(resolve(out, "5-image-filter.png"), Buffer.from(shot5.data, "base64"));
  console.log("wrote 5-image-filter.png");
} finally { b.kill(); }
