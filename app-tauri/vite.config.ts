import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// The UI is the SAME source as the Electron app (../app/src). Only the bridge
// (window.flowtype) differs: src/bridge.ts talks to Rust instead of Electron.
export default defineConfig({
  base: "./",
  envPrefix: "FLOWTYPE_PUBLIC_",
  clearScreen: false,
  // packages imported by ../app/src (Shoelace…) resolve from ../app/node_modules
  build: {
    target: "chrome130",
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
    rollupOptions: { input: { main: r("./index.html"), overlay: r("./overlay.html") } },
  },
  server: { port: 5174, strictPort: true, fs: { allow: [".."] } },
});
