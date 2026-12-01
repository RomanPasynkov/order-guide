import { readFileSync } from "node:fs";
import { loadEmbedder } from "../embeddings/model.ts";
import { dataDir, openProjectShop } from "../project-shop.ts";
import { openKnowledgeStore } from "./store.ts";
import type { RuleDocument, SearchDocument } from "./store.ts";

interface Article {
  id: string;
  title: string;
  sections: (Pick<RuleDocument, "id" | "title" | "text"> & { includeMenuCategories?: boolean })[];
}

async function build() {
  const articles = JSON.parse(readFileSync(new URL("knowledge.seed.json", dataDir), "utf8")) as Article[];
  const facts = JSON.parse(readFileSync(new URL("menu-search-facts.json", dataDir), "utf8")) as Record<string, string>;
  const shop = openProjectShop();
  try {
    if (shop.databasePath === ":memory:") throw new Error("Для сборки индекса укажите постоянный SQLite-файл.");
    const store = openKnowledgeStore(shop.db);
    const categories = shop.menuCategories();
    const rules = articles.flatMap<SearchDocument>((article) => {
      const sections = article.sections.map(({ id, title, text, includeMenuCategories }) => ({
        id, title,
        text: includeMenuCategories && categories.length
          ? `${text}\n\nКатегории меню: ${categories.join(", ")}.`
          : text,
      }));
      return [
        ...sections.map((section): SearchDocument => ({
          ...section, sourceType: "rule", sourceId: article.id, variant: "fragment",
        })),
        {
          id: article.id, sourceType: "rule", sourceId: article.id, variant: "article", title: article.title,
          text: sections.map((section) => `${section.title}\n${section.text}`).join("\n\n"),
        },
      ];
    });
    const products = shop.menu().flatMap<SearchDocument>((product) => {
      const name = `${product.name}. Категория: ${product.category}.`;
      const composition = product.description ? `Состав или описание: ${product.description}.` : "Состав не указан.";
      const semantic = facts[product.id]?.trim();
      if (!semantic) throw new Error(`Добавьте проверенные признаки для блюда «${product.name}».`);
      const texts = [
        ["name", name],
        ["composition", `${product.name}. ${composition}`],
        ["semantic", semantic],
        ["full", `${name} ${composition} Признаки: ${semantic}.`],
      ] as const;
      return texts.map(([variant, text]) => ({
        id: `product:${product.id}:${variant}`, sourceType: "product", sourceId: product.id,
        title: product.name, variant, text,
      }));
    });

    const entries = [...rules, ...products];
    const input = entries.map(({ sourceType, title, text }) => sourceType === "rule" ? `${title}\n${text}` : text);
    console.log(`Построение ${input.length} эмбеддингов из локального кэша модели…`);
    const embedder = await loadEmbedder();
    try {
      const vectors: Float32Array[] = [];
      for (let offset = 0; offset < input.length; offset += 8) {
        vectors.push(...await embedder.encode("passage", input.slice(offset, offset + 8)));
      }
      store.replace(entries, vectors);
      const counts = store.counts();
      console.log(`SQLite: ${counts.fragments} фрагментов, ${counts.articles} статей, ${counts.products} текстов меню.`);
    } finally {
      await embedder.dispose();
    }
  } finally {
    shop.close();
  }
}

try {
  await build();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Не удалось построить эмбеддинги.");
  process.exitCode = 1;
}
