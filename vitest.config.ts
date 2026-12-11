import { defineConfig } from "vitest/config";

// the app takes its runner as an argument, so everything runs in node: no container, no workerd
export default defineConfig({
  test: { environment: "node", include: ["test/**/*.test.ts"] },
});
