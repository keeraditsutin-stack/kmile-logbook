import fs from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/* Copies the OCR engine and its English model out of node_modules into
   public/ocr so scanned PDFs are read without calling any outside service. */
const ocrAssets = () => ({
  name: "ocr-assets",
  config() {
    const nm = "node_modules/";
    fs.mkdirSync("public/ocr", { recursive: true });
    for (const f of [
      "tesseract.js/dist/worker.min.js",
      "tesseract.js-core/tesseract-core-lstm.wasm.js",
      "tesseract.js-core/tesseract-core-simd-lstm.wasm.js",
      "tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js",
      "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz",
    ]) fs.copyFileSync(nm + f, "public/ocr/" + f.split("/").pop());
  },
});

export default defineConfig({
  base: "/kmile-logbook/",
  plugins: [ocrAssets(), react()],
  server: { port: 5173, open: false },
});
