import { describe, expect, it, vi } from "vitest";
import { createApp, limitKey, type Limiter } from "../src/app";
import { MERMAID } from "../src/client";
import { describeResult } from "../src/page";
import { MAX_INPUT, RunnerBusy, RunnerStarting, TOOLS, type Run, type RunResult } from "../src/tools";

const limiter = (success: boolean) => ({ limit: vi.fn<Limiter["limit"]>(async () => ({ success })) });
const env = { SHIPPIT_ORIGIN: "http://localhost:8787", RUN_LIMIT: limiter(true) };
const ok = (stdout: string): RunResult => ({ code: 0, stdout, stderr: "" });

function appWith(run: Run) {
  return createApp(() => run);
}

const echo = vi.fn<Run>(async (_tool, input) => ok(`out:${input}`));
const app = appWith(echo);

describe("menu", () => {
  it("lists every tool with a link to it", async () => {
    const res = await app.request("/", {}, env);
    expect(res.status).toBe(200);
    const page = await res.text();
    for (const tool of TOOLS) expect(page).toContain(`<a href="/${tool.name}">`);
  });

  it("carries the shippit chrome pointed at the origin", async () => {
    const page = await (await app.request("/", {}, env)).text();
    expect(page).toContain(`<script src="http://localhost:8787/chrome.js" defer></script>`);
    expect(page).toContain(`<shippit-chrome><a href="http://localhost:8787">← shippit.live</a></shippit-chrome>`);
  });

  // body paints the canvas itself, so a browser that overrides the root background still gets blue to the bottom
  it("makes the body fill the viewport", async () => {
    const page = await (await app.request("/", {}, env)).text();
    expect(page).toContain("body{min-height:100vh;min-height:100dvh}");
  });

  it("500s loudly without SHIPPIT_ORIGIN", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await app.request("/", {}, { SHIPPIT_ORIGIN: "" })).status).toBe(500);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("tool page", () => {
  it("has the input on the left and the output on the right", async () => {
    const page = await (await app.request("/ddl-to-erd", {}, env)).text();
    const form = page.indexOf(`<form class="frame panel" method="post" action="/ddl-to-erd"`);
    const output = page.indexOf(`<pre id="output">`);
    expect(form).toBeGreaterThan(-1);
    expect(output).toBeGreaterThan(form);
    expect(page).toContain(`<textarea id="input" name="input"`);
    expect(page).toContain("create table orgs (");
  });

  it("404s an unknown tool", async () => {
    expect((await app.request("/nope", {}, env)).status).toBe(404);
  });

  it("runs a no-js form post and renders the output, escaped", async () => {
    const body = new URLSearchParams({ input: "<b>x</b>" });
    const res = await app.request("/ddl-to-erd", { method: "POST", body }, env);
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page).toContain(`<pre id="output">out:&lt;b&gt;x&lt;/b&gt;</pre>`);
    expect(page).toContain(`>&lt;b&gt;x&lt;/b&gt;</textarea>`);
  });

  it("shows a runner failure on the no-js path as a 502", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = appWith(async () => {
      throw new Error("container down");
    });
    const res = await broken.request("/ddl-to-erd", { method: "POST", body: new URLSearchParams({ input: "x" }) }, env);
    expect(res.status).toBe(502);
    expect(await res.text()).toContain("the runner failed");
    spy.mockRestore();
  });
});

describe("api", () => {
  it("runs the tool with the raw body", async () => {
    echo.mockClear();
    const res = await app.request("/api/run/ddl-to-erd", { method: "POST", body: "create table t (id int);" }, env);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ text: "out:create table t (id int);" });
    expect(echo).toHaveBeenCalledWith(TOOLS[0], "create table t (id int);");
  });

  it("404s an unknown tool without running anything", async () => {
    echo.mockClear();
    const res = await app.request("/api/run/constructor", { method: "POST", body: "x" }, env);
    expect(res.status).toBe(404);
    expect(echo).not.toHaveBeenCalled();
  });

  it("413s input over the cap before it reaches the runner", async () => {
    echo.mockClear();
    const res = await app.request("/api/run/ddl-to-erd", { method: "POST", body: "x".repeat(MAX_INPUT + 1) }, env);
    expect(res.status).toBe(413);
    expect(echo).not.toHaveBeenCalled();
  });

  it("502s with json when the runner throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = appWith(async () => {
      throw new Error("container down");
    });
    const res = await broken.request("/api/run/ddl-to-erd", { method: "POST", body: "x" }, env);
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "the runner failed, try again in a moment" });
    spy.mockRestore();
  });
});

// a body that records whether anything pulled on it. endless unless told otherwise
function probe(chunk = new Uint8Array(16 * 1024)) {
  const seen = { pulls: 0, cancelled: false };
  const body = new ReadableStream<Uint8Array>(
    {
      pull(c) {
        seen.pulls++;
        c.enqueue(chunk);
      },
      cancel() {
        seen.cancelled = true;
      },
    },
    { highWaterMark: 0 },
  );
  return { body, seen };
}

const post = (path: string, body: BodyInit, headers: Record<string, string> = {}, bindings: object = env) =>
  app.request(new Request(`http://localhost${path}`, { method: "POST", body, headers, duplex: "half" } as RequestInit), undefined, bindings);

describe("rate limit", () => {
  const denied = { ...env, RUN_LIMIT: limiter(false) };

  it("429s the api before reading the body, and never runs", async () => {
    echo.mockClear();
    const { body, seen } = probe();
    const res = await post("/api/run/ddl-to-erd", body, {}, denied);
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(await res.json()).toEqual({ error: "too many runs, try again in a minute" });
    expect(seen.pulls).toBe(0);
    expect(echo).not.toHaveBeenCalled();
  });

  it("429s the no-js path with the tool page", async () => {
    echo.mockClear();
    const res = await post("/ddl-to-erd", new URLSearchParams({ input: "x" }), {}, denied);
    expect(res.status).toBe(429);
    const page = await res.text();
    expect(page).toContain(`<form class="frame panel"`);
    expect(page).toContain("too many runs, try again in a minute");
    expect(echo).not.toHaveBeenCalled();
  });

  it("keys on the client's ip", async () => {
    const counted = { ...env, RUN_LIMIT: limiter(true) };
    await post("/api/run/ddl-to-erd", "x", { "cf-connecting-ip": "203.0.113.7" }, counted);
    expect(counted.RUN_LIMIT.limit).toHaveBeenCalledWith({ key: "203.0.113.7" });
  });

  it("leaves unknown tools out of the count", async () => {
    const counted = { ...env, RUN_LIMIT: limiter(true) };
    expect((await post("/api/run/nope", "x", {}, counted)).status).toBe(404);
    expect(counted.RUN_LIMIT.limit).not.toHaveBeenCalled();
  });

  // a missing or broken limiter shouldn't take the tools down. it says so on every run instead
  it("fails open, loudly, without the binding", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await post("/api/run/ddl-to-erd", "x", {}, { SHIPPIT_ORIGIN: env.SHIPPIT_ORIGIN });
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining("RUN_LIMIT"));
    spy.mockRestore();
  });

  it("fails open, loudly, when the limiter throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { limit: async () => Promise.reject(new Error("limiter down")) };
    const res = await post("/api/run/ddl-to-erd", "x", {}, { ...env, RUN_LIMIT: broken });
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe("body caps", () => {
  it("413s the api on content-length alone, never reading the body", async () => {
    echo.mockClear();
    const { body, seen } = probe();
    const res = await post("/api/run/ddl-to-erd", body, { "content-length": String(MAX_INPUT + 1) });
    expect(res.status).toBe(413);
    expect(seen.pulls).toBe(0);
    expect(echo).not.toHaveBeenCalled();
  });

  it("stops reading a chunked api body once it passes the cap", async () => {
    echo.mockClear();
    const { body, seen } = probe();
    const res = await post("/api/run/ddl-to-erd", body);
    expect(res.status).toBe(413);
    expect(seen.cancelled).toBe(true);
    expect(seen.pulls).toBeLessThanOrEqual(MAX_INPUT / (16 * 1024) + 1);
    expect(echo).not.toHaveBeenCalled();
  });

  it("413s a form whose content-length is past what a full input encodes to", async () => {
    echo.mockClear();
    const { body, seen } = probe();
    const res = await post("/ddl-to-erd", body, {
      "content-type": "application/x-www-form-urlencoded",
      "content-length": String(4 * MAX_INPUT),
    });
    expect(res.status).toBe(413);
    expect(seen.pulls).toBe(0);
    expect(echo).not.toHaveBeenCalled();
  });

  it("stops reading a chunked form once it passes the cap", async () => {
    const { body, seen } = probe(new TextEncoder().encode("%41".repeat(8 * 1024)));
    const res = await post("/ddl-to-erd", body, { "content-type": "application/x-www-form-urlencoded" });
    expect(res.status).toBe(413);
    expect(seen.cancelled).toBe(true);
  });

  // every byte can go out as %XX, so a full input is ~3x on the wire
  it("takes a full-size input from a form at its worst-case encoding", async () => {
    echo.mockClear();
    const input = "é".repeat(MAX_INPUT / 2);
    const form = new URLSearchParams({ input }).toString();
    expect(form.length).toBeGreaterThan(3 * MAX_INPUT);
    const res = await post("/ddl-to-erd", form, {
      "content-type": "application/x-www-form-urlencoded",
      "content-length": String(form.length),
    });
    expect(res.status).toBe(200);
    expect(echo).toHaveBeenCalledWith(TOOLS[0], input);
  });

  it("413s an oversized form without echoing it back", async () => {
    echo.mockClear();
    const input = "zz-marker-zz" + "a".repeat(MAX_INPUT);
    const res = await post("/ddl-to-erd", new URLSearchParams({ input }));
    expect(res.status).toBe(413);
    const page = await res.text();
    expect(page).toContain(`input over ${MAX_INPUT / 1024} kb`);
    expect(page).not.toContain("zz-marker-zz");
    expect(page.length).toBeLessThan(MAX_INPUT);
    expect(echo).not.toHaveBeenCalled();
  });
});

describe("empty input", () => {
  it("400s the api without running", async () => {
    echo.mockClear();
    for (const body of ["", " \n\t"]) {
      const res = await post("/api/run/ddl-to-erd", body);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "paste some input first" });
    }
    expect(echo).not.toHaveBeenCalled();
  });

  it("400s the no-js path with the error on the page, without running", async () => {
    echo.mockClear();
    for (const body of [new URLSearchParams({ input: "" }), new URLSearchParams()]) {
      const res = await post("/ddl-to-erd", body);
      expect(res.status).toBe(400);
      expect(await res.text()).toContain("paste some input first");
    }
    expect(echo).not.toHaveBeenCalled();
  });
});

describe("runner busy", () => {
  const busy = appWith(async () => {
    throw new RunnerBusy("busy");
  });

  it("503s the api with a busy message, not a failure", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await busy.request("/api/run/ddl-to-erd", { method: "POST", body: "x" }, env);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "the runner is busy, try again in a moment" });
    spy.mockRestore();
  });

  it("503s the no-js path the same way", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await busy.request("/ddl-to-erd", { method: "POST", body: new URLSearchParams({ input: "x" }) }, env);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("the runner is busy");
    spy.mockRestore();
  });
});

describe("runner starting", () => {
  const starting = appWith(async () => {
    throw new RunnerStarting("no instance yet");
  });

  it("503s the api with a starting-up message", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await starting.request("/api/run/ddl-to-erd", { method: "POST", body: "x" }, env);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "the runner is starting up, try again in a moment" });
    spy.mockRestore();
  });

  it("503s the no-js path the same way", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await starting.request("/ddl-to-erd", { method: "POST", body: new URLSearchParams({ input: "x" }) }, env);
    expect(res.status).toBe(503);
    expect(await res.text()).toContain("the runner is starting up");
    spy.mockRestore();
  });
});

describe("cross-site posts", () => {
  const post = (path: string, headers: Record<string, string>, body: BodyInit = "x") =>
    app.request(path, { method: "POST", body, headers }, env);
  const form = () => new URLSearchParams({ input: "x" });

  it("refuses a form post another site's page sent", async () => {
    echo.mockClear();
    const res = await post("/ddl-to-erd", { "sec-fetch-site": "cross-site" }, form());
    expect(res.status).toBe(403);
    expect(echo).not.toHaveBeenCalled();
  });

  it("refuses a sibling subdomain too: same-site is not same-origin", async () => {
    expect((await post("/api/run/ddl-to-erd", { "sec-fetch-site": "same-site" })).status).toBe(403);
  });

  it("falls back to origin when sec-fetch-site is missing", async () => {
    echo.mockClear();
    const res = await post("/api/run/ddl-to-erd", { origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "cross-site post refused" });
    expect(echo).not.toHaveBeenCalled();
  });

  it("lets the page's own posts through", async () => {
    expect((await post("/api/run/ddl-to-erd", { "sec-fetch-site": "same-origin" })).status).toBe(200);
    expect((await post("/ddl-to-erd", { origin: "http://localhost" }, form())).status).toBe(200);
  });

  it("lets clients that send neither header through: curl can't ride a visitor's browser", async () => {
    expect((await post("/api/run/ddl-to-erd", {})).status).toBe(200);
  });

  it("leaves gets alone", async () => {
    expect((await app.request("/ddl-to-erd", { headers: { "sec-fetch-site": "cross-site" } }, env)).status).toBe(200);
  });
});

describe("security headers", () => {
  const csp = async (path: string, init: RequestInit = {}) => (await app.request(path, init, env)).headers.get("content-security-policy") ?? "";
  const directive = (policy: string, name: string) => policy.split("; ").find((d) => d.startsWith(`${name} `));

  it("forbids framing on every response, json included", async () => {
    for (const policy of [await csp("/"), await csp("/ddl-to-erd"), await csp("/nope"), await csp("/api/run/ddl-to-erd", { method: "POST", body: "x" })]) {
      expect(directive(policy, "frame-ancestors")).toBe("frame-ancestors 'none'");
    }
    const res = await app.request("/", {}, env);
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("pins https for a year, subdomains included", async () => {
    for (const res of [await app.request("/", {}, env), await app.request("/api/run/ddl-to-erd", { method: "POST", body: "x" }, env)]) {
      expect(res.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
    }
  });

  it("turns off device apis on every response", async () => {
    for (const res of [await app.request("/", {}, env), await app.request("/nope", {}, env), await app.request("/api/run/ddl-to-erd", { method: "POST", body: "x" }, env)]) {
      expect(res.headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()");
    }
  });

  // the csp needs the origin, the rest don't
  it("keeps the static headers on the 500 a missing SHIPPIT_ORIGIN causes", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await app.request("/", {}, { SHIPPIT_ORIGIN: "" });
    expect(res.status).toBe(500);
    expect(res.headers.get("strict-transport-security")).toBe("max-age=31536000; includeSubDomains");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    spy.mockRestore();
  });

  it("allows exactly our script, the chrome and pinned mermaid", async () => {
    expect(directive(await csp("/ddl-to-erd"), "script-src")).toBe(`script-src 'self' http://localhost:8787/chrome.js ${MERMAID.src}`);
  });

  it("has no inline script on the page to allow", async () => {
    const page = await (await app.request("/ddl-to-erd", {}, env)).text();
    const scripts = page.match(/<script[^>]*>/g) ?? [];
    expect(scripts).toEqual([`<script src="http://localhost:8787/chrome.js" defer>`, `<script type="module" src="/client.js">`]);
    expect(page).not.toMatch(/<script[^>]*>[^<]/);
  });
});

describe("client script", () => {
  it("is served as javascript", async () => {
    const res = await app.request("/client.js", {}, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    // revalidated every load, so a deploy never pairs new html with an old script
    expect(res.headers.get("cache-control")).toBe("no-cache");
  });

  it("loads mermaid through a tag carrying its integrity hash", async () => {
    const js = await (await app.request("/client.js", {}, env)).text();
    expect(js).toContain(`script.src = "${MERMAID.src}";`);
    expect(js).toContain(`script.integrity = "${MERMAID.integrity}";`);
    expect(js).toContain(`script.crossOrigin = "anonymous";`);
    expect(js).not.toMatch(/__MERMAID_\w+__|import\(/);
  });
});

describe("describeResult", () => {
  it("passes a clean run through", () => {
    expect(describeResult(ok("erDiagram\n"))).toEqual({ text: "erDiagram\n" });
  });

  it("surfaces stderr on a failed exit", () => {
    expect(describeResult({ code: 1, stdout: "", stderr: "usage: ...\n" })).toEqual({ text: "", problem: "usage: ..." });
  });

  it("falls back to the exit code when stderr is empty", () => {
    expect(describeResult({ code: 2, stdout: "", stderr: "" }).problem).toBe("exited with code 2");
  });

  it("says why a run was cut short", () => {
    expect(describeResult({ code: null, stdout: "", stderr: "", killed: "timeout" }).problem).toBe("stopped: took too long");
    expect(describeResult({ code: null, stdout: "a", stderr: "", killed: "output" }).problem).toBe("stopped: too much output");
  });
});

describe("plain http", () => {
  const prod = { ...env, SHIPPIT_ORIGIN: "https://shippit.live" };

  // 308 keeps the method and body: an api post still posts
  it("308s a prod request to https, before anything runs", async () => {
    echo.mockClear();
    const res = await app.request("http://tools.shippit.live/api/run/ddl-to-erd", { method: "POST", body: "x" }, prod);
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://tools.shippit.live/api/run/ddl-to-erd");
    expect(echo).not.toHaveBeenCalled();
  });
});

describe("round 2", () => {
  const post = (path: string, init: RequestInit, e: typeof env = env) => app.request(path, { method: "POST", ...init }, e);

  // bad utf-8 decodes to 3-byte replacement chars, so 64 kib of 0xff is ~192 kib of text
  it("413s an api body that only outgrows the cap once decoded", async () => {
    echo.mockClear();
    const res = await post("/api/run/ddl-to-erd", { body: new Uint8Array(MAX_INPUT).fill(0xff) });
    expect(res.status).toBe(413);
    expect(echo).not.toHaveBeenCalled();
  });

  it("400s a form body that won't parse, without running", async () => {
    echo.mockClear();
    const res = await post("/ddl-to-erd", { headers: { "content-type": "multipart/form-data" }, body: "input=x" });
    expect(res.status).toBe(400);
    expect(echo).not.toHaveBeenCalled();
  });

  // one /64 is one household, not 2^64 clients
  it("keys the rate limit on an ipv6 /64", async () => {
    const lim = limiter(true);
    const e = { ...env, RUN_LIMIT: lim };
    await post("/api/run/ddl-to-erd", { headers: { "cf-connecting-ip": "2001:db8:1:2:aaaa::1" }, body: "x" }, e);
    await post("/api/run/ddl-to-erd", { headers: { "cf-connecting-ip": "203.0.113.9" }, body: "x" }, e);
    expect(lim.limit.mock.calls.map(([o]) => o.key)).toEqual(["2001:db8:1:2::/64", "203.0.113.9"]);
  });
});

describe("limitKey", () => {
  it.each([
    ["203.0.113.9", "203.0.113.9"],
    ["2001:db8:1:2:aaaa::1", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002:0003:0004:0005:0006", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["::ffff:203.0.113.9", "::ffff:203.0.113.9"],
    // embedded v4 that isn't v4-mapped is still a /64
    ["2001:db8:1:2::1.2.3.4", "2001:db8:1:2::/64"],
    // spellings cloudflare doesn't send share one key instead of throwing past the limiter
    ["1:2:3:4:5:6:7:8::9", "invalid"],
    ["nonsense:", "invalid"],
  ])("%s -> %s", (ip, key) => {
    expect(limitKey(ip)).toBe(key);
  });
});
