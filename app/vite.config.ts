import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  base: "./", // loaded from file:// inside Electron
  // The API key must never be baked into the bundle: the main process reads it
  // from the DPAPI vault. Only expose non-secret VITE_* values.
  envPrefix: "FLOWTYPE_PUBLIC_",
  build: {
    target: "chrome130",
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: { main: r("./index.html"), overlay: r("./overlay.html") },
    },
  },
  server: { port: 5173, strictPort: true },
});
