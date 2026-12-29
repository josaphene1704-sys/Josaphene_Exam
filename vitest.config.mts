import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Closer to the Convex runtime than Node (convex-test docs)
    environment: "edge-runtime",
    include: ["convex/**/*.test.ts", "evals/**/*.test.ts"],
    // Convex Auth checks the token issuer against the deployment URL.
    // A fixed fake URL for the in-memory test backend; not a real deployment.
    env: { CONVEX_CLOUD_URL: "https://test.convex.cloud" },
  },
});
