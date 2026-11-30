#!/usr/bin/env node
// Serves one review page on 127.0.0.1 for browsers that will not open local files (some agents' built-in browsers).
// Only that single file is served, to this machine only, and the server stops by itself after --minutes.
import { createServer } from "node:http";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readOptions } from "./cli.mjs";

const USAGE = `Usage: serve-review.mjs --file <run>/review.html [--port <n>] [--minutes <n>]
  --file     the page build-review-page.mjs wrote
  --port     port on 127.0.0.1 (default: any free port)
  --minutes  stop after this many minutes (default 120)`;

export function startServer(file, port = 0) {
  const page = resolve(file);
  const name = encodeURIComponent(basename(page));
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://127.0.0.1").pathname;
    if (req.method !== "GET" || (path !== "/" && path !== `/${name}`)) { res.writeHead(404).end("Not found"); return; }
    // Read on each request so a rebuilt page shows on reload.
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(readFileSync(page));
  });
  return new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(Number(port) || 0, "127.0.0.1", () => ok({ server, url: `http://127.0.0.1:${server.address().port}/${name}` }));
  });
}

async function main() {
  const opts = readOptions(process.argv.slice(2), USAGE, { file: null, port: "0", minutes: "120" });
  if (!opts.file || !existsSync(opts.file)) { console.error(`Page not found: ${opts.file ?? "(no --file)"}\n${USAGE}`); process.exit(2); }
  const minutes = Number(opts.minutes);
  if (!(minutes > 0)) { console.error("--minutes must be a positive number"); process.exit(2); }
  const { url } = await startServer(opts.file, opts.port);
  console.log(`Serving ${resolve(opts.file)}\nOpen ${url}\nStops in ${minutes} minutes, or press Ctrl+C.`);
  setTimeout(() => process.exit(0), minutes * 60_000);
}

const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (process.argv[1] && isMain()) main();
