import { mkdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Product } from "./contracts.ts";
import { readProjectEnvironment } from "./local-environment.ts";
import { openShop } from "./shop.ts";

export const dataDir = new URL("../../data/", import.meta.url);

export function openProjectShop(env = readProjectEnvironment()) {
  const filename = env.ORDER_GUIDE_DB ?? fileURLToPath(new URL("order-guide.sqlite", dataDir));
  const databasePath = filename === ":memory:" ? filename : resolve(filename);
  if (databasePath !== ":memory:") mkdirSync(dirname(databasePath), { recursive: true });
  const catalog = JSON.parse(readFileSync(new URL("menu.seed.json", dataDir), "utf8")) as Product[];
  return { ...openShop(databasePath, catalog), databasePath };
}
