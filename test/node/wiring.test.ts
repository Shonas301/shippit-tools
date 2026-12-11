import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LIMITS, RUNNERS } from "../../container/runner";
import { MAX_INPUT, TOOLS } from "../../src/tools";
// @ts-expect-error plain .mjs script, no types
import { SOURCES } from "../../scripts/vendor.mjs";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

// a tool is three entries in three places. drift ships a menu item that 404s in the container
describe("tool wiring", () => {
  const menu = TOOLS.map((tool) => tool.name).sort();

  it("gives every menu tool a runner, and nothing else", () => {
    expect(Object.keys(RUNNERS).sort()).toEqual(menu);
  });

  it("vendors a source for every runner", () => {
    expect(Object.keys(SOURCES).sort()).toEqual(menu);
  });

  it("builds and copies each runner's binary in the image", () => {
    const dockerfile = read("container/Dockerfile");
    for (const [name, runner] of Object.entries(RUNNERS)) {
      expect(dockerfile).toContain(`COPY vendor/${name}/ .`);
      expect(dockerfile).toContain(` ${runner.bin}\n`);
    }
  });

  it("caps input the same in the worker and the runner", () => {
    expect(MAX_INPUT).toBe(LIMITS.maxInput);
  });
});

describe("wrangler config", () => {
  const toml = read("wrangler.toml");

  it("answers on tools.shippit.live", () => {
    expect(toml).toMatch(/pattern\s*=\s*"tools\.shippit\.live"\s*\ncustom_domain\s*=\s*true/);
  });

  it("binds the container class the worker exports", () => {
    const index = read("src/index.ts");
    expect(index).toContain("export class ToolRunner extends Container");
    expect(toml).toMatch(/\[\[containers\]\]\nclass_name = "ToolRunner"/);
    expect(toml).toMatch(/\[\[durable_objects\.bindings\]\]\nname = "RUNNER"\nclass_name = "ToolRunner"/);
    expect(toml).toContain(`new_sqlite_classes = ["ToolRunner"]`);
  });

  it("builds the image from the container dir", () => {
    expect(toml).toContain(`image = "./container/Dockerfile"`);
    expect(toml).toContain(`image_build_context = "./container"`);
  });

  it("vendors sources before every deploy and dev run", () => {
    const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(scripts.deploy).toMatch(/^node scripts\/vendor\.mjs && wrangler deploy/);
    expect(scripts.dev).toMatch(/^node scripts\/vendor\.mjs && wrangler dev/);
  });
});
