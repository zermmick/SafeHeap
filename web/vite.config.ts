import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  envDir: "..",
  server: {
    // `shared/thresholds.json` sits above the Vite root so the Rust API can
    // compile in the same file.
    fs: { allow: [".."] },
    proxy: {
      "/api": "http://127.0.0.1:8080",
    },
  },
});
