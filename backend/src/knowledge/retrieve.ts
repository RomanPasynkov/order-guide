import { CHAT_PRODUCT_LIMIT } from "../contracts.ts";
import { loadEmbedder } from "../embeddings/model.ts";
import type { openKnowledgeStore, SearchContext } from "./store.ts";
import { openSqliteVecSearch } from "./sqlite-vec-search.ts";

function readLimit(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const limit = Number(env[name]?.trim() || fallback);
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new Error(`${name} должен быть целым неотрицательным числом.`);
  }
  return limit;
}

export function createRetriever(store: ReturnType<typeof openKnowledgeStore>, databasePath: string, env: NodeJS.ProcessEnv) {
  let encoder: ReturnType<typeof loadEmbedder> | undefined;
  const limits = {
    rules: readLimit(env, "ORDER_GUIDE_RULES_LIMIT", 1),
    products: readLimit(env, "ORDER_GUIDE_PRODUCTS_LIMIT", CHAT_PRODUCT_LIMIT),
  };
  const databaseSearch = databasePath === ":memory:" ? undefined : openSqliteVecSearch(databasePath);

  return {
    warmup() {
      if (databaseSearch) console.log(`Векторный поиск SQLite: ${databaseSearch.engine}.`);
    },
    async search(question: string): Promise<SearchContext> {
      const { fragments, articles, products } = store.counts();
      if (!databaseSearch || !(fragments || articles || products)) return { rules: [], products: [] };
      encoder ??= loadEmbedder().catch((error: unknown) => {
        encoder = undefined;
        throw error;
      });
      const [vector] = await (await encoder).encode("query", [question]);
      return databaseSearch.search(vector, "article", limits);
    },
    async close() {
      const embedder = await encoder?.catch(() => undefined);
      try {
        if (embedder) await embedder.dispose();
      } finally {
        databaseSearch?.close();
      }
    },
  };
}
