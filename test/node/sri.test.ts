import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MERMAID } from "../../src/client";

// hits the cdn, so only on `pnpm check:sri`. run it after bumping mermaid's version
describe.runIf(process.env.CHECK_SRI)("mermaid integrity", () => {
  it("matches the bytes the cdn serves", async () => {
    const res = await fetch(MERMAID.src);
    expect(res.status).toBe(200);
    const hash = `sha384-${createHash("sha384").update(Buffer.from(await res.arrayBuffer())).digest("base64")}`;
    if (hash !== MERMAID.integrity) console.error(`mermaid hash is ${hash}`);
    expect(hash).toBe(MERMAID.integrity);
  }, 30_000);
});
