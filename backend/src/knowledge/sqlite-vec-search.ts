import { createRequire } from "node:module";
import { DatabaseSync } from "node:sqlite";
import type { SQLOutputValue } from "node:sqlite";
import { dimensions } from "../embeddings/model.ts";
import { prepareSqlSearch } from "./store.ts";

const require = createRequire(import.meta.url);

function cosineDistance(left: SQLOutputValue, right: SQLOutputValue): number {
  if (!(left instanceof Uint8Array) || !(right instanceof Uint8Array)
      || left.byteLength !== dimensions * 4 || right.byteLength !== dimensions * 4) {
    throw new Error("Для поиска нужны два BLOB-вектора Float32 по 384 числа.");
  }
  const a = new DataView(left.buffer, left.byteOffset, left.byteLength);
  const b = new DataView(right.buffer, right.byteOffset, right.byteLength);
  let dot = 0;
  let leftNorm = 0;
  let rightNorm = 0;
  for (let offset = 0; offset < left.byteLength; offset += 4) {
    const x = a.getFloat32(offset, true);
    const y = b.getFloat32(offset, true);
    dot += x * y;
    leftNorm += x * x;
    rightNorm += y * y;
  }
  return 1 - dot / Math.sqrt(leftNorm * rightNorm);
}

export function openSqliteVecSearch(databasePath: string) {
  const db = new DatabaseSync(databasePath, { readOnly: true, allowExtension: true });
  try {
    let engine: string;
    try {
      const { load } = require("sqlite-vec") as { load: (db: DatabaseSync) => void };
      load(db);
      const version = db.prepare("SELECT vec_version() AS version").get()?.version;
      engine = `sqlite-vec ${version}`;
    } catch (error) {
      console.warn("sqlite-vec недоступен. SQLite использует встроенную функцию сравнения BLOB.", error);
      db.function("vec_distance_cosine", { deterministic: true }, cosineDistance);
      engine = "SQLite BLOB (Node.js)";
    } finally {
      db.enableLoadExtension(false);
    }
    db.exec("PRAGMA busy_timeout = 4000;");
    return { engine, search: prepareSqlSearch(db), close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
