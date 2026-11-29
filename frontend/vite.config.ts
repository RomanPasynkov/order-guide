import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { defaultApiPort, defaultWebPort, localHost, readPort, readProjectEnvironment } from "../backend/src/local-environment.ts";

const env = readProjectEnvironment();
const apiPort = readPort(env, "ORDER_GUIDE_API_PORT", defaultApiPort);
const webPort = readPort(env, "ORDER_GUIDE_WEB_PORT", defaultWebPort);
if (apiPort === 0 || apiPort === webPort) {
  throw new Error("Для совместного запуска укажите фиксированный ORDER_GUIDE_API_PORT, отличный от ORDER_GUIDE_WEB_PORT.");
}
const api = `http://${localHost}:${apiPort}`;

export default defineConfig({
  plugins: [react()],
  server: {
    host: localHost,
    port: webPort,
    strictPort: true,
    proxy: { "/api": api, "/media": api },
  },
});
