import { Container, getContainer } from "@cloudflare/containers";
import { createApp, type Env as AppEnv } from "./app";
import { RunnerBusy, type Run, type RunResult } from "./tools";

// one linux box holding every tool's binary behind container/runner.ts
export class ToolRunner extends Container {
  defaultPort = 8080;
  // sleeps when idle, so a quiet month costs cents. first run after costs a cold start
  sleepAfter = "5m";
  // the tools read stdin and write stdout. nothing in there should reach out
  enableInternet = false;
}

export interface Env extends AppEnv {
  RUNNER: DurableObjectNamespace<ToolRunner>;
}

// one named instance is plenty at this traffic. getRandom over a pool if it ever isn't
export const runOnContainer =
  (env: Env): Run =>
  async (tool, input) => {
    const res = await getContainer(env.RUNNER, "tools").fetch(
      new Request(`http://runner/run/${tool.name}`, { method: "POST", body: input }),
    );
    if (res.status === 429) throw new RunnerBusy(await res.text());
    if (!res.ok) throw new Error(`runner answered ${res.status}: ${await res.text()}`);
    return (await res.json()) as RunResult;
  };

export default createApp((env) => runOnContainer(env as Env));
