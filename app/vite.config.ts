import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

import { frozenPrototypeFix } from "./frozenPrototype.ts";

// Tauri serves the built files itself; the dev server is only for `tauri dev` (port 1420, loopback only).
export default defineConfig({
  plugins: [frozenPrototypeFix(), react(), tailwindcss()],
  // Not pre-bundled, so the dev server gives xterm.js the same fix as the build (frozenPrototype.ts).
  optimizeDeps: { exclude: ["@xterm/xterm"] },
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: "127.0.0.1" },
  // The diagram worker (src/ui/drawing.worker.ts) loads each kind of diagram when one is drawn.
  worker: { format: "es" },
  build: {
    target: ["es2022", "safari16"], outDir: "dist", emptyOutDir: true, sourcemap: false,
    // The installer is a page of its own (src/installer.tsx): it loads nothing of the app.
    rollupOptions: { input: { index: "index.html", installer: "installer.html" } },
  },
});
