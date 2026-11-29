import { defineConfig, loadEnv } from "vite";
import vue from "@vitejs/plugin-vue";
import vuetify from "vite-plugin-vuetify";
import path from "path";

export default defineConfig(({ mode }) => {
  // Read VITE_* values from frontend/.env* files (and the process environment).
  const env = loadEnv(mode, __dirname, "");
  // Backend the dev server proxies /api and /socket.io to. Defaults to a local backend.
  const target = env.VITE_API_PROXY_TARGET || "http://localhost:3000";

  return {
    plugins: [vue(), vuetify({ autoImport: true })],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "src"),
      },
    },
    server: {
      port: 8080,
      proxy: {
        "/api": {
          target,
          changeOrigin: true,
        },
        "/socket.io": {
          target,
          ws: true,
          changeOrigin: true,
        },
      },
    },
  };
});
