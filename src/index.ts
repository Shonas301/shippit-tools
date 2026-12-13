import { Container, getContainer } from "@cloudflare/containers";
import { createApp, type Env as AppEnv } from "./app";
import { callRunner, type Run } from "./tools";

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
  RUN_LIMIT: RateLimit;
}

// one named instance is plenty at this traffic. getRandom over a pool if it ever isn't
export const runOnContainer =
  (env: Env): Run =>
  (tool, input) =>
    callRunner(getContainer(env.RUNNER, "tools"), tool, input);

export default createApp((env) => runOnContainer(env as Env));
