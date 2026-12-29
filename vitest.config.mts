import { readFile } from "node:fs/promises";
import { defineConfig, type Plugin } from "vitest/config";

// The Convex Auth password component hashes with argon2id compiled to WebAssembly
// (password-hash-wasm), and imports the .wasm file as a module, the way the Convex
// bundler serves it. Vite does not, so tests load it the same way: a compiled
// WebAssembly.Module as the default export.
const wasmModule: Plugin = {
  name: "wasm-module",
  enforce: "pre",
  async load(id) {
    if (!id.endsWith(".wasm")) return null;
    const base64 = (await readFile(id)).toString("base64");
    return `const bytes = Uint8Array.from(atob(${JSON.stringify(base64)}), (c) => c.charCodeAt(0));
export default new WebAssembly.Module(bytes);`;
  },
};

export default defineConfig({
  plugins: [wasmModule],
  test: {
    // Closer to the Convex runtime than Node (convex-test docs)
    environment: "edge-runtime",
    include: ["convex/**/*.test.ts", "evals/**/*.test.ts", "src/**/*.test.ts"],
    // Transformed by Vite (not loaded by Node), so the .wasm import goes through the plugin above.
    server: { deps: { inline: ["password-hash-wasm"] } },
    // Convex Auth checks the token issuer against the deployment URL.
    // A fixed fake URL for the in-memory test backend; not a real deployment.
    env: { CONVEX_CLOUD_URL: "https://test.convex.cloud" },
  },
});
