import { defineConfig } from "vite";
import path from "path";

export default defineConfig({
  root: path.resolve(import.meta.dirname, "src/mobile"),
  build: {
    outDir: path.resolve(import.meta.dirname, "dist/mobile"),
    emptyOutDir: true,
  },
});
