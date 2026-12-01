import { loadEmbedder } from "../embeddings/model.ts";
import type { FactProduct, openKnowledgeStore, RankedProduct, SearchContext } from "./store.ts";
import { openSqliteVecSearch } from "./sqlite-vec-search.ts";

const MENU_SEARCH_LIMIT = 5;

function readLimit(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const limit = Number(env[name]?.trim() || fallback);
  if (!Number.isSafeInteger(limit) || limit < 0) {
    throw new Error(`${name} должен быть целым неотрицательным числом.`);
  }
  return limit;
}

export interface Retriever {
  menu(query: string): Promise<RankedProduct[]>;
  rules(query: string): Promise<SearchContext["rules"]>;
  ingredients(query: string): Promise<{ title: string; text: string }[]>;
  products(ids: string[]): FactProduct[];
}

export function createRetriever(
  store: ReturnType<typeof openKnowledgeStore>,
  databasePath: string,
  env: NodeJS.ProcessEnv,
) {
  let encoder: ReturnType<typeof loadEmbedder> | undefined;
  const limits = {
    rules: readLimit(env, "ORDER_GUIDE_RULES_LIMIT", 3),
    products: Math.min(readLimit(env, "ORDER_GUIDE_PRODUCTS_LIMIT", MENU_SEARCH_LIMIT), MENU_SEARCH_LIMIT),
    ingredients: 2,
  };
  const databaseSearch = databasePath === ":memory:" ? undefined : openSqliteVecSearch(databasePath);

  async function encode(query: string) {
    const { fragments, products, ingredients } = store.counts();
    if (!databaseSearch || !(fragments || products || ingredients)) return undefined;
    encoder ??= loadEmbedder(true, env.ORDER_GUIDE_EMBEDDINGS_URL ?? null).catch((error: unknown) => {
      encoder = undefined;
      throw error;
    });
    const [vector] = await (await encoder).encode("query", [query]);
    return { vector, search: databaseSearch };
  }

  const retriever: Retriever = {
    async menu(query) {
      const encoded = await encode(query);
      return encoded ? encoded.search.menu(encoded.vector, limits.products) : [];
    },
    async rules(query) {
      const encoded = await encode(query);
      return encoded ? encoded.search.rules(encoded.vector, limits.rules) : [];
    },
    async ingredients(query) {
      const encoded = await encode(query);
      return encoded ? encoded.search.ingredients(encoded.vector, limits.ingredients).map(({ title, text }) => ({ title, text })) : [];
    },
    products(ids) {
      return ids.length && databaseSearch ? databaseSearch.products(ids) : [];
    },
  };

  return {
    ...retriever,
    warmup() {
      if (databaseSearch) console.log(`Векторный поиск SQLite: ${databaseSearch.engine}.`);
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
