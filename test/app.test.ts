import { describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { describeResult } from "../src/page";
import { MAX_INPUT, TOOLS, type Run, type RunResult } from "../src/tools";

const env = { SHIPPIT_ORIGIN: "http://localhost:8787" };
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
