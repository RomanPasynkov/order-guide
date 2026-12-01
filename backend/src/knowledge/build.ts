import { readFileSync } from "node:fs";
import { loadEmbedder } from "../embeddings/model.ts";
import { dataDir, openProjectShop } from "../project-shop.ts";
import { describeContains, loadGlossary } from "./ingredients.ts";
import { productFacts } from "./menu-facts.ts";
import type { Compositions } from "./menu-facts.ts";
import { openKnowledgeStore } from "./store.ts";
import type { KnowledgeArticle, SearchDocument } from "./store.ts";

function readData<T>(name: string): T {
  return JSON.parse(readFileSync(new URL(name, dataDir), "utf8")) as T;
}

async function build() {
  const articles = readData<KnowledgeArticle[]>("knowledge.seed.json");
  const searchFacts = readData<Record<string, string>>("menu-search-facts.json");
  const compositions = readData<Compositions>("menu-compositions.json");
  const glossary = loadGlossary(dataDir);
  const shop = openProjectShop();
  try {
    if (shop.databasePath === ":memory:") throw new Error("Для сборки индекса укажите постоянный SQLite-файл.");
    const store = openKnowledgeStore(shop.db);
    const rules = articles.flatMap((article) => article.sections.map((section): SearchDocument => ({
      ...section, sourceType: "rule", sourceId: article.id, variant: "fragment",
    })));
    const ingredients = [...glossary.groups, ...glossary.ingredients].map((entry): SearchDocument => ({
      id: `ingredient:${entry.id}`, sourceType: "ingredient", sourceId: entry.id, variant: "entry",
      title: entry.title, text: entry.text,
    }));
    const menu = shop.menu();
    const facts = productFacts(menu, compositions, glossary.groups);
    const products = menu.flatMap<SearchDocument>((product) => {
      const fact = facts.get(product.id)!;
      const name = `${product.name}. Категория: ${product.category}.`;
      const described = product.description ? `Состав или описание: ${product.description}.` : "Состав не указан.";
      const detailed = fact.details && fact.details !== product.description ? ` Подробный состав: ${fact.details}.` : "";
      const composition = `${described}${detailed}`;
      const semanticFact = searchFacts[product.id]?.trim();
      if (!semanticFact) throw new Error(`Добавьте проверенные признаки для блюда «${product.name}».`);
      const { contains, possibly } = describeContains(fact.contains);
      const features = [contains && `Содержит: ${contains}.`, possibly && `Возможно содержит: ${possibly}.`].filter(Boolean).join(" ");
      const semantic = features ? `${semanticFact}. ${features}` : semanticFact;
      const texts = [
        ["name", name],
        ["composition", `${product.name}. ${composition}`],
        ["semantic", semantic],
        ["full", `${name} ${composition} Признаки: ${semantic}`],
      ] as const;
      return texts.map(([variant, text]) => ({
        id: `product:${product.id}:${variant}`, sourceType: "product", sourceId: product.id,
        title: product.name, variant, text,
      }));
    });

    const groups = [rules, ingredients, products];
    const entries = groups.flat();
    console.log(`Построение ${entries.length} эмбеддингов из локального кэша модели…`);
    const embedder = await loadEmbedder();
    try {
      const vectors: Float32Array[] = [];
      for (const group of groups) {
        const input = group.map(({ sourceType, title, text }) => sourceType === "product" ? text : `${title}\n${text}`);
        for (let offset = 0; offset < input.length; offset += 8) {
          vectors.push(...await embedder.encode("passage", input.slice(offset, offset + 8)));
        }
      }
      store.replace(entries, vectors, facts);
      const counts = store.counts();
      const incomplete = [...facts.values()].filter(({ complete }) => !complete).length;
      console.log(`SQLite: ${counts.fragments} правил, ${counts.ingredients} записей справочника, ${counts.products} текстов меню.`);
      console.log(`Признаки блюд: ${facts.size} позиций, без полного состава ${incomplete}.`);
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
