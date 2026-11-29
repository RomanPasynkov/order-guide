import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";

export const localHost = "127.0.0.1";
export const defaultApiPort = 3101;
export const defaultWebPort = 5180;

export function readProjectEnvironment(): NodeJS.ProcessEnv {
  const file = new URL("../../.env", import.meta.url);
  const local = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  return { ...local, ...process.env };
}

export function readPort(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const port = Number(env[name]?.trim() || fallback);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`${name} должен быть целым номером порта от 0 до 65535.`);
  }
  return port;
}
