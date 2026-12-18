import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// The AppSync endpoint and public API key, from the Amplify sandbox outputs. Only these two
// values reach the browser (not the whole outputs file).
const outputs = JSON.parse(readFileSync(new URL("./amplify_outputs.json", import.meta.url), "utf8"));

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  define: {
    __API_URL__: JSON.stringify(outputs.data.url),
    __API_KEY__: JSON.stringify(outputs.data.api_key),
  },
});
