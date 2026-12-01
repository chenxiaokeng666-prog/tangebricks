// Story 6.6: the way the eject drill's wrangler reaches Cloudflare. Wrangler is a separate process, so the run's guard
// cannot wrap its fetch; instead wrangler is pointed at this local proxy (CLOUDFLARE_API_BASE_URL) and every request it
// sends goes through the same guardedFetch as Studio's own calls: pinned to the account, writes only to this run's own
// px-tangebricks-test-<suffix>-* resources, creates ledgered before they are sent, every call logged.
//
// Wrangler never holds the real API token. It is given a one-run proxy token; the proxy refuses any request without it
// and swaps in the real token on the way out. The one exception is the static-assets bucket upload, which wrangler
// authorises with the upload session's JWT (Cloudflare handed it out in an answer that came through this proxy): that
// request keeps its own Authorization header and the guard checks its shape.
//
// It listens on 127.0.0.1 only, on a free port, for the length of the drill.
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

const CLOUDFLARE_API_ORIGIN = "https://api.cloudflare.com";
const API_PREFIX = "/client/v4/";
const ASSETS_UPLOAD = /^\/client\/v4\/accounts\/[^/]+\/workers\/assets\/upload$/;
/** Hop-by-hop and framing headers: never copied across (the body is re-framed on each side). */
const DROPPED_REQUEST_HEADERS = new Set(["host", "connection", "content-length", "transfer-encoding", "authorization", "accept-encoding", "keep-alive"]);
const DROPPED_RESPONSE_HEADERS = new Set(["content-encoding", "content-length", "transfer-encoding", "connection", "keep-alive"]);

export interface WranglerProxy {
  /** CLOUDFLARE_API_BASE_URL for wrangler. */
  baseUrl: string;
  /** CLOUDFLARE_API_TOKEN for wrangler: valid only at this proxy, for this run. */
  proxyToken: string;
  /** Requests the guard (or the proxy's own checks) refused, with why. */
  refusals: string[];
  /** Requests passed on to Cloudflare. */
  forwarded(): number;
  close(): Promise<void>;
}

const cloudflareError = (status: number, message: string) =>
  JSON.stringify({ success: false, errors: [{ code: status === 401 ? 10000 : 10001, message }], messages: [], result: null });

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Starts the proxy. `guardedFetch` is the run's guard around the way to Cloudflare; `token` is the real API token. */
export async function startWranglerProxy(params: { guardedFetch: (request: Request) => Promise<Response>; token: string }): Promise<WranglerProxy> {
  const proxyToken = randomBytes(24).toString("hex");
  const refusals: string[] = [];
  let forwarded = 0;
  const answer = (res: ServerResponse, status: number, message: string) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(cloudflareError(status, message));
  };
  const server = createServer((req, res) => {
    void (async () => {
      const path = req.url ?? "/";
      const method = req.method ?? "GET";
      if (!path.startsWith(API_PREFIX)) {
        refusals.push(`${method} ${path.split("?")[0]}: not Cloudflare's API`);
        return answer(res, 404, "the proxy only passes Cloudflare's API (/client/v4/...)");
      }
      const assetsUpload = ASSETS_UPLOAD.test(path.split("?")[0]!);
      const given = req.headers.authorization ?? "";
      if (!assetsUpload && given !== `Bearer ${proxyToken}`) {
        refusals.push(`${method} ${path.split("?")[0]}: without this run's proxy token`);
        return answer(res, 401, "the proxy token is missing or wrong");
      }
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) {
        if (DROPPED_REQUEST_HEADERS.has(name.toLowerCase()) || value === undefined) continue;
        headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      }
      headers.set("authorization", assetsUpload ? given : `Bearer ${params.token}`);
      const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);
      let response: Response;
      try {
        response = await params.guardedFetch(
          new Request(`${CLOUDFLARE_API_ORIGIN}${path}`, { method, headers, ...(body ? { body: new Uint8Array(body) } : {}) }),
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const refused = error instanceof Error && error.name === "RequestGuardError";
        if (refused) refusals.push(message);
        return answer(res, refused ? 403 : 502, refused ? message : `Cloudflare's API could not be reached: ${message}`);
      }
      forwarded += 1;
      const out: Record<string, string> = {};
      response.headers.forEach((value, name) => {
        if (!DROPPED_RESPONSE_HEADERS.has(name.toLowerCase())) out[name] = value;
      });
      const bytes = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, out);
      res.end(bytes);
    })().catch((error: unknown) => {
      if (!res.headersSent) answer(res, 500, `the proxy failed: ${error instanceof Error ? error.message : String(error)}`);
      else res.destroy();
    });
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("the proxy did not get a port");
  return {
    baseUrl: `http://127.0.0.1:${address.port}/client/v4`,
    proxyToken,
    refusals,
    forwarded: () => forwarded,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.closeAllConnections();
        server.close(() => resolveClose());
      }),
  };
}
