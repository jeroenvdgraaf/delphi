// Local server: public/ plus the Worker (src/index.js) with the Durable Object on the stand-in of tests/do_fake.mjs.
// Usage: ADMIN_KEY=... node tools/server.mjs [public] [port]
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import worker, { Delphi } from "../src/index.js";
import { namespace } from "../tests/do_fake.mjs";

const TYPES = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };

export async function start({ dir = "public", port = 0, adminKey = process.env.ADMIN_KEY || "test-admin-key" } = {}) {
  const root = normalize(join(fileURLToPath(new URL("..", import.meta.url)), dir));
  const assets = {
    async fetch(req) {
      let p = decodeURIComponent(new URL(req.url).pathname);
      if (p.endsWith("/")) p += "index.html";
      else if (!extname(p)) p += ".html";
      const file = normalize(join(root, p));
      if (!file.startsWith(root)) return new Response("no", { status: 403 });
      try { return new Response(await readFile(file), { headers: { "content-type": TYPES[extname(file)] || "application/octet-stream" } }); }
      catch { return new Response("Not found", { status: 404 }); }
    },
  };
  const env = { ADMIN_KEY: adminKey, ASSETS: assets };
  env.DELPHI = namespace(Delphi, env);
  const server = createServer(async (req, res) => {
    try {
      const chunks = []; for await (const c of req) chunks.push(c);
      const init = { method: req.method, headers: req.headers };
      if (!["GET", "HEAD"].includes(req.method)) init.body = Buffer.concat(chunks);
      const r = await worker.fetch(new Request("http://" + req.headers.host + req.url, init), env);
      res.writeHead(r.status, Object.fromEntries(r.headers));
      res.end(Buffer.from(await r.arrayBuffer()));
    } catch (e) { res.writeHead(500); res.end(String(e && e.stack || e)); }
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { url: "http://127.0.0.1:" + server.address().port, env, close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await start({ dir: process.argv[2] || "public", port: +(process.argv[3] || 8790) });
  console.log("serving " + s.url);
}
