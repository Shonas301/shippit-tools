import { Hono } from "hono";
import { renderClientScript } from "./client";
import { describeResult, renderMenu, renderNotFound, renderTool } from "./page";
import { contentSecurityPolicy, httpsUpgrade, isCrossSite, securityHeaders } from "./security";
import { findTool, MAX_INPUT, RunnerBusy, RunnerStarting, TOOLS, type Run } from "./tools";

// the slice of a workers rate-limit binding we use
export interface Limiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  SHIPPIT_ORIGIN: string;
  // runs per ip, see wrangler.toml. optional so a missing binding fails open instead of down
  RUN_LIMIT?: Limiter;
}

// normalized origin, throws when the var is missing or not a url
export function siteOrigin(env: Env): string {
  if (!env.SHIPPIT_ORIGIN) throw new Error("SHIPPIT_ORIGIN is not set");
  return new URL(env.SHIPPIT_ORIGIN).origin;
}

const tooBig = `input over ${MAX_INPUT / 1024} kb`;
const empty = "paste some input first";
const slowDown = "too many runs, try again in a minute";
const crossSite = "cross-site post refused";
const bytes = (text: string) => new TextEncoder().encode(text).length;

// urlencoded, every input byte can go out as %XX: a full input is up to 3x on the wire. 1 kb more for the field name
// and a multipart boundary. the decoded input is held to MAX_INPUT after
const MAX_FORM = 3 * MAX_INPUT + 1024;
const FORM_TYPE = /^(application\/x-www-form-urlencoded|multipart\/form-data)\b/i;

// what a visitor sees when a run doesn't come back
function failure(err: unknown) {
  if (err instanceof RunnerBusy) return { status: 503 as const, error: "the runner is busy, try again in a moment" };
  if (err instanceof RunnerStarting) return { status: 503 as const, error: "the runner is starting up, try again in a moment" };
  return { status: 502 as const, error: "the runner failed, try again in a moment" };
}

const HEX = /^[0-9a-f]{1,4}$/;

// ipv4 as is. ipv6 by its /64: one household gets a whole /64, so a full address is a free new key per run.
// anything that won't parse shares one key, so it's limited rather than waved through
export function limitKey(ip: string): string {
  if (!ip.includes(":")) return ip;
  // a zone id is local to the sender, and an embedded v4 tail lives in the low 64 bits
  const addr = ip.split("%")[0].toLowerCase().replace(/:\d+\.\d+\.\d+\.\d+$/, ":0:0");
  const halves = addr.split("::");
  if (halves.length > 2) return "invalid";
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const gap = halves.length === 2 ? 8 - left.length - right.length : 0;
  const groups = [...left, ...Array<string>(Math.max(gap, 0)).fill("0"), ...right];
  if (groups.length !== 8 || (halves.length === 2 && gap < 1) || !groups.every((g) => HEX.test(g))) return "invalid";
  const words = groups.map((g) => parseInt(g, 16).toString(16));
  // v4-mapped (::ffff:a.b.c.d or its hex form): the v4 is the client
  if (words.slice(0, 5).every((w) => w === "0") && words[5] === "ffff") return ip.toLowerCase();
  return `${words.slice(0, 4).join(":")}::/64`;
}

// checked before the body is read. a missing or broken limiter lets the run through, loudly
async function overLimit(env: Env, req: Request): Promise<boolean> {
  if (!env.RUN_LIMIT) {
    console.error("RUN_LIMIT is not bound, runs are not rate limited");
    return false;
  }
  try {
    const { success } = await env.RUN_LIMIT.limit({ key: limitKey(req.headers.get("cf-connecting-ip") ?? "unknown") });
    return !success;
  } catch (err) {
    console.error("rate limiter failed, letting the run through:", err);
    return false;
  }
}

// the body, or undefined once it runs past max. a big content-length is refused unread,
// and a chunked body is cancelled at the cap instead of drained
async function readCapped(req: Request, max: number): Promise<Blob | undefined> {
  if (Number(req.headers.get("content-length")) > max) return undefined;
  if (!req.body) return new Blob();
  const reader = req.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return new Blob(chunks);
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return undefined;
    }
    // dom's lib allows a shared buffer here, a request body never is one
    chunks.push(value as Uint8Array<ArrayBuffer>);
  }
}

// the form's input field. not a form at all reads as no input, like hono's parseBody.
// null when it claims to be a form and won't parse (no boundary, a non-utf-8 charset)
async function formInput(req: Request, body: Blob): Promise<string | null> {
  const type = req.headers.get("content-type") ?? "";
  if (!FORM_TYPE.test(type)) return "";
  try {
    const input = (await new Response(body, { headers: { "content-type": type } }).formData()).get("input");
    return typeof input === "string" ? input : "";
  } catch (err) {
    console.error("form body would not parse:", err);
    return null;
  }
}

// run comes in from outside so tests don't need a container
export function createApp(run: (env: Env) => Run) {
  const app = new Hono<{ Bindings: Env }>();

  app.use(async (c, next) => {
    // plain http in prod goes to https first. the zone setting is the real fix, this is the backstop
    const upgrade = c.env.SHIPPIT_ORIGIN ? httpsUpgrade(c.req.url, c.env.SHIPPIT_ORIGIN) : null;
    if (upgrade) return c.redirect(upgrade, 308);
    for (const [name, value] of Object.entries(securityHeaders)) c.header(name, value);
    // after the static ones: a missing origin throws here, and the 500 still carries them
    c.header("content-security-policy", contentSecurityPolicy(siteOrigin(c.env)));
    if (isCrossSite(c.req.raw)) return c.req.path.startsWith("/api/") ? c.json({ error: crossSite }, 403) : c.text(crossSite, 403);
    await next();
  });

  app.get("/", (c) => c.html(renderMenu(siteOrigin(c.env), TOOLS)));

  app.post("/api/run/:tool", async (c) => {
    const tool = findTool(c.req.param("tool"));
    if (!tool) return c.json({ error: "no such tool" }, 404);
    if (await overLimit(c.env, c.req.raw)) return c.json({ error: slowDown }, 429, { "retry-after": "60" });
    const body = await readCapped(c.req.raw, MAX_INPUT);
    const input = body ? await body.text() : undefined;
    // re-checked decoded: bad utf-8 comes back as 3-byte replacement chars
    if (input === undefined || bytes(input) > MAX_INPUT) return c.json({ error: tooBig }, 413);
    if (!input.trim()) return c.json({ error: empty }, 400);
    const result = await run(c.env)(tool, input);
    return c.json(describeResult(result));
  });

  // its own file so the csp needs no inline script
  app.get("/client.js", (c) =>
    c.body(renderClientScript(), 200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" }),
  );

  app.get("/:tool", (c) => {
    const origin = siteOrigin(c.env);
    const tool = findTool(c.req.param("tool"));
    return tool ? c.html(renderTool(origin, tool)) : c.html(renderNotFound(origin), 404);
  });

  // the no-js path: a plain form post renders the result in place
  app.post("/:tool", async (c) => {
    const origin = siteOrigin(c.env);
    const tool = findTool(c.req.param("tool"));
    if (!tool) return c.html(renderNotFound(origin), 404);
    if (await overLimit(c.env, c.req.raw)) return c.html(renderTool(origin, tool, { error: slowDown }), 429, { "retry-after": "60" });
    const body = await readCapped(c.req.raw, MAX_FORM);
    const input = body ? await formInput(c.req.raw, body) : undefined;
    if (input === null) return c.html(renderTool(origin, tool, { error: "that form would not parse" }), 400);
    // the oversized input is not echoed back: that would be a 64 kb+ page per refusal
    if (input === undefined || bytes(input) > MAX_INPUT) return c.html(renderTool(origin, tool, { error: tooBig }), 413);
    if (!input.trim()) return c.html(renderTool(origin, tool, { input, error: empty }), 400);
    try {
      return c.html(renderTool(origin, tool, { input, result: await run(c.env)(tool, input) }));
    } catch (err) {
      console.error(`run ${tool.name} failed:`, err);
      const { status, error } = failure(err);
      return c.html(renderTool(origin, tool, { input, error }), status);
    }
  });

  app.onError((err, c) => {
    console.error(`${c.req.method} ${c.req.path} failed:`, err);
    if (!c.req.path.startsWith("/api/")) return c.text("internal error", 500);
    const { status, error } = failure(err);
    return c.json({ error }, status);
  });

  return app;
}
