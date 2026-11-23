import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// UI = src/ui (ported unchanged from the old Electron app, branch `electron`).
// src/bridge.ts provides window.flowtype by talking to Rust (src-tauri).
export default defineConfig({
  base: "./",
  envPrefix: "FLOWTYPE_PUBLIC_",
  clearScreen: false,
  build: {
    target: "chrome130",
    outDir: "dist",
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
    rollupOptions: { input: { main: r("./index.html"), overlay: r("./overlay.html") } },
  },
  server: { port: 5174, strictPort: true },
});
