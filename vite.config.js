import { defineConfig } from "vite";
import { crx } from "@crxjs/vite-plugin";
import manifest from "./manifest.json";

export default defineConfig({
  publicDir: "public",
  build: {
    rollupOptions: {
      input: {
        control: "src/control/control.html",
        home: "src/pages/home.html",
        settings: "src/pages/settings.html"
      }
    }
  },
  plugins: [crx({ manifest })]
});
