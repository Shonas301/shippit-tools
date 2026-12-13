import { describe, expect, it } from "vitest";
import { callRunner, RunnerBusy, RunnerStarting, TOOLS } from "../src/tools";

const tool = TOOLS[0];
const answering = (res: Response) => ({ fetch: async () => res });

describe("callRunner", () => {
  it("posts the input to the tool's path and returns the run", async () => {
    let seen: Request | undefined;
    const runner = {
      fetch: async (req: Request) => {
        seen = req;
        return Response.json({ code: 0, stdout: "erDiagram\n", stderr: "" });
      },
    };
    expect(await callRunner(runner, tool, "create table t (id int);")).toEqual({ code: 0, stdout: "erDiagram\n", stderr: "" });
    expect(seen?.method).toBe("POST");
    expect(new URL(seen!.url).pathname).toBe(`/run/${tool.name}`);
    expect(await seen?.text()).toBe("create table t (id int);");
  });

  it("throws RunnerBusy on the runner's 429", async () => {
    await expect(callRunner(answering(new Response("busy", { status: 429 })), tool, "x")).rejects.toBeInstanceOf(RunnerBusy);
  });

  // the containers lib's own answer while no instance is up or one is provisioning
  it("throws RunnerStarting on a 503", async () => {
    await expect(callRunner(answering(new Response("no instance", { status: 503 })), tool, "x")).rejects.toBeInstanceOf(RunnerStarting);
  });

  it("throws a plain error with the status on anything else", async () => {
    const err = await callRunner(answering(new Response("boom", { status: 500 })), tool, "x").catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(RunnerBusy);
    expect(String(err)).toContain("runner answered 500: boom");
  });

  it("gives up on a runner that never answers", async () => {
    // held like a real fetch would: undici links a request's signal to its source weakly, so an unheld one can be gc'd
    const held: Request[] = [];
    const hung = {
      fetch: (req: Request) => {
        held.push(req);
        return new Promise<Response>((_, reject) => req.signal.addEventListener("abort", () => reject(req.signal.reason)));
      },
    };
    const started = Date.now();
    await expect(callRunner(hung, tool, "x", 50)).rejects.toThrow(/timeout/);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
