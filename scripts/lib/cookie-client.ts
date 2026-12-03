// The cookie client the live proofs and `pnpm create:check` drive an app with (moved here from scripts/live-studio-deploy.ts
// in story 1.34, which re-exports it).

/**
 * A browser stand-in for the reference app proof: it holds cookies (name=value, from every set-cookie it is answered with),
 * sends them back with each request to the same origin, and sends an Origin header on writes, as a browser's fetch does.
 * It never sends the access key.
 */
export function createCookieClient(workerFetch: (request: Request) => Promise<Response>, origin: string) {
  const jar = new Map<string, string>();
  return {
    jar,
    async request(
      method: string,
      path: string,
      body?: unknown,
      extraHeaders: Record<string, string> = {},
    ): Promise<{ status: number; text: string; json: Record<string, unknown>; contentType: string; headers: Headers }> {
      const headers: Record<string, string> = { accept: "application/json, text/html;q=0.9", ...extraHeaders };
      if (jar.size > 0) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
      if (method !== "GET") headers.origin = origin;
      if (body !== undefined) headers["content-type"] = "application/json";
      const res = await workerFetch(
        new Request(`${origin}${path}`, { method, headers, redirect: "manual", ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }),
      );
      for (const line of res.headers.getSetCookie?.() ?? []) {
        const [pair] = line.split(";");
        const eq = (pair ?? "").indexOf("=");
        if (eq > 0) {
          const name = pair!.slice(0, eq).trim();
          const value = pair!.slice(eq + 1).trim();
          if (value === "" || /max-age=0/i.test(line)) jar.delete(name);
          else jar.set(name, value);
        }
      }
      const text = await res.text();
      let json: Record<string, unknown> = {};
      try {
        json = JSON.parse(text) as Record<string, unknown>;
      } catch {
        json = {};
      }
      return { status: res.status, text, json, contentType: res.headers.get("content-type") ?? "", headers: res.headers };
    },
  };
}
