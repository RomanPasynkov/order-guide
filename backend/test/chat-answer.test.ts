import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type { ChatMessage, Product } from "../src/contracts.ts";
import { detectContains, loadGlossary } from "../src/knowledge/ingredients.ts";
import type { ProductFacts } from "../src/knowledge/ingredients.ts";
import { productFacts } from "../src/knowledge/menu-facts.ts";
import type { Retriever } from "../src/knowledge/retrieve.ts";
import type { FactProduct, RankedProduct } from "../src/knowledge/store.ts";
import { chatReply, resolveChatAnswer } from "../src/llm/chat-answer.ts";
import { ChatCompletionsClient } from "../src/llm/chat-completions.ts";
import type { Completion, LanguageModel, ModelMessage, ToolChoice, ToolDefinition } from "../src/llm/chat-completions.ts";
import { registerChatRoute } from "../src/llm/chat-route.ts";
import { consult } from "../src/llm/consultant.ts";
import type { ConsultantContext } from "../src/llm/consultant.ts";
import { dataDir } from "../src/project-shop.ts";

const glossary = loadGlossary(dataDir);

function dish(id: string, name: string, category: string, rubles: number, description: string): RankedProduct {
  const facts: ProductFacts = { details: description, contains: detectContains(`${name}, ${description}`, glossary.groups), complete: !!description, sources: [] };
  return { id, name, category, description, priceKopecks: rubles * 100, imageUrl: null, facts, field: "full", score: 0.9 };
}

const carbonara = dish("carbonara", "Паста карбонара", "Горячие блюда", 460, "Пшеничная лапша, бекон, сливки, лук, чеснок, сыр моцарелла");
const schnitzel = dish("schnitzel", "Шницель", "Горячие блюда", 510, "Куриное филе в панировке, соус терияки, рис, майонез");
const nuggets = dish("nuggets", "Наггетсы куриные", "Горячие блюда", 430, "Наггетсы куриные, соус кетчуп");
const teriyaki = dish("teriyaki", "Курица в соусе терияки", "Горячие блюда", 499, "Рис, бедро куриное, соус терияки, лук, кунжут");
const pizza = dish("pizza", "Пицца Куриная", "Пицца", 780, "Тесто, соус томатный, сыр моцарелла, филе куриное");
const sauce = dish("sauce", "Соевый соус", "Добавки и соусы", 55, "");
const ranked = [pizza, carbonara, schnitzel, teriyaki, nuggets, sauce].map((product, index) => ({ ...product, score: 0.9 - index / 100 }));
const categories = ["Пицца", "Горячие блюда", "Добавки и соусы"];

test("one answer shows one text and the first three distinct known cards in order", () => {
  const selection = resolveChatAnswer(JSON.stringify({
    text: "  Вот горячее.  ",
    productIds: ["schnitzel", "orange-juice", "schnitzel", "carbonara", "nuggets", "teriyaki", "pizza"],
    priceKopecks: 1,
  }), ranked);
  assert.ok(selection);
  const answer = chatReply(selection.text, selection.products);
  assert.deepEqual(answer.blocks.map((block) => block.type === "products" ? block.products.map(({ id }) => id) : block), [
    { type: "text", text: "Вот горячее." },
    ["schnitzel", "carbonara", "nuggets"],
  ]);
  const card = answer?.blocks[1].type === "products" ? answer.blocks[1].products[0] : undefined;
  assert.deepEqual(card, { id: "schnitzel", name: "Шницель", category: "Горячие блюда", description: schnitzel.description, priceKopecks: 51_000, imageUrl: null });
  assert.equal(resolveChatAnswer("Апельсиновый сок — 150 ₽.", [carbonara]), undefined);
  assert.equal(resolveChatAnswer('{"productIds":["unknown"]}', [carbonara]), undefined);
  assert.deepEqual(resolveChatAnswer('```json\n{"text":"Смотрите раздел «Меню».","productIds":[]}\n```', []), {
    text: "Смотрите раздел «Меню».", products: [],
  });
});

test("glossary groups describe known and possible ingredients", () => {
  const groups = (product: FactProduct) => product.facts.contains.map(({ group, likely }) => `${likely ? "~" : ""}${group}`);
  assert.deepEqual(groups(carbonara), ["Свинина", "Мясо", "Молочные продукты", "Глютен"]);
  assert.ok(groups(schnitzel).includes("~Яйца"));
  assert.ok(groups(teriyaki).includes("Кунжут"));
});

test("set facts combine roll compositions and stay incomplete when a roll is unknown", () => {
  const menu: Product[] = [
    { id: "set", name: "Горячий сет", category: "Наборы", description: "Акито, Цунами (16 шт)", priceKopecks: 1, imageUrl: null },
    { id: "mix", name: "Микс", category: "Наборы", description: "Филадельфия, секретный ролл", priceKopecks: 1, imageUrl: null },
    { id: "phila", name: "Филадельфия", category: "Роллы", description: "Рис, нори, сыр сливочный, лосось", priceKopecks: 1, imageUrl: null },
    { id: "soup", name: "Мисо суп", category: "Супы и салаты", description: "", priceKopecks: 1, imageUrl: null },
    { id: "drink", name: "Морс", category: "Напитки", description: "500 мл", priceKopecks: 1, imageUrl: null },
  ];
  const facts = productFacts(menu, {
    rolls: { tsunami: { name: "Цунами", composition: "Рис, нори, томаго, кунжут белый", url: "https://example.test/tsunami" } },
    products: {
      set: { parts: ["roll:tsunami", "product:phila"] },
      mix: { parts: ["product:phila", "unknown:Секретный ролл"] },
      soup: { composition: "Мисо бульон, тофу", url: "https://example.test/soup" },
    },
  }, glossary.groups);
  assert.equal(facts.get("set")?.details, "Цунами: Рис, нори, томаго, кунжут белый; Филадельфия: Рис, нори, сыр сливочный, лосось");
  assert.equal(facts.get("set")?.complete, true);
  assert.ok(facts.get("set")?.contains.some(({ group }) => group === "Кунжут"));
  assert.deepEqual(facts.get("set")?.sources, ["https://example.test/tsunami"]);
  assert.equal(facts.get("mix")?.complete, false);
  assert.equal(facts.get("soup")?.details, "Мисо бульон, тофу");
  assert.equal(facts.get("drink")?.complete, false);
  assert.equal(facts.get("drink")?.details, "");
});

interface Call {
  messages: readonly ModelMessage[];
  tools: readonly ToolDefinition[];
  toolChoice: ToolChoice;
}

function scriptedModel(
  steps: ((call: Call) => Completion)[],
  generate: LanguageModel["generate"] = async () => ({ text: "Вот подборка." }),
) {
  const calls: Call[] = [];
  const model: LanguageModel = {
    generate,
    async complete(messages, { tools, toolChoice }) {
      const call = { messages: structuredClone(messages), tools, toolChoice };
      calls.push(call);
      const step = steps[Math.min(calls.length, steps.length) - 1];
      return step(call);
    },
  };
  return { model, calls };
}

function toolCall(name: string, args: object, id = `${name}-${Math.random()}`): Completion {
  return { content: "", toolCalls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] };
}

function fakeRetriever(): Retriever & { queries: string[] } {
  const queries: string[] = [];
  return {
    queries,
    async menu(query) {
      queries.push(query);
      return ranked.slice(0, 5);
    },
    listMenu(_filters, limit) {
      return { items: ranked.slice(0, limit), totalMatches: ranked.length };
    },
    async rules(query) {
      queries.push(query);
      return [{ id: "demo-payment", articleId: "checkout", variant: "fragment", title: "Демо-оплата", text: "Деньги не списываются.", score: 0.9 }];
    },
    async ingredients() {
      return [];
    },
    products: (ids) => ids.flatMap((id) => ranked.find((product) => product.id === id) ?? []),
  };
}

function context(retriever = fakeRetriever()): ConsultantContext {
  return { retriever, categories, overview: "- Горячие блюда (4 поз., 430–510 ₽): шницель, наггетсы" };
}

const user = (content: string): ChatMessage[] => [{ role: "user", content }];

test("an order keeps part filters and finds a cheaper alternative to fit the total", async () => {
  const soup = dish("salmon-soup", "Сливочный суп", "Супы и салаты", 480, "Лосось, сливки");
  const miso = dish("miso", "Мисо суп", "Супы и салаты", 280, "Тофу, вакаме");
  const soda = dish("cola", "Кола", "Напитки", 140, "500 мл");
  const retriever = fakeRetriever();
  retriever.menu = async (query, filters) => {
    assert.equal(query, "суп");
    assert.deepEqual(filters?.categories, ["Супы и салаты"]);
    return filters.sortByPrice ? [miso, soup] : [soup];
  };
  retriever.listMenu = (filters) => {
    if (filters.categories?.[0] === "Напитки") return { items: [soda], totalMatches: 1 };
    assert.equal(filters.maxPriceKopecks, 50_000);
    assert.deepEqual(filters.includeGroups, ["Курица"]);
    return { items: [teriyaki, nuggets], totalMatches: 2 };
  };
  const parts = [
    { section: "Суп", categories: ["Супы и салаты"], query: "суп" },
    { section: "Горячее", categories: ["Горячие блюда"], includeGroups: ["Курица"], priceLimit: { rubles: 500, comparison: "at_most" } },
    { section: "Напитки", categories: ["Напитки"], quantity: 2 },
  ];
  const { model } = scriptedModel([() => toolCall("assemble_order", { totalBudget: { rubles: 1060 }, parts })],
    async () => assert.fail("The backend must calculate and format total prices"));
  const emitted: string[][] = [];
  const { reply } = await consult(model, user("Собери заказ до 1060 ₽."), {
    ...context(retriever), categories: [...categories, "Супы и салаты", "Напитки"],
  }, undefined, (products) => emitted.push(products.map(({ id }) => id)));
  assert.deepEqual(emitted, [["miso", "teriyaki", "cola"]]);
  const text = reply?.blocks.find(({ type }) => type === "text")?.text;
  assert.match(text ?? "", /Кола × 2 — 280 ₽/u);
  assert.match(text ?? "", /Итого 1[\s\u00a0]059 ₽/u);
});

test("a strict total rejects a bundle at the limit without publishing over-budget cards", async () => {
  const retriever = fakeRetriever();
  retriever.listMenu = () => ({ items: [nuggets], totalMatches: 1 });
  const parts = [{ section: "Горячее", categories: ["Горячие блюда"], quantity: 2 }];
  for (const strict of [true, undefined]) {
    const { model } = scriptedModel([() => toolCall("assemble_order", { totalBudget: { rubles: 860, strict }, parts })]);
    const { reply } = await consult(model, user(`Собери заказ на двоих ${strict ? "строго дешевле" : "не дороже"} 860 ₽.`), context(retriever));
    const products = reply?.blocks.find(({ type }) => type === "products")?.products;
    const text = reply?.blocks.find(({ type }) => type === "text")?.text ?? "";
    if (strict) {
      assert.equal(products, undefined);
      assert.match(text, /строго дешевле 860 ₽.*стоит 860 ₽/u);
    } else {
      assert.deepEqual(products?.map(({ id }) => id), ["nuggets"]);
      assert.match(text, /Итого 860 ₽/u);
    }
  }
});

test("an invented total budget does not prevent the parts of an order from being searched", async () => {
  const retriever = fakeRetriever();
  retriever.listMenu = () => assert.fail("An unrequested total must not select the budgeted-order path");
  const { model } = scriptedModel([() => toolCall("assemble_order", {
    totalBudget: { rubles: 1200 },
    parts: [{ section: "Пицца", query: "пицца" }, { section: "Горячее", query: "горячее" }],
  })]);
  const { reply, trace } = await consult(model, user("Собери комплект из пиццы и горячего."), context(retriever));
  assert.deepEqual(retriever.queries, ["пицца", "горячее"]);
  assert.equal(trace.tools.length, 2);
  const products = reply?.blocks.find(({ type }) => type === "products");
  assert.equal(products?.products.length, 2);
});

test("a follow-up picks one card per category only from the latest selection", async () => {
  const miso = dish("miso", "Мисо суп", "Супы и салаты", 280, "Тофу, вакаме");
  const kimchi = dish("kimchi", "Кимчи суп", "Супы и салаты", 299, "Тофу, соус кимчи");
  const juice = dish("juice", "Сок", "Напитки", 240, "Яблоко");
  const retriever = fakeRetriever();
  retriever.products = (ids) => ids.flatMap((id) => [pizza, miso, kimchi, juice].find((product) => product.id === id) ?? []);
  retriever.menu = async () => assert.fail("The follow-up must not search the catalog");
  retriever.listMenu = () => assert.fail("The follow-up must not list the catalog");
  const { model } = scriptedModel([({ tools }) => {
    const pick = tools.find(({ function: { name } }) => name === "pick_from_selection");
    assert.deepEqual(pick?.function.parameters.properties, {
      productIds: { type: "array", items: { type: "string", enum: ["miso", "kimchi", "juice"] }, description: "По одному ID из каждой представленной категории." },
    });
    return toolCall("pick_from_selection", { productIds: ["pizza", "kimchi", "miso"] });
  }], async () => assert.fail("The reply uses the selected cards directly"));
  const { reply, trace } = await consult(model, [
    { role: "user", content: "Покажи пиццу." },
    { role: "assistant", content: "Пицца Куриная.", productIds: ["pizza"] },
    { role: "user", content: "Посоветуй суп и напиток." },
    { role: "assistant", content: "Вот супы и напитки.", productIds: ["miso", "kimchi", "juice"] },
    { role: "user", content: "из всего посоветуй что-то одно от каждой категории" },
  ], context(retriever));
  const products = reply?.blocks.find(({ type }) => type === "products")?.products;
  assert.deepEqual(products?.map(({ id }) => id), ["kimchi", "juice"]);
  assert.equal(trace.modelCalls, 1);
});

test("ingredient exclusions filter the search and the model writes the recommendation", async () => {
  const retriever = fakeRetriever();
  retriever.menu = async (query, filters) => {
    assert.equal(query, "горячее с рисом");
    assert.deepEqual(filters?.excludeIngredients, ["лук"]);
    return [nuggets];
  };
  retriever.listMenu = (filters) => {
    assert.deepEqual(filters.excludeIngredients, ["лук"]);
    return { items: [nuggets], totalMatches: 1 };
  };
  for (const tool of ["search_menu", "list_menu"]) {
    const recommendation = "Я бы предложил куриные наггетсы с кетчупом. В описании состава лук не указан.";
    const { model } = scriptedModel([() => toolCall(tool, { query: "горячее без лука с рисом", categories: ["Горячие блюда"], excludeIngredients: ["лук"], showCards: true })],
      async (messages) => {
        assert.deepEqual(JSON.parse(messages[1].content).exclusions, ["лук"]);
        return { text: recommendation };
      });
    const { reply } = await consult(model, user("Посоветуйте горячее без лука."), context(retriever));
    assert.deepEqual(reply?.blocks[0], { type: "text", text: recommendation });
    const productBlock = reply?.blocks.find(({ type }) => type === "products");
    assert.deepEqual(productBlock?.products.map(({ id }) => id), ["nuggets"]);
  }
});

test("a model claim of complete ingredient absence is revised before displaying the text", async () => {
  const retriever = fakeRetriever();
  retriever.menu = async () => [nuggets];
  const safe = "Попробуйте наггетсы с кетчупом. В описании блюда лук не указан.";
  const { model } = scriptedModel([() => toolCall("search_menu", { categories: ["Горячие блюда"], excludeIngredients: ["лук"], showCards: true })],
    async (messages, _signal, options) => {
      assert.equal(options?.onTextDelta, undefined);
      return { text: Object.hasOwn(JSON.parse(messages[1].content), "question") ? "Эти наггетсы не содержат лука." : safe };
    });
  const { reply, trace } = await consult(model, user("Посоветуйте горячее без лука."), context(retriever), undefined, undefined,
    () => assert.fail("Unchecked text must not appear in the chat"));
  assert.equal(trace.modelCalls, 3);
  assert.deepEqual(reply?.blocks[0], { type: "text", text: safe });
});

test("a new dish keeps an explicit dietary restriction but drops a filter from a separate prior dish", async () => {
  for (const [previous, exclusions] of [
    ["Подберите пиццу без курицы.", []],
    ["Я не ем курицу. Посоветуйте пиццу.", ["Курица"]],
  ] as const) {
    const retriever = fakeRetriever();
    retriever.menu = async (query, filters) => {
      assert.equal(query, "горячее");
      assert.deepEqual(filters?.excludeGroups, [...exclusions]);
      return exclusions.length ? [carbonara] : [nuggets];
    };
    const { model } = scriptedModel([() => toolCall("search_menu", {
      query: "горячее без курицы", categories: ["Горячие блюда"], excludeGroups: ["Курица"], showCards: true,
    })], async () => ({ text: "Вот что можно предложить на второе." }));
    const { reply } = await consult(model, [
      { role: "user", content: previous },
      { role: "assistant", content: "Подойдёт Кальцоне." },
      { role: "user", content: "А на второе посоветуйте отдельное горячее блюдо." },
    ], context(retriever));
    const cards = reply?.blocks.find(({ type }) => type === "products");
    assert.deepEqual(cards?.products.map(({ id }) => id), exclusions.length ? ["carbonara"] : ["nuggets"]);
  }
});

test("one selected search publishes ranked cards before the text call", async () => {
  const menu = toolCall("search_menu", { query: "куриное горячее", categories: ["Горячие блюда"], priceLimit: { rubles: 550, comparison: "at_most" }, includeGroups: ["Курица"], showCards: true });
  const retriever = fakeRetriever();
  const searches: { query: string; filters: Parameters<Retriever["menu"]>[1] }[] = [];
  retriever.menu = async (query, filters) => {
    searches.push({ query, filters });
    return [schnitzel, teriyaki, nuggets];
  };
  const emitted: string[][] = [];
  const { model, calls } = scriptedModel([() => menu],
    async (messages, _signal, options) => {
      assert.deepEqual(emitted, [["schnitzel", "teriyaki", "nuggets"]]);
      const input = JSON.parse(messages[1].content);
      assert.deepEqual(input.products.map(({ name }: { name: string }) => name), ["Шницель", "Курица в соусе терияки", "Наггетсы куриные"]);
      assert.equal(input.products[0].id, undefined);
      assert.equal(input.products[0].price_rubles, 510);
      assert.deepEqual(options, { temperature: 0.2, maxTokens: 320, enableThinking: false });
      return { text: "Предложу шницель с куриным филе за 510 ₽." };
    });
  const { reply, trace } = await consult(model, user("Горячее с курицей до 550 ₽"), context(retriever), undefined,
    (products) => emitted.push(products.map(({ id }) => id)));
  assert.deepEqual(searches, [{ query: "куриное горячее", filters: {
    categories: ["Горячие блюда"], maxPriceKopecks: 55_000, includeGroups: ["Курица"],
    excludeGroups: [], includeIngredients: [], excludeIngredients: [],
  } }]);
  assert.deepEqual(retriever.queries, []);
  assert.equal(trace.tools.length, 1);
  assert.equal(trace.modelCalls, 2);
  assert.equal(trace.recommendation, "generated");
  assert.ok(trace.cardsAfterMs !== undefined);
  assert.deepEqual(reply?.blocks[0], { type: "text", text: "Предложу шницель с куриным филе за 510 ₽." });
  assert.deepEqual(reply?.blocks[1].type === "products" && reply.blocks[1].products.map(({ id }) => id), emitted[0]);
  assert.equal(calls[0].toolChoice, "required");
});

test("a compound request keeps each lookup and forwards menu cards and rules together", async () => {
  const retriever = fakeRetriever();
  retriever.menu = async () => [schnitzel, teriyaki, nuggets];
  retriever.listMenu = (filters) => {
    assert.deepEqual(filters.excludeProductIds, ["carbonara"]);
    return { items: [schnitzel, sauce], totalMatches: 2 };
  };
  const calls = [
    ...toolCall("search_menu", { query: "горячее", showCards: true, limit: 1, priceLimit: { rubles: 550, comparison: "at_most" } }).toolCalls,
    ...toolCall("list_menu", { categories: ["Добавки и соусы"], limit: 1, excludeShown: true }).toolCalls,
    ...toolCall("search_rules", { query: "оплата" }).toolCalls,
  ];
  const streamed: string[][] = [];
  const { model } = scriptedModel([() => ({ content: "", toolCalls: calls })], async (messages) => {
    assert.deepEqual(streamed, [["schnitzel", "sauce"]]);
    const { sections } = JSON.parse(messages[1].content);
    assert.deepEqual(sections.map(({ products }: { products: { name: string }[] }) => products.map(({ name }) => name)),
      [["Шницель"], ["Соевый соус"], []]);
    assert.deepEqual(sections.map(({ price_limit }: { price_limit?: object }) => price_limit), [{ up_to_rubles: 550 }, undefined, undefined]);
    assert.deepEqual(sections[2].references, [{ title: "Демо-оплата", text: "Деньги не списываются." }]);
    return { text: "Шницель и соевый соус. Деньги не списываются." };
  });
  const { trace } = await consult(model, [
    { role: "user", content: "Покажи пасту." },
    { role: "assistant", content: "Паста карбонара.", productIds: ["carbonara"] },
    { role: "user", content: "Хочу горячее, соус и подробнее про оплату." },
  ], context(retriever), undefined, (products) => streamed.push(products.map(({ id }) => id)));
  assert.deepEqual(trace.tools.map(({ name }) => name), ["search_menu", "list_menu", "search_rules"]);
  assert.equal(trace.modelCalls, 2);
});

test("compound plans deduplicate lookups and cap the result at five times three cards", async () => {
  const retriever = fakeRetriever();
  retriever.menu = async (query) => {
    retriever.queries.push(query);
    return Array.from({ length: 4 }, (_, index) => ({ ...schnitzel, id: `${query}-${index}` }));
  };
  const calls = Array.from({ length: 6 }, (_, index) => toolCall("search_menu", {
    query: `часть ${index}`, showCards: true, limit: 10,
  }).toolCalls[0]);
  calls.splice(1, 0, toolCall("search_menu", { limit: 1, showCards: true, query: "часть 0" }).toolCalls[0]);
  const { model } = scriptedModel([() => ({ content: "", toolCalls: calls })]);
  const { reply } = await consult(model, user("Покажи разные варианты."), context(retriever));
  assert.deepEqual(retriever.queries, ["часть 0", "часть 1", "часть 2", "часть 3", "часть 4"]);
  const cards = reply?.blocks.find((block) => block.type === "products")?.products;
  assert.equal(cards?.length, 15);
  assert.ok(cards?.every(({ id }) => !id.endsWith("-3")));
});

test("the displayed count defaults to three and increases only on an explicit request", async () => {
  const scenarios = [
    ["Посоветуй пиццу", 3],
    ["Предложи до 550 рублей что-нибудь горячее", 3],
    ["Покажи не больше двух вариантов", 2],
    ["Подбери 4 разных блюда", 4],
    ["Подскажи два напитка до 200 рублей каждый", 2, 3],
    ["Покажи пять разных пицц", 5],
    ["Дай десять вариантов горячего", 10],
    ["Покажи 15 вариантов", 10],
    ["Семь вариантов, пожалуйста", 7, 7],
  ] as const;
  const candidates = Array.from({ length: 12 }, (_, index) => ({ ...schnitzel, id: `item-${index}` }));
  const retriever = fakeRetriever();
  retriever.menu = async () => candidates;
  for (const [question, limit, plannedLimit] of scenarios) {
    const { model } = scriptedModel([() => toolCall("search_menu", { query: "горячее", showCards: true, limit: plannedLimit })]);
    const { reply } = await consult(model, user(question), context(retriever));
    const cards = reply?.blocks.find((block) => block.type === "products");
    assert.deepEqual(cards?.products.map(({ id }) => id), candidates.slice(0, limit).map(({ id }) => id), question);
  }
});

test("an availability question lists matching names and reports missing alternatives", async () => {
  const drink = dish("mors", "Клюквенный морс", "Напитки", 110, "500 мл");
  const retriever = fakeRetriever();
  retriever.menu = async () => assert.fail("Named availability is a catalog filter");
  retriever.listMenu = (filters, limit) => {
    assert.deepEqual(filters.categories, ["Напитки"]);
    const items = filters.nameTerms?.includes("морс") ? [drink] : [];
    return { items: items.slice(0, limit), totalMatches: items.length };
  };
  const plans = [
    toolCall("list_menu", { categories: ["Напитки"], nameTerms: ["Компот", "Морс"] }),
    toolCall("list_menu", { categories: ["Напитки"] }),
    toolCall("search_menu", { categories: ["Напитки"], query: "компот или морс", showCards: true }),
    toolCall("search_menu", { categories: ["Напитки"], query: "компот морс", showCards: false }),
  ];
  for (const plan of plans) {
    const { model } = scriptedModel([() => plan]);
    const { reply } = await consult(model, user("Есть компот или морс?"), { ...context(retriever), categories: ["Напитки"] });
    assert.deepEqual(reply?.blocks[0], { type: "text", text: "Есть «Клюквенный морс» за 110 ₽. По заданным условиям совпадений для «компот» нет." });
    const products = reply?.blocks.find(({ type }) => type === "products");
    assert.deepEqual(products?.products.map(({ id }) => id), ["mors"]);
  }
});

test("independent lists keep different card counts and limit the budget to its own section", async () => {
  const cake = dish("cake", "Чизкейк", "Десерты", 290, "");
  const cola = dish("cola", "Кола", "Напитки", 140, "");
  const mors = dish("mors", "Морс", "Напитки", 110, "");
  const retriever = fakeRetriever();
  retriever.listMenu = (filters) => {
    if (filters.categories?.[0] === "Десерты") {
      assert.equal(filters.maxPriceKopecks, undefined);
      return { items: [cake], totalMatches: 1 };
    }
    assert.equal(filters.maxPriceKopecks, 20_000);
    return { items: [cola, mors], totalMatches: 2 };
  };
  const calls = [
    ...toolCall("list_menu", { categories: ["Десерты"], limit: 1 }).toolCalls,
    ...toolCall("list_menu", { categories: ["Напитки"], limit: 2, priceLimit: { rubles: 200, comparison: "at_most" } }).toolCalls,
  ];
  const { model } = scriptedModel([() => ({ content: "", toolCalls: calls })],
    async () => assert.fail("Independent exact lists are already grounded"));
  const { reply } = await consult(model, user("Покажи один десерт и два напитка до 200 ₽."), {
    ...context(retriever), categories: ["Десерты", "Напитки"],
  });
  assert.deepEqual(reply?.blocks[0], { type: "text", text: "Десерты — Показываю все подходящие позиции (1).\nНапитки — Показываю все подходящие позиции (2)." });
  const cards = reply?.blocks.find(({ type }) => type === "products");
  assert.deepEqual(cards?.products.map(({ id }) => id), ["cake", "cola", "mors"]);
});

test("filtered lists publish their cards and report the exact count without semantic search", async () => {
  const candidates = Array.from({ length: 12 }, (_, index) => ({ ...schnitzel, id: `item-${index}` }));
  const retriever = fakeRetriever();
  retriever.menu = async () => assert.fail("Exact listings must bypass semantic search");
  retriever.products = (ids) => candidates.filter(({ id }) => ids.includes(id));
  retriever.listMenu = (filters, limit) => {
    assert.deepEqual(filters.categories, ["Горячие блюда"]);
    assert.equal(filters.maxPriceKopecks, 55_000);
    const remaining = candidates.filter(({ id }) => !filters.excludeProductIds?.includes(id));
    return { items: remaining.slice(0, limit), totalMatches: remaining.length };
  };
  const question = "Какие горячие блюда есть до 550 рублей?";
  const filters = { categories: ["Горячие блюда"], priceLimit: { rubles: 550, comparison: "at_most" } };
  const { model } = scriptedModel([
    ({ tools }) => {
      const parameters = tools.find(({ function: { name } }) => name === "list_menu")?.function.parameters;
      assert.ok(parameters && !JSON.stringify(parameters).includes('"query":'));
      return toolCall("list_menu", { ...filters, query: "горячее" });
    },
    () => toolCall("list_menu", { ...filters, excludeShown: true }),
  ], async () => assert.fail("The list summary must use the database count"));
  const emitted: string[][] = [];
  const publish = (products: Product[]) => emitted.push(products.map(({ id }) => id));
  const first = await consult(model, user(question), context(retriever), undefined, publish);
  assert.equal(first.trace.tools[0].totalMatches, 12);
  assert.match(first.reply?.blocks[0].type === "text" ? first.reply.blocks[0].text : "", /10 из 12/);
  const followUp = await consult(model, [
    ...user(question), { role: "assistant", content: "Показываю 10 из 12 позиций.", productIds: emitted[0] },
    ...user("Покажи ещё."),
  ], context(retriever), undefined, publish);
  assert.equal(followUp.trace.tools[0].totalMatches, 2);
  assert.deepEqual(followUp.reply?.blocks[0], { type: "text", text: "Вот ещё несколько вариантов." });
  assert.deepEqual(emitted, [candidates.slice(0, 10), candidates.slice(10)].map((page) => page.map(({ id }) => id)));
});

test("asking what else is on the menu opens a fresh search across categories", async () => {
  const retriever = fakeRetriever();
  retriever.listMenu = () => assert.fail("The guest requested suggestions across the menu");
  retriever.menu = async (query, filters) => {
    assert.equal(query, "");
    assert.deepEqual(filters?.categories, categories);
    assert.deepEqual(filters?.excludeProductIds, ["pizza"]);
    assert.equal(filters?.maxPriceKopecks, undefined);
    return [schnitzel, sauce];
  };
  const { model } = scriptedModel([() => toolCall("list_menu", {
    categories: ["Пицца"], wholeMenu: true, priceLimit: { rubles: 800, comparison: "at_most" }, limit: 10,
  })], async (messages) => {
    assert.deepEqual(JSON.parse(messages[1].content).previousQuestions, []);
    return { text: "Можно попробовать шницель или соевый соус." };
  });
  const { reply, trace } = await consult(model, [
    { role: "user", content: "Посоветуй пиццу до 800 ₽." },
    { role: "assistant", content: "Пицца Куриная за 780 ₽.", productIds: ["pizza"] },
    { role: "user", content: "а что еще есть в вашем меню" },
  ], context(retriever));
  assert.equal(trace.tools[0].name, "search_menu");
  const products = reply?.blocks.find(({ type }) => type === "products");
  assert.deepEqual(products?.products.map(({ id }) => id), ["schnitzel", "sauce"]);
});

test("more options in a named section still search when the planner returns an unusable answer", async () => {
  const retriever = fakeRetriever();
  retriever.menu = async (query, filters) => {
    assert.equal(query, "Горячие блюда");
    assert.deepEqual(filters?.categories, ["Горячие блюда"]);
    assert.deepEqual(filters?.excludeProductIds, ["schnitzel"]);
    return [teriyaki];
  };
  const { model } = scriptedModel([() => toolCall("answer", {})]);
  const { reply } = await consult(model, [
    { role: "user", content: "Посоветуйте что-нибудь горячее." },
    { role: "assistant", content: "Советую шницель.", productIds: ["schnitzel"] },
    { role: "user", content: "А какие ещё горячие блюда можете предложить?" },
  ], context(retriever));
  const products = reply?.blocks.find(({ type }) => type === "products");
  assert.deepEqual(products?.products.map(({ id }) => id), ["teriyaki"]);
});

test("one rule goes to the text model without a product event or a menu search", async () => {
  const retriever = fakeRetriever();
  const rules = retriever.rules;
  retriever.rules = async (query, limit) => {
    assert.equal(limit, 1);
    return rules(query, limit);
  };
  const { model } = scriptedModel([
    () => toolCall("search_rules", { query: "списание денег" }),
  ], async (messages) => {
    const input = JSON.parse(messages[1].content);
    assert.deepEqual(input.references, [{ title: "Демо-оплата", text: "Деньги не списываются." }]);
    assert.deepEqual(input.products, []);
    return { text: "Деньги не списываются." };
  });
  const { reply, trace } = await consult(model, user("Деньги спишутся?"), context(retriever), undefined,
    () => assert.fail("A rule should not publish products"));
  assert.deepEqual(reply?.blocks, [{ type: "text", text: "Деньги не списываются." }]);
  assert.deepEqual(retriever.queries, ["списание денег"]);
  assert.equal(trace.tools.length, 1);
  assert.equal(trace.modelCalls, 2);
});

test("an explicit allergy question can never publish cards before the rule reply", async () => {
  const retriever = fakeRetriever();
  const { model, calls } = scriptedModel([() => assert.fail("The allergy route must not let the planner choose the menu")],
    async () => ({ text: "По данным меню подтвердить пригодность блюда при аллергии нельзя." }));
  const { reply, trace } = await consult(model, user("У меня аллергия на кунжут. Покажи сет."), context(retriever), undefined,
    () => assert.fail("An allergy question should not publish products"));
  assert.equal(calls.length, 0);
  assert.deepEqual(trace.tools.map(({ name }) => name), ["search_rules"]);
  assert.equal(retriever.queries.length, 1);
  assert.equal(trace.modelCalls, 1);
  assert.deepEqual(reply?.blocks.map(({ type }) => type), ["text"]);
});

test("an empty result gives a reply without asking the model to invent matches", async () => {
  const retriever = fakeRetriever();
  retriever.menu = async () => [];
  const { model } = scriptedModel([() => toolCall("search_menu", { query: "неизвестное блюдо", showCards: true })],
    async () => assert.fail("Empty results should not be sent for generation"));
  const { reply, trace } = await consult(model, user("Что можно заказать?"), context(retriever));
  assert.equal(trace.modelCalls, 1);
  assert.deepEqual(reply?.blocks, [{ type: "text", text: "По этому запросу подходящих позиций не нашлось." }]);
});

test("a cheaper selection sends a strict catalog price and gives the writer both price contexts", async () => {
  const retriever = fakeRetriever();
  const searches: unknown[] = [];
  retriever.menu = async (query, filters) => {
    searches.push({ query, filters });
    return filters?.belowPriceKopecks === 51_000 ? [nuggets, teriyaki] : [];
  };
  const { model } = scriptedModel([
    () => toolCall("search_menu", { cheaperThanSelection: true, sortByPrice: true, showCards: true }),
    () => toolCall("search_menu", { cheaperThanProductId: "nuggets", sortByPrice: true, excludeShown: true, showCards: true }),
  ], async (messages) => {
    const input = JSON.parse(messages[1].content);
    assert.deepEqual(input.price_comparison, {
      reference: { name: "Шницель", price_rubles: 510 },
      previously_shown: [{ name: "Шницель", price_rubles: 510 }, { name: "Курица в соусе терияки", price_rubles: 499 }],
    });
    assert.deepEqual(input.products.map(({ price_rubles }: { price_rubles: number }) => price_rubles), [430, 499]);
    return { text: "Наггетсы за 430 ₽ дешевле шницеля." };
  });
  const history: ChatMessage[] = [
    { role: "user", content: "Подбери два горячих блюда." },
    { role: "assistant", content: "Два горячих блюда.", productIds: ["schnitzel", "teriyaki"] },
    { role: "user", content: "А подешевле что есть?" },
  ];
  const first = await consult(model, history, context(retriever));
  const second = await consult(model, [...history, {
    role: "assistant", content: "Наггетсы за 430 ₽ дешевле шницеля.", productIds: ["nuggets", "teriyaki"],
  }, { role: "user", content: "Поищи дешевле самого дешёвого из этих." }], context(retriever));
  assert.equal(first.trace.modelCalls, 2);
  assert.equal(second.trace.modelCalls, 1);
  assert.equal(searches.length, 2);
  assert.deepEqual(searches.map(({ query, filters }) =>
    [query, filters?.categories, filters?.belowPriceKopecks, filters?.sortByPrice, filters?.excludeProductIds]), [
    ["", ["Горячие блюда"], 51_000, true, undefined],
    ["", ["Горячие блюда"], 43_000, true, ["nuggets", "teriyaki", "schnitzel"]],
  ]);
  assert.deepEqual(second.reply?.blocks, [{ type: "text", text: "По этим условиям в разделе «Горячие блюда» позиций дешевле 430 ₽ не нашлось." }]);
});

test("an unavailable writer keeps the published catalog cards", async () => {
  const { model } = scriptedModel([() => toolCall("search_menu", { query: "карбонара", showCards: true })],
    async () => { throw new Error("unavailable"); });
  const { reply, trace } = await consult(model, user("Посоветуй пасту"), context());
  assert.equal(trace.recommendation, "fallback");
  assert.equal(trace.modelCalls, 2);
  assert.deepEqual(reply?.blocks[0], { type: "text", text: "Вот варианты из меню." });
  assert.ok(reply?.blocks.some((block) => block.type === "products" && block.products.some(({ id }) => id === "carbonara")));
});

test("a direct follow-up distinguishes the latest selection from earlier cards", async () => {
  const { model, calls } = scriptedModel([
    () => toolCall("answer", { text: "Из этих — наггетсы.", productIds: ["nuggets"] }),
  ]);
  const messages: ChatMessage[] = [
    { role: "user", content: "Что есть из пасты?" },
    { role: "assistant", content: "Вот карбонара и шницель.", productIds: ["carbonara", "schnitzel"] },
    { role: "user", content: "Горячее с курицей" },
    { role: "assistant", content: "Вот варианты.", productIds: ["schnitzel", "nuggets"] },
    { role: "user", content: "Оплата настоящая?" },
    { role: "assistant", content: "Деньги не списываются." },
    { role: "user", content: "А что из той подборки подешевле?" },
  ];
  const retriever = fakeRetriever();
  const { reply, trace } = await consult(model, messages, context(retriever));
  assert.ok(reply?.blocks.some((block) => block.type === "products" && block.products[0].id === "nuggets"));
  assert.match(String(calls[0].messages[2].content), /Показанные карточки: Паста карбонара, Шницель/u);
  assert.match(String(calls[0].messages[4].content), /Показанные карточки: Шницель, Наггетсы куриные/u);
  const contextLines = calls[0].messages.at(-1)!.content.split("\n");
  const cardIds = (label: string) => JSON.parse(contextLines.find((line) => line.startsWith(label))!.slice(label.length, -1))
    .map(({ id }: { id: string }) => id);
  assert.deepEqual(cardIds("[Последняя показанная подборка: "), ["schnitzel", "nuggets"]);
  assert.deepEqual(cardIds("[Карточки из более ранних подборок: "), ["carbonara"]);
  assert.deepEqual(retriever.queries, []);
  assert.equal(trace.modelCalls, 1);
});

test("the chat route validates history, passes card IDs and reports unusable model output", async (t) => {
  const answers = [
    () => toolCall("answer", { text: "Деньги не списываются." }),
    () => ({ content: "просто текст", toolCalls: [] }),
  ];
  let mode = 0;
  const model: LanguageModel = {
    generate: async () => ({ text: "" }),
    complete: async () => answers[mode](),
  };
  const app = Fastify();
  t.after(() => app.close());
  registerChatRoute(app, context(), () => model);

  const ok = await app.inject({
    method: "POST", url: "/api/chat",
    payload: { messages: [
      { role: "user", content: "Привет" },
      { role: "assistant", content: "Здравствуйте!", productIds: Array.from({ length: 15 }, (_, index) => `item-${index}`) },
      { role: "user", content: "Деньги спишут?" },
    ] },
  });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(ok.json().blocks, [{ type: "text", text: "Деньги не списываются." }]);

  const invalid = await app.inject({ method: "POST", url: "/api/chat", payload: { messages: [{ role: "assistant", content: "x" }] } });
  assert.equal(invalid.statusCode, 400);

  mode = 1;
  const failed = await app.inject({ method: "POST", url: "/api/chat", payload: { messages: user("Привет") } });
  assert.equal(failed.statusCode, 502);
  assert.equal(failed.json().code, "llm_invalid_reply");
});

test("the server leaves a text-only model answer without cards even when the dish is known", async () => {
  const text = "Паста карбонара стоит 460 ₽.";
  const { model } = scriptedModel([
    () => toolCall("search_menu", { query: "паста карбонара", showCards: false }),
  ], async () => ({ text }));
  const { reply } = await consult(model, user("Сколько стоит паста карбонара?"), context());
  assert.deepEqual(reply?.blocks, [{ type: "text", text }]);
});

test("NDJSON sends products before the complete reply and the ordinary API still returns JSON", async (t) => {
  const { model } = scriptedModel([() => toolCall("search_menu", { query: "горячее", showCards: true })],
    async (_messages, _signal, options) => {
      options?.onTextDelta?.("Вот");
      options?.onTextDelta?.(" подборка.");
      return { text: "Вот подборка." };
    });
  const app = Fastify();
  t.after(() => app.close());
  registerChatRoute(app, context(), () => model);
  const request = { method: "POST" as const, url: "/api/chat", payload: { messages: user("Посоветуй горячее") } };
  const streamed = await app.inject({ ...request, headers: { accept: "application/x-ndjson" } });
  assert.match(streamed.headers["content-type"] as string, /application\/x-ndjson/u);
  const [early, firstText, lastText, final] = streamed.body.trim().split("\n").map((line) => JSON.parse(line));
  assert.equal(early.type, "products");
  assert.deepEqual(firstText, { type: "text_delta", delta: "Вот" });
  assert.deepEqual(lastText, { type: "text_delta", delta: " подборка." });
  assert.equal(final.type, "reply");
  assert.deepEqual(early.products, final.reply.blocks[1].products);
  const regular = await app.inject(request);
  assert.deepEqual(regular.json(), final.reply);
});

test("the model client relays only visible content from split SSE chunks", async () => {
  const chunks = [
    'data: {"choices":[{"delta":{"reasoning_content":"private"}}]}\r\n\r\n',
    'data: {"choices":[{"delta":{"content":"Вот',
    ' текст"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"."},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
  ];
  const encoder = new TextEncoder();
  const model = new ChatCompletionsClient({ baseUrl: "http://127.0.0.1/v1", model: "test", timeoutMs: 1000 },
    async (_input, options) => {
      assert.equal(new Headers(options?.headers).get("accept"), "text/event-stream");
      assert.equal(JSON.parse(String(options?.body)).stream, true);
      return new Response(new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
          controller.close();
        },
      }), { headers: { "content-type": "text/event-stream" } });
    });
  const deltas: string[] = [];
  const result = await model.generate([{ role: "user", content: "Привет" }], undefined,
    { onTextDelta: (delta) => deltas.push(delta) });
  assert.deepEqual(deltas, ["Вот текст", "."]);
  assert.equal(result.text, "Вот текст.");
});

test("a named dish from a previous turn is displayed only when the model includes its ID", async () => {
  const text = "Дешевле всего — Наггетсы куриные за 430 ₽.";
  const { model } = scriptedModel([() => toolCall("answer", { text })]);
  const { reply } = await consult(model, [
    { role: "user", content: "Горячее с курицей" },
    { role: "assistant", content: "Вот варианты.", productIds: ["schnitzel", "nuggets"] },
    { role: "user", content: "А из этих что дешевле?" },
  ], context());
  assert.deepEqual(reply?.blocks, [{ type: "text", text }]);
});
