import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  envDir: "..",
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        sampleIngest: fileURLToPath(new URL("./sample-ingest.html", import.meta.url)),
        customerSetup: fileURLToPath(new URL("./customer-setup.html", import.meta.url)),
      },
    },
  },
  server: {
    // `shared/thresholds.json` sits above the Vite root so the Rust API can
    // compile in the same file.
    fs: { allow: [".."] },
    proxy: {
      "/api": "http://127.0.0.1:8080",
    },
  },
});
