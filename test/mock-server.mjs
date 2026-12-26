// Serves test/pages/<name>.html at https://www.facebook.com/marketplace/category/<name>
// for headless Chrome (launched with --host-resolver-rules mapping that host
// here and --ignore-certificate-errors; facebook.com is HSTS-preloaded, so
// it has to be HTTPS). Uses a throwaway self-signed certificate.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SEARCH_QUERY, SEARCH_DELAY_MS, describeSearch, searchAnswer, RATE_LIMITED } from "./fresh-fixtures.mjs";

// photosDir: also serve its files at https://scontent.xx.fbcdn.net/photos/<file>[?delay=<ms>]
// (Facebook's photo host, for the image filter in this browser)
export function startMockServer(port = Number(process.env.MPLENS_MOCK_PORT) || 8765, { photosDir } = {}) {
  const dir = mkdtempSync(join(process.env.MPLENS_TEST_TMP || tmpdir(), "mplens-cert-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=www.facebook.com",
    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1"], { stdio: "ignore" });
  const pages = join(import.meta.dirname, "pages");
  const searches = [];                // every Marketplace search request received (Fresh)
  let limited = false;
  const server = createServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) },
    (req, res) => {
      const path = req.url.split("?")[0];
      if (photosDir && /fbcdn\.net$/.test((req.headers.host || "").split(":")[0]) && path.startsWith("/photos/")) {
        const f = join(photosDir, path.slice("/photos/".length).replace(/[^\w.-]/g, ""));
        if (!existsSync(f)) { res.writeHead(404); res.end(); return; }
        // ?delay=<ms>: a slow photo (test/engine.test.mjs)
        const delay = Number(new URL(req.url, "https://x").searchParams.get("delay")) || 0;
        setTimeout(() => { res.writeHead(200, { "Content-Type": "image/jpeg" }); res.end(readFileSync(f)); }, delay);
        return;
      }
      // a page can say what its "GraphQL" request should get back:
      // POST /api/graphql/ with a mock_response field (else 404, as before)
      if (req.method === "POST" && path.startsWith("/api/graphql")) {
        let body = "";
        req.on("data", (d) => { body += d; });
        req.on("end", () => {
          const params = new URLSearchParams(body);
          let answer = params.get("mock_response");
          // a Marketplace search is answered from the fixtures (test/fresh-fixtures.mjs),
          // whatever else the request carries (Fresh copies the session's
          // parameters from another of the page's requests)
          let wait = 0;
          if (params.get("fb_api_req_friendly_name") === SEARCH_QUERY) {
            const asked = describeSearch(params);
            searches.push(asked);
            answer = limited ? RATE_LIMITED : searchAnswer(params);
            wait = SEARCH_DELAY_MS[asked.query] || 0;
          }
          if (answer == null) { res.writeHead(404); res.end(); return; }
          setTimeout(() => { res.writeHead(200, { "Content-Type": "text/html" }); res.end(answer); }, wait);
        });
        return;
      }
      // /slow?ms=<n>: a picture that takes that long (holds a page's load event back)
      if (path === "/slow") {
        const ms = Number(new URL(req.url, "https://x").searchParams.get("ms")) || 0;
        setTimeout(() => { res.writeHead(200, { "Content-Type": "image/gif" }); res.end(Buffer.from("R0lGODlhAQABAAAAACw=", "base64")); }, ms);
        return;
      }
      // /marketplace (no slash, where Facebook's top-bar button leads) and
      // /marketplace/<place id>/ (home with a place picked) serve ?page=<name>
      const name = /^\/marketplace(?:\/\d+\/?)?$/.test(path) ? new URL(req.url, "https://x").searchParams.get("page")
                                           : path.split("/").filter(Boolean).pop();
      const file = join(pages, name + ".html");
      if (!name || !existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(readFileSync(file));
    });
  server.listen(port);
  return { url: (name) => `https://www.facebook.com/marketplace/category/${name}`, close: () => server.close(), searches,
           // from now on (or no longer) every search is answered "Rate limit exceeded"
           limit: (on) => { limited = on; },
           chromeArgs: ["--ignore-certificate-errors", `--host-resolver-rules=MAP www.facebook.com 127.0.0.1:${port}, MAP scontent.xx.fbcdn.net 127.0.0.1:${port}`],
           // every host is the mock: nothing leaves this machine (a test that
           // turns the image filter on would otherwise start the model's download)
           chromeArgsNoNet: ["--ignore-certificate-errors", `--host-resolver-rules=MAP * 127.0.0.1:${port}`] };
}
