// Serves the review page to this computer only and carries out what the person clicks. Every write needs the key that
// was made for this one review, so another page open in the same browser cannot press the buttons.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { page } from "./page.mjs";
import { MINUTE } from "./time.mjs";

const HOST = "127.0.0.1";
/** An answer is a few words. Anything longer than this many characters is not one. */
const LONGEST_BODY = 65_536;

/** An answer to the browser other than 200. */
class Refused extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function isSame(given, key) {
  const [a, b] = [Buffer.from(String(given ?? "")), Buffer.from(key)];
  return a.length === b.length && timingSafeEqual(a, b);
}

function bodyOf(request) {
  return new Promise((resolve, reject) => {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      text += chunk;
      if (text.length <= LONGEST_BODY) return;
      reject(new Error("Too large"));
      request.destroy();
    });
    request.on("end", () => {
      try {
        resolve(JSON.parse(text || "{}"));
      } catch {
        reject(new Error("Not JSON"));
      }
    });
    request.on("error", reject);
  });
}

const policy = (nonce) =>
  [
    "default-src 'none'",
    `style-src 'nonce-${nonce}'`,
    "style-src-attr 'unsafe-inline'", // the width of the bars
    `script-src 'nonce-${nonce}'`,
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");

function sendPage(response, items, key) {
  const nonce = randomBytes(12).toString("base64url");
  const html = page(items, { key, nonce });
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": policy(nonce),
  });
  response.end(html);
}

function sendJson(response, status, data) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(data));
}

/** `items` is called for each page load, `answer` and `undo` do the work. Resolves `done` when the person finishes. */
export async function openDesk({ items, answer, undo, port = 0, minutes = 120 }) {
  const key = randomBytes(24).toString("base64url");
  const done = Promise.withResolvers();
  const writes = { "/answer": answer, "/undo": ({ id }) => undo(id), "/finish": () => null };

  async function handle(request, response) {
    const own = `${HOST}:${server.address()?.port}`;
    const url = new URL(request.url, `http://${own}`);
    if (request.headers.host !== own) throw new Refused(403, "Wrong host");
    if (request.method === "GET" && url.pathname === "/") {
      if (!isSame(url.searchParams.get("key"), key)) throw new Refused(403, "Open the address with its key");
      sendPage(response, items(), key);
      return;
    }
    if (request.method !== "POST" || !Object.hasOwn(writes, url.pathname)) throw new Refused(404, "Not found");
    const { origin } = request.headers;
    if (!isSame(request.headers["x-review-key"], key) || (origin && origin !== `http://${own}`)) {
      throw new Refused(403, "Not allowed");
    }
    const result = writes[url.pathname](await bodyOf(request));
    sendJson(response, 200, { ok: true, result });
    if (url.pathname === "/finish") close("finished");
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      sendJson(response, error.status ?? 400, { error: error.message });
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, resolve);
  });
  const timer = setTimeout(() => close("timed out"), minutes * MINUTE);
  function close(why) {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
    done.resolve(why);
  }
  return { url: `http://${HOST}:${server.address().port}/?key=${key}`, done: done.promise };
}
