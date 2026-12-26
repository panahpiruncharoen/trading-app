import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [tailwindcss(), reactRouter()],
  resolve: {
    tsconfigPaths: true,
  },
  // find every package the pages use when the dev server starts; one found later is bundled again while
  // a page is loading, which breaks that page's requests and failed the first e2e test
  optimizeDeps: {
    entries: ["app/**/*.{ts,tsx}", "!app/**/*.test.ts"],
  },
});
