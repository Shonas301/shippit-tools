import { Hono } from "hono";
import { renderClientScript } from "./client";
import { describeResult, renderMenu, renderNotFound, renderTool } from "./page";
import { isCrossSite, securityHeaders } from "./security";
import { findTool, MAX_INPUT, RunnerBusy, TOOLS, type Run } from "./tools";

export interface Env {
  SHIPPIT_ORIGIN: string;
}

// normalized origin, throws when the var is missing or not a url
export function siteOrigin(env: Env): string {
  if (!env.SHIPPIT_ORIGIN) throw new Error("SHIPPIT_ORIGIN is not set");
  return new URL(env.SHIPPIT_ORIGIN).origin;
}

const tooBig = `input over ${MAX_INPUT / 1024} kb`;
const crossSite = "cross-site post refused";
const bytes = (text: string) => new TextEncoder().encode(text).length;

// what a visitor sees when a run doesn't come back
function failure(err: unknown) {
  return err instanceof RunnerBusy
    ? { status: 503 as const, error: "the runner is busy, try again in a moment" }
    : { status: 502 as const, error: "the runner failed, try again in a moment" };
}

// run comes in from outside so tests don't need a container
export function createApp(run: (env: Env) => Run) {
  const app = new Hono<{ Bindings: Env }>();

  app.use(async (c, next) => {
    for (const [name, value] of Object.entries(securityHeaders(siteOrigin(c.env)))) c.header(name, value);
    if (isCrossSite(c.req.raw)) return c.req.path.startsWith("/api/") ? c.json({ error: crossSite }, 403) : c.text(crossSite, 403);
    await next();
  });

  app.get("/", (c) => c.html(renderMenu(siteOrigin(c.env), TOOLS)));

  app.post("/api/run/:tool", async (c) => {
    const tool = findTool(c.req.param("tool"));
    if (!tool) return c.json({ error: "no such tool" }, 404);
    const input = await c.req.text();
    if (bytes(input) > MAX_INPUT) return c.json({ error: tooBig }, 413);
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
    const form = await c.req.parseBody();
    const input = typeof form.input === "string" ? form.input : "";
    if (bytes(input) > MAX_INPUT) return c.html(renderTool(origin, tool, { input, error: tooBig }), 413);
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
