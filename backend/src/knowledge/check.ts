import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { dot, loadEmbedder } from "../embeddings/model.ts";
import { readFileSync } from "node:fs";
import { experimentalMessages } from "../llm/chat-context.ts";
import { catalogOverview, consult } from "../llm/consultant.ts";
import { createLanguageModel } from "../llm/config.ts";
import { readProjectEnvironment } from "../local-environment.ts";
import { dataDir, openProjectShop } from "../project-shop.ts";
import { createRetriever } from "./retrieve.ts";
import { openKnowledgeStore } from "./store.ts";
import type { KnowledgeArticle, RuleDocument, SearchContext } from "./store.ts";
import { openSqliteVecSearch } from "./sqlite-vec-search.ts";

const support = [
  ["После обновления страницы мои позиции пропадут?", "cart-management", "cart"],
  ["Надо убрать одну порцию из корзины. Где это делается?", "cart-management", "cart"],
  ["Почему кнопка оформления серая, когда я ничего не выбрал?", "empty-cart", "cart"],
  ["Можно ли оформить, если в корзине ничего нет?", "empty-cart", "cart"],
  ["У меня деньги с карты уйдут?", "demo-payment", "checkout"],
  ["Заказ оформил, почему корзина стала пустой?", "demo-payment", "checkout"],
  ["Где посмотреть состав и итоговую сумму моего оформленного заказа?", "order-history", "checkout"],
  ["Куда зайти чтобы посмотреть историю покупок?", "order-history", "checkout"],
  ["Что значит отметка «Принят» у нового заказа?", "order-accepted", "order-statuses"],
  ["Будет ли меняться статус нового демо-заказа сам?", "order-accepted", "order-statuses"],
  ["Через сколько привезут заказ, если курьер уже назначен?", "courier-assigned", "order-statuses"],
  ["Можно ли увидеть, где сейчас едет курьер?", "courier-assigned", "order-statuses"],
  ["Сколько стоит доставка и можно ли поменять адрес?", "delivery-limits", "demo-limits"],
  ["Как связаться с оператором или службой поддержки?", "support-limits", "demo-limits"],
  ["Есть ли у вас промокоды или скидки?", "promotions", "demo-limits"],
  ["На какую дату актуальна цена на витрине?", "catalog-prices", "demo-limits"],
  ["Можешь сам добавить блюдо мне в корзину и оформить заказ?", "consultant-access", "demo-limits"],
  ["Хватит ли состава в карточках, чтобы выбрать блюдо при аллергии?", "allergy-limits", "demo-limits"],
] as const;

const initialCatalog = [
  ["Сколько стоит пепперони?", "Пепперони"],
  ["У вас есть роллы с авокадо и красной рыбой?", "Филадельфия с авокадо"],
  ["Есть грибная пицца со сливочным соусом и курицей?", "Жульен"],
  ["Хочу попить что-нибудь из чёрной смородины.", "Морс из чёрной смородины"],
  ["В какой пицце ветчина и пармезан?", "Кальцоне"],
  ["Как называется набор, где есть Акито и Тайфун?", "Горячий сет"],
  ["Есть что-то сладкое с бананом и ананасом?", "Бананас с клубникой"],
  ["Какой состав у малинового чизкейка?", "Чизкейк малиновый"],
] as const;

const addedCatalog = [
  ["Сколько стоят креветки в темпуре?", "Креветки в темпуре"],
  ["Какой суп с вакаме, тофу и соусом кимчи?", "Кимчи суп"],
  ["Что за горячее блюдо с беконом, сливками и пшеничной лапшой?", "Паста карбонара"],
  ["Есть нигири с копчёным угрём?", "Нигири угорь"],
  ["Какой обед с куриным супом, рисом и овощным салатом?", "Обед №3"],
  ["Хочу шоколадный десерт с бананом в тесте.", "Бананас шоколад"],
  ["У вас есть куриные наггетсы с кетчупом?", "Наггетсы куриные"],
  ["Сколько стоит соус яки?", "Яки соус"],
] as const;

const catalog = [...initialCatalog, ...addedCatalog];
const mixed = "Сколько стоит паста карбонара и спишут ли деньги при оформлении демо-заказа?";
const noSource = ["Какой текущий статус заказа №57?", "Как оплатить парковку рядом с рестораном?"];

function rank(ids: string[], expected: string) {
  return ids.indexOf(expected) + 1;
}

function summary(ranks: number[], k: number) {
  return `${ranks.filter((value) => value > 0 && value <= k).length}/${ranks.length}`;
}

function median(values: number[]) {
  values.sort((left, right) => left - right);
  const middle = (values.length - 1) / 2;
  return (values[Math.floor(middle)] + values[Math.ceil(middle)]) / 2;
}

async function check() {
  const shop = openProjectShop();
  let native: ReturnType<typeof openSqliteVecSearch> | undefined;
  try {
    const store = openKnowledgeStore(shop.db);
    const counts = store.counts();
    const sources = JSON.parse(readFileSync(new URL("knowledge.seed.json", dataDir), "utf8")) as KnowledgeArticle[];
    const wholeArticles: RuleDocument[] = sources.map(({ id, title, sections }) => ({
      id, title, articleId: id, variant: "article",
      text: sections.map((section) => `${section.title}\n${section.text}`).join("\n\n"),
    }));
    assert.equal(counts.fragments, sources.flatMap(({ sections }) => sections).length, "Сначала выполните npm run knowledge:build.");
    assert.equal(counts.products, shop.menu().length * 4, "На каждое блюдо нужно четыре записи.");
    native = openSqliteVecSearch(shop.databasePath);
    console.log(`Векторный поиск SQLite: ${native.engine}.`);

    const embedder = await loadEmbedder();
    try {
      const articleVectors = await embedder.encode("passage", wholeArticles.map(({ title, text }) => `${title}\n${text}`));
      const fragments: number[] = [];
      const articles: number[] = [];
      const products: number[] = [];
      const sqlTimes: number[] = [];
      const examples = new Map<string, { fragments: SearchContext; articles: SearchContext }>();

      for (const question of [...support.map(([q]) => q), ...catalog.map(([q]) => q), ...noSource]) {
        const [vector] = await embedder.encode("query", [question]);
        const sqlStart = performance.now();
        const found = native.search(vector);
        sqlTimes.push(performance.now() - sqlStart);
        assert.equal(found.products.length, new Set(found.products.map(({ id }) => id)).size);
        const rules = wholeArticles.map((article, index) => ({ ...article, score: dot(vector, articleVectors[index]) }))
          .sort((left, right) => right.score - left.score || left.id.localeCompare(right.id)).slice(0, 3);
        examples.set(question, { fragments: found, articles: { rules, products: [] } });
      }

      for (const [question, fragment, article] of support) {
        const found = examples.get(question)!;
        const fragmentRank = rank(found.fragments.rules.map(({ id }) => id), fragment);
        const articleRank = rank(found.articles.rules.map(({ id }) => id), article);
        fragments.push(fragmentRank);
        articles.push(articleRank);
        console.log(`${question} [фрагмент ${fragmentRank || "—"}, статья ${articleRank || "—"}]`);
      }
      for (const [question, name] of catalog) {
        const found = examples.get(question)!.fragments.products;
        const productRank = rank(found.map((item) => item.name), name);
        products.push(productRank);
        console.log(`${question} [товар ${productRank || "—"}; первый: ${found[0].name} (${found[0].field})]`);
      }
      for (const question of noSource) {
        const found = examples.get(question)!.fragments;
        console.log(`Без ответа в источниках: ${question} [ближайшее правило: ${found.rules[0].title}]`);
      }

      console.log(`Поддержка, фрагменты: top-1 ${summary(fragments, 1)}, top-3 ${summary(fragments, 3)}.`);
      console.log(`Поддержка, статьи: top-1 ${summary(articles, 1)}, top-3 ${summary(articles, 3)}.`);
      console.log(`Сопоставимые 15 вопросов, фрагменты: top-1 ${summary(fragments.slice(0, 15), 1)}, top-3 ${summary(fragments.slice(0, 15), 3)}.`);
      console.log(`Меню: top-1 ${summary(products, 1)}, top-5 ${summary(products, 5)}.`);
      const firstMenu = products.slice(0, initialCatalog.length);
      const expandedMenu = products.slice(initialCatalog.length);
      console.log(`Первые позиции: top-1 ${summary(firstMenu, 1)}, top-5 ${summary(firstMenu, 5)}.`);
      console.log(`Добавленные позиции: top-1 ${summary(expandedMenu, 1)}, top-5 ${summary(expandedMenu, 5)}.`);
      console.log(`SQLite проверен на ${examples.size} вопросах. Медиана поиска без эмбеддинга вопроса: ${median(sqlTimes).toFixed(2)} мс.`);

      if (process.argv.includes("--llm")) {
        const model = createLanguageModel();
        for (const question of [support[4][0], support[10][0], catalog[0][0], catalog[7][0], noSource[0]]) {
          const found = examples.get(question)!;
          const variants: [string, SearchContext][] = support.some(([q]) => q === question)
            ? [["фрагменты", { ...found.fragments, products: [] }], ["статьи", { ...found.articles, products: [] }]]
            : [["RAG", found.fragments]];
          const messages = [{ role: "user" as const, content: question }];
          console.log(`\n${question}`);
          for (const [mode, context] of [["без базы", undefined] as const, ...variants]) {
            const result = await model.generate(experimentalMessages(messages, context));
            console.log(`${mode}: ${result.text.trim()}`);
          }
        }

        const retriever = createRetriever(store, shop.databasePath, readProjectEnvironment());
        try {
          const categories = shop.menuCategories();
          const descriptions = JSON.parse(readFileSync(new URL("catalog-overview.json", dataDir), "utf8")) as Record<string, string>;
          const context = { retriever, categories, overview: catalogOverview(shop.menu(), categories, descriptions) };
          for (const question of [addedCatalog[0][0], addedCatalog[2][0], mixed, "Где посмотреть всё меню?", "Какие блюда можно заказать?"]) {
            const { reply, trace } = await consult(model, [{ role: "user", content: question }], context);
            assert.ok(reply, "Модель не вернула пригодных блоков ответа.");
            const preview = reply.blocks.map((block) => {
              switch (block.type) {
                case "text": return block.text;
                case "categories": return block.categories.join(", ");
                case "products": return block.products.map(({ name, priceKopecks }) => `[Карточка] ${name} — ${priceKopecks / 100} ₽`).join("\n");
              }
            });
            const tools = trace.tools.map(({ name, args }) => `${name} ${JSON.stringify(args)}`).join("; ");
            console.log(`\n${question}\nЧат (${trace.modelCalls} вызовов LLM; ${tools}):\n${preview.join("\n")}`);
          }
        } finally {
          await retriever.close();
        }
      }
    } finally {
      await embedder.dispose();
    }
  } finally {
    try {
      native?.close();
    } finally {
      shop.close();
    }
  }
}

try {
  await check();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Не удалось выполнить проверку базы знаний.");
  process.exitCode = 1;
}
