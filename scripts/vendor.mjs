// copies each tool's committed source into container/vendor/<name> for the image build.
// committed only (git archive), so local edits and build dirs never ship
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// tool name -> git repo + ref. dir is relative to this repo
export const SOURCES = {
  "ddl-to-erd": { dir: "../../../friends/ddl-to-erd", ref: "dd37a503b1e3a0f5328b2a3f4412f911f4c52fd7" },
};

export function vendor(name, { dir, ref }) {
  const repo = resolve(root, dir);
  const out = resolve(root, "container/vendor", name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const sha = execFileSync("git", ["-C", repo, "rev-parse", ref], { encoding: "utf8" }).trim();
  const tar = execFileSync("git", ["-C", repo, "archive", "--format=tar", sha], { maxBuffer: 64 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", out], { input: tar });
  return { name, sha, out };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const [name, source] of Object.entries(SOURCES)) {
    const { sha, out } = vendor(name, source);
    console.log(`${name} @ ${sha.slice(0, 7)} -> ${out}`);
  }
}
