// runs inside the container under node's type stripping: erasable syntax only
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

export interface Runner {
  bin: string;
  args: string[];
}

// tool name -> binary. the worker only forwards names it knows, this is the second gate
export const RUNNERS: Record<string, Runner> = {
  "ddl-to-erd": { bin: "/usr/local/bin/ddl-to-erd", args: ["-"] },
};

export interface Limits {
  maxInput: number;
  maxOutput: number;
  timeoutMs: number;
  // runs at once. each ghc binary caps its own heap, see the Dockerfile
  maxRuns: number;
  // headers + body. node's default is 300 s, long enough for a stalled body to hold a slot
  requestTimeoutMs: number;
}

// one run at a time: lite's 1/16 vcpu is shared, so two big runs each get half and both outrun the timeout.
// memory isn't the limit then (node + 1 run at -M64m in 256 mib)
export const LIMITS: Limits = { maxInput: 64 * 1024, maxOutput: 1024 * 1024, timeoutMs: 5000, maxRuns: 1, requestTimeoutMs: 10_000 };

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  // set when the run was cut short: timeout or too much output
  killed?: "timeout" | "output";
}

// no shell: input goes in on stdin, never on the command line. no env either: a GHCRTS would reach the ghc runtime
export function run(runner: Runner, input: string, limits: Limits = LIMITS): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(runner.bin, runner.args, { stdio: ["pipe", "pipe", "pipe"], env: {} });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let killed: RunResult["killed"];

    const kill = (why: NonNullable<RunResult["killed"]>) => {
      if (killed) return;
      killed = why;
      child.kill("SIGKILL");
    };
    const timer = setTimeout(() => kill("timeout"), limits.timeoutMs);
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > limits.maxOutput) return kill("output");
      into.push(chunk);
    };

    child.stdout.on("data", collect(out));
    child.stderr.on("data", collect(err));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
        ...(killed ? { killed } : {}),
      });
    });
    // a tool that exits without reading stdin closes the pipe under us
    child.stdin.on("error", (e) => console.error(`${runner.bin}: stdin write failed:`, e.message));
    child.stdin.end(input);
  });
}

class TooLarge extends Error {}

function readBody(req: IncomingMessage, max: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    // past the cap, keep draining so the 413 still reaches the caller. the worker caps first
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= max) chunks.push(chunk);
    });
    req.on("end", () =>
      size > max ? reject(new TooLarge(`input over ${max} bytes`)) : resolve(Buffer.concat(chunks).toString("utf8")),
    );
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...headers });
  res.end(JSON.stringify(body));
}

export function createRunnerServer(runners: Record<string, Runner> = RUNNERS, limits: Limits = LIMITS): Server {
  let active = 0;
  const timeouts = {
    requestTimeout: limits.requestTimeoutMs,
    headersTimeout: limits.requestTimeoutMs,
    // how often node looks for expired requests. its 30 s default would stretch the timeout
    connectionsCheckingInterval: Math.min(1000, limits.requestTimeoutMs),
  };
  return createServer(timeouts, async (req, res) => {
    const url = new URL(req.url ?? "/", "http://runner");
    if (req.method === "GET" && url.pathname === "/healthz") return json(res, 200, { ok: true });

    const match = url.pathname.match(/^\/run\/([a-z0-9-]+)$/);
    if (!match) return json(res, 404, { error: "not found" });
    if (req.method !== "POST") return json(res, 405, { error: "post only" });
    const runner = Object.hasOwn(runners, match[1]) ? runners[match[1]] : undefined;
    if (!runner) return json(res, 404, { error: `no tool named ${match[1]}` });
    // 429, not 503: the containers lib answers 503 itself when no instance is up
    if (active >= limits.maxRuns) {
      req.resume();
      return json(res, 429, { error: "busy" }, { "retry-after": "1" });
    }

    active++;
    try {
      const input = await readBody(req, limits.maxInput);
      return json(res, 200, await run(runner, input, limits));
    } catch (e) {
      if (e instanceof TooLarge) return json(res, 413, { error: e.message });
      console.error(`run ${match[1]} failed:`, e);
      return json(res, 500, { error: "run failed" });
    } finally {
      active--;
    }
  });
}

// entrypoint when run directly in the container
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.PORT ?? 8080);
  createRunnerServer().listen(port, () => console.log(`runner listening on :${port}`));
}
