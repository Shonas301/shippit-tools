// the menu. each tool also needs a runner in container/runner.ts, a test holds the two together
export interface Tool {
  name: string;
  title: string;
  summary: string;
  input: { label: string; example: string };
  // mermaid output also gets a rendered diagram view
  output: "text" | "mermaid";
}

// same cap as the runner's. checked here first so a big paste never reaches the container
export const MAX_INPUT = 256 * 1024;

export const TOOLS: Tool[] = [
  {
    name: "ddl-to-erd",
    title: "ddl → erd",
    summary: "paste sql ddl (postgres, mysql, sqlite), get a mermaid erDiagram back.",
    input: {
      label: "sql ddl",
      example: [
        "create table orgs (",
        "  id int primary key,",
        "  name text not null",
        ");",
        "",
        "create table users (",
        "  id int primary key,",
        "  org_id int not null references orgs(id),",
        "  email text unique",
        ");",
        "",
      ].join("\n"),
    },
    output: "mermaid",
  },
];

export function findTool(name: string): Tool | undefined {
  return TOOLS.find((tool) => tool.name === name);
}

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  killed?: "timeout" | "output";
}

export type Run = (tool: Tool, input: string) => Promise<RunResult>;

// the runner is at its concurrency cap. a moment later it won't be
export class RunnerBusy extends Error {}
