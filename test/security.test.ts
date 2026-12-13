import { describe, expect, it } from "vitest";
import { httpsUpgrade } from "../src/security";

describe("httpsUpgrade", () => {
  it.each([
    ["http://tools.shippit.live/ddl-to-erd?a=1", "https://shippit.live", "https://tools.shippit.live/ddl-to-erd?a=1"],
    ["https://tools.shippit.live/", "https://shippit.live", null],
    ["http://localhost:8789/", "http://localhost:8787", null],
    ["http://localhost/", "https://shippit.live", null],
    ["http://notshippit.live/", "https://shippit.live", null],
    // a trailing dot is the same host, and a stray port can't carry tls
    ["http://tools.shippit.live./x", "https://shippit.live", "https://tools.shippit.live/x"],
    ["http://shippit.live../x", "https://shippit.live", "https://shippit.live/x"],
    ["http://tools.shippit.live:8080/x", "https://shippit.live", "https://tools.shippit.live/x"],
  ])("%s under %s -> %s", (req, origin, want) => {
    expect(httpsUpgrade(req, origin)).toBe(want);
  });
});
