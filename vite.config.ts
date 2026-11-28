import { defineConfig } from "vite";

// Bundles src/main.ts into a single ES module. Static assets (manifest, templates,
// styles, localization) are copied by tools/copy-static.mjs after the bundle is written.
export default defineConfig({
  publicDir: false,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    target: "es2022",
    lib: {
      entry: "src/main.ts",
      formats: ["es"],
      fileName: () => "scripts/main.js",
    },
  },
});
