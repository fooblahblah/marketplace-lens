// Serves test/pages/<name>.html at https://www.facebook.com/marketplace/category/<name>
// for headless Chrome (launched with --host-resolver-rules mapping that host
// here and --ignore-certificate-errors; facebook.com is HSTS-preloaded, so
// it has to be HTTPS). Uses a throwaway self-signed certificate.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function startMockServer(port = 8765) {
  const dir = mkdtempSync(join(process.env.MPLENS_TEST_TMP || tmpdir(), "mplens-cert-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=www.facebook.com",
    "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "1"], { stdio: "ignore" });
  const pages = join(import.meta.dirname, "pages");
  const server = createServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) },
    (req, res) => {
      const name = req.url.split("?")[0].split("/").filter(Boolean).pop();
      const file = join(pages, name + ".html");
      if (!name || !existsSync(file)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(readFileSync(file));
    });
  server.listen(port);
  return { url: (name) => `https://www.facebook.com/marketplace/category/${name}`, close: () => server.close(),
           chromeArgs: ["--ignore-certificate-errors", `--host-resolver-rules=MAP www.facebook.com 127.0.0.1:${port}`] };
}
