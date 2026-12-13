import { connect, type AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createRunnerServer, RUNNERS, run, type Limits } from "../../container/runner";

const sh = (script: string) => ({ bin: "/bin/sh", args: ["-c", script] });
const tight: Limits = { maxInput: 64, maxOutput: 1024, timeoutMs: 300, maxRuns: 1, requestTimeoutMs: 300 };

describe("run", () => {
  it("pipes input through stdin and returns stdout", async () => {
    const result = await run({ bin: "/bin/cat", args: [] }, "create table t (id int);");
    expect(result).toEqual({ code: 0, stdout: "create table t (id int);", stderr: "" });
  });

  it("keeps stderr and the exit code apart", async () => {
    const result = await run(sh("echo bad >&2; exit 3"), "");
    expect(result).toEqual({ code: 3, stdout: "", stderr: "bad\n" });
  });

  it("does not hand input to a shell", async () => {
    const result = await run({ bin: "/bin/cat", args: [] }, "$(echo pwned); `id`");
    expect(result.stdout).toBe("$(echo pwned); `id`");
  });

  it("kills a run that outlives the timeout", async () => {
    const result = await run(sh("sleep 5"), "", tight);
    expect(result.killed).toBe("timeout");
  });

  it("kills a run that writes too much", async () => {
    const result = await run(sh("yes"), "", tight);
    expect(result.killed).toBe("output");
    expect(result.stdout.length).toBeLessThanOrEqual(tight.maxOutput);
  });

  // a set GHCRTS changes the ghc runtime's flags, -M64m included. the tool gets nothing of ours
  it("hands the tool an empty environment", async () => {
    process.env.GHCRTS = "-M1g";
    try {
      const result = await run({ bin: "/usr/bin/env", args: [] }, "");
      expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
    } finally {
      delete process.env.GHCRTS;
    }
  });

  it("rejects when the binary is missing", async () => {
    await expect(run({ bin: "/nope/missing", args: [] }, "")).rejects.toThrow(/ENOENT/);
  });
});

describe("runner server", () => {
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createRunnerServer(
      { echo: { bin: "/bin/cat", args: [] }, gone: { bin: "/nope/missing", args: [] }, slow: sh("cat >/dev/null; sleep 0.2") },
      tight,
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

  it("answers health checks", async () => {
    const res = await fetch(`${base}/healthz`);
    expect(res.status).toBe(200);
  });

  it("runs a known tool", async () => {
    const res = await fetch(`${base}/run/echo`, { method: "POST", body: "hi" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: 0, stdout: "hi", stderr: "" });
  });

  it("404s an unknown tool, including object builtins", async () => {
    expect((await fetch(`${base}/run/nope`, { method: "POST", body: "" })).status).toBe(404);
    expect((await fetch(`${base}/run/constructor`, { method: "POST", body: "" })).status).toBe(404);
  });

  it("405s a get on a run path", async () => {
    expect((await fetch(`${base}/run/echo`)).status).toBe(405);
  });

  it("413s input over the limit", async () => {
    const res = await fetch(`${base}/run/echo`, { method: "POST", body: "x".repeat(tight.maxInput + 1) });
    expect(res.status).toBe(413);
  });

  it("500s when the tool can't start", async () => {
    expect((await fetch(`${base}/run/gone`, { method: "POST", body: "" })).status).toBe(500);
  });

  it("429s past maxRuns, then frees the slot when the run ends", async () => {
    const first = fetch(`${base}/run/slow`, { method: "POST", body: "" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const busy = await fetch(`${base}/run/echo`, { method: "POST", body: "hi" });
    expect(busy.status).toBe(429);
    expect(busy.headers.get("retry-after")).toBe("1");
    expect((await first).status).toBe(200);
    expect((await fetch(`${base}/run/echo`, { method: "POST", body: "hi" })).status).toBe(200);
  });

  // a client that sends headers and half a body would otherwise hold the only slot for node's default 300 s
  it("cuts off a stalled body and frees its slot", async () => {
    const { port } = server.address() as AddressInfo;
    const started = Date.now();
    const socket = connect(port, "127.0.0.1");
    socket.write("POST /run/echo HTTP/1.1\r\nhost: runner\r\ncontent-length: 50\r\n\r\nhalf");
    const reply = await new Promise<string>((resolve) => {
      let got = "";
      socket.on("data", (d) => (got += d));
      socket.on("close", () => resolve(got));
    });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(reply).toMatch(/^HTTP\/1\.1 408/);
    expect((await fetch(`${base}/run/echo`, { method: "POST", body: "hi" })).status).toBe(200);
  });

  it("frees the slot when a run fails", async () => {
    expect((await fetch(`${base}/run/gone`, { method: "POST", body: "" })).status).toBe(500);
    expect((await fetch(`${base}/run/echo`, { method: "POST", body: "hi" })).status).toBe(200);
  });
});

describe("RUNNERS", () => {
  it("ships ddl-to-erd reading stdin", () => {
    expect(RUNNERS["ddl-to-erd"]).toEqual({ bin: "/usr/local/bin/ddl-to-erd", args: ["-"] });
  });
});
