# shippit-tools

tools.shippit.live: a menu of small tools, each a binary run in a container.

- `src/` hono worker. `/` is the menu, `/<tool>` has input on the left and output on the right, `POST /api/run/<tool>` runs one. a plain form post works without js
- `container/` one linux image holding every tool's binary behind `runner.ts`, a node http shim: `POST /run/<tool>`, body on stdin, no shell, empty env, 5 s timeout, 64 kb in, 1 mb out, 10 s to send the request, 1 run at a time (429 past that, the worker says busy). no internet (`enableInternet = false`). ghc binaries link `-with-rtsopts=-M64m`, sized so a run + node fit a 256 mib `lite` instance
- `src/security.ts` csp (no inline script, `frame-ancestors 'none'`) and hsts on every response, and cross-site posts refused by `sec-fetch-site` then `origin`. curl, which sends neither, is let through
- runs are rate limited per ip (`RUN_LIMIT`, 10 a minute) and size-capped before the body is read. empty input never reaches the container
- mermaid is the single-file build from jsdelivr with an sri hash. after bumping its version, `pnpm check:sri` prints the new hash
- the worker reaches the container through a durable object (`ToolRunner`, `@cloudflare/containers`). it sleeps after 5 minutes idle; the first run after that takes a few seconds

## adding a tool

1. `src/tools.ts`: menu entry (title, summary, example input, `text` or `mermaid` output)
2. `container/runner.ts`: name -> binary path and args
3. `scripts/vendor.mjs`: where its source lives (a public git url + full commit sha, fetched at build time, so push the commit first)
4. `container/Dockerfile`: a build stage, then copy the binary to the path from step 2

`test/node/wiring.test.ts` fails until all four agree.

## dev

needs docker running (wrangler builds the image).

```sh
pnpm test        # app + runner + wiring
pnpm lint
pnpm typecheck
pnpm dev --port 8789 --var SHIPPIT_ORIGIN:http://localhost:8787
pnpm run deploy  # vendors sources, builds + pushes the image, deploys the worker
```

wrangler is pinned to 4.172.1: 4.173 pulls undici 8, which needs node's zstd (node ≥ 23.8).
