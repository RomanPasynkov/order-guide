import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type { ChatMessage, Product } from "../src/contracts.ts";
import { detectContains, loadGlossary } from "../src/knowledge/ingredients.ts";
import type { ProductFacts } from "../src/knowledge/ingredients.ts";
import { productFacts } from "../src/knowledge/menu-facts.ts";
import type { Retriever } from "../src/knowledge/retrieve.ts";
import type { FactProduct, RankedProduct } from "../src/knowledge/store.ts";
import { chatAnswer } from "../src/llm/chat-answer.ts";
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
  const answer = chatAnswer(JSON.stringify({
    text: "  Вот горячее.  ",
    productIds: ["schnitzel", "orange-juice", "schnitzel", "carbonara", "nuggets", "teriyaki", "pizza"],
    priceKopecks: 1,
  }), ranked);
  assert.deepEqual(answer?.blocks.map((block) => block.type === "products" ? block.products.map(({ id }) => id) : block), [
    { type: "text", text: "Вот горячее." },
    ["schnitzel", "carbonara", "nuggets"],
  ]);
  const card = answer?.blocks[1].type === "products" ? answer.blocks[1].products[0] : undefined;
  assert.deepEqual(card, { id: "schnitzel", name: "Шницель", category: "Горячие блюда", description: schnitzel.description, priceKopecks: 51_000, imageUrl: null });
  assert.equal(chatAnswer("Апельсиновый сок — 150 ₽.", [carbonara]), undefined);
  assert.equal(chatAnswer('{"text":" ","productIds":["carbonara"]}', [carbonara]), undefined);
  assert.deepEqual(chatAnswer('```json\n{"text":"Смотрите раздел «Меню».","productIds":[]}\n```', [])?.blocks, [
    { type: "text", text: "Смотрите раздел «Меню»." },
  ]);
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

function scriptedModel(steps: ((call: Call) => Completion)[]) {
  const calls: Call[] = [];
  const model: LanguageModel = {
    generate: async () => ({ text: "" }),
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

test("the consultant supplies the search query and chooses from unfiltered catalog candidates", async () => {
  const { model, calls } = scriptedModel([
    () => toolCall("search_menu", { query: "горячее с курицей" }),
    ({ messages }) => {
      const result = JSON.parse(messages.at(-1)!.content);
      assert.deepEqual(result.found.map(({ id }: { id: string }) => id), ["pizza", "carbonara", "schnitzel", "teriyaki", "nuggets"]);
      assert.equal(result.found[0].category, "Пицца");
      assert.equal(result.found[0].price_rubles, 780);
      assert.match(result.found[3].contains, /кунжут/u);
      assert.equal(result.searches_left, 2);
      return toolCall("answer", { text: "Шницель стоит 510 ₽.", productIds: ["schnitzel", "unknown"] });
    },
  ]);
  const retriever = fakeRetriever();
  const { reply, trace } = await consult(model, user("Горячее с курицей до 550 ₽, без пиццы"), context(retriever));
  assert.deepEqual(reply?.blocks.map((block) => block.type === "products" ? block.products.map(({ id }) => id) : block.type), ["text", ["schnitzel"]]);
  assert.equal(trace.modelCalls, 2);
  assert.equal(calls[0].toolChoice, "required");
  assert.deepEqual(retriever.queries, ["горячее с курицей"]);
  const searchSchema = calls[0].tools.find(({ function: { name } }) => name === "search_menu")?.function.parameters;
  assert.deepEqual(Object.keys((searchSchema as { properties: object }).properties), ["category", "query"]);
  assert.deepEqual((searchSchema as { oneOf: object[] }).oneOf, [{ required: ["query"] }, { required: ["category"] }]);
  const answerSchema = JSON.stringify(calls[1].tools.find(({ function: { name } }) => name === "answer"));
  const answerParameters = JSON.parse(answerSchema).function.parameters;
  assert.deepEqual(answerParameters.required, ["text"]);
  assert.deepEqual(Object.keys(answerParameters.properties), ["text", "productIds"]);
  assert.equal(answerParameters.properties.productIds.maxItems, 3);
  assert.deepEqual(answerParameters.properties.productIds.items.enum, ["pizza", "carbonara", "schnitzel", "teriyaki", "nuggets"]);
  assert.ok(String(calls[0].messages[0].content).includes("Горячие блюда (4 поз., 430–510 ₽)"));
});

test("only an explicit selection count changes the default card limit", async () => {
  const scenarios = [
    ["Посоветуй пиццу", 3],
    ["Предложи до 550 рублей что-нибудь горячее", 3],
    ["Покажи не больше двух вариантов", 2],
    ["Подбери 4 разных блюда", 4],
    ["Покажи пять разных пицц", 5],
    ["Дай десять вариантов горячего", 5],
  ] as const;
  const selectedIds = ranked.map(({ id }) => id);

  for (const [question, limit] of scenarios) {
    const { model, calls } = scriptedModel([
      () => toolCall("search_menu", { query: "горячее" }),
      () => toolCall("answer", { text: "Вот подборка.", productIds: selectedIds }),
    ]);
    const { reply } = await consult(model, user(question), context());
    const answerTool = calls[1].tools.find(({ function: { name } }) => name === "answer");
    const parameters = answerTool?.function.parameters as { properties: { productIds: { maxItems: number } } };
    assert.equal(parameters.properties.productIds.maxItems, limit, question);
    const cards = reply?.blocks.find((block) => block.type === "products");
    assert.deepEqual(cards?.products.map(({ id }) => id), selectedIds.slice(0, limit), question);
  }
});

test("a menu search by category leaves composition checks to the model", async () => {
  const retriever = fakeRetriever();
  const { model } = scriptedModel([
    () => toolCall("search_menu", { category: "Другое" }),
    ({ messages }) => {
      assert.match(JSON.parse(messages.at(-1)!.content).error, /из списка категорий/u);
      return toolCall("search_menu", { query: "горячее без лука", category: "Горячие блюда" });
    },
    ({ messages }) => {
      assert.match(JSON.parse(messages.at(-1)!.content).error, /либо category, либо query/u);
      return toolCall("search_menu", { category: "Горячие блюда" });
    },
    ({ messages }) => {
      const result = JSON.parse(messages.at(-1)!.content);
      assert.match(result.found.find(({ id }: { id: string }) => id === "carbonara").composition, /лук/u);
      return toolCall("answer", { text: "В составе шницеля лук не указан.", productIds: ["schnitzel"] });
    },
  ]);
  const { trace, reply } = await consult(model, user("Горячее без лука"), context(retriever));
  assert.deepEqual(retriever.queries, ["Горячие блюда"]);
  assert.deepEqual(trace.tools[0].args, { category: "Горячие блюда" });
  assert.ok(reply?.blocks.some((block) => block.type === "products" && block.products[0].id === "schnitzel"));
});

test("after three searches the consultant must answer", async () => {
  const { model, calls } = scriptedModel([
    () => toolCall("search_menu", { query: "паста" }),
    () => toolCall("search_menu", { query: "лапша" }),
    () => toolCall("search_rules", { query: "меню" }),
    () => toolCall("answer", { text: "Подходящей пасты нет." }),
  ]);
  const retriever = fakeRetriever();
  const { reply } = await consult(model, user("Хочу пасту с морепродуктами"), context(retriever));
  assert.equal(reply?.blocks[0].type === "text" && reply.blocks[0].text, "Подходящей пасты нет.");
  assert.deepEqual(retriever.queries, ["паста", "лапша", "меню"]);
  assert.deepEqual(calls[3].toolChoice, { type: "function", function: { name: "answer" } });
  assert.deepEqual(calls[3].tools.map(({ function: { name } }) => name), ["answer"]);
});

test("a final answer sent alongside a search waits for the model to read the results", async () => {
  const search = toolCall("search_menu", { query: "шницель" }, "search");
  const early = toolCall("answer", { text: "У нас нет шницеля." }, "early");
  const text = "Шницель стоит 510 ₽.";
  const { model } = scriptedModel([
    () => ({ content: "", toolCalls: [...search.toolCalls, ...early.toolCalls] }),
    ({ messages }) => {
      const [found, retry] = messages.slice(-2);
      assert.equal(found.role === "tool" && found.tool_call_id, "search");
      assert.ok(JSON.parse(found.content).found.some(({ id }: { id: string }) => id === "schnitzel"));
      assert.equal(retry.role === "tool" && retry.tool_call_id, "early");
      assert.match(JSON.parse(retry.content).error, /Прочитай результаты/u);
      return toolCall("answer", { text });
    },
  ]);
  const { reply, trace } = await consult(model, user("У вас есть шницель?"), context());
  assert.equal(trace.modelCalls, 2);
  assert.deepEqual(reply?.blocks, [{ type: "text", text }]);
});

test("the model sees known ingredients and writes its own reply about an allergy", async () => {
  const text = "Кунжут указан в составе курицы терияки. По данным меню я не могу подтвердить безопасность других блюд.";
  const { model } = scriptedModel([
    () => toolCall("search_menu", { query: "курица горячее" }),
    ({ messages }) => {
      assert.match(String(messages[0].content), /Для такого подбора не ищи и не показывай блюда/u);
      const { found } = JSON.parse(messages.at(-1)!.content);
      assert.match(found.find(({ id }: { id: string }) => id === "teriyaki").contains, /кунжут/u);
      return toolCall("answer", { text });
    },
  ]);
  const { reply } = await consult(model, user("Что есть с курицей? У меня аллергия на кунжут."), context());
  assert.deepEqual(reply?.blocks, [{ type: "text", text }]);
});

test("cards from earlier turns are available for a follow-up after a text-only answer", async () => {
  const { model, calls } = scriptedModel([
    () => toolCall("answer", { text: "Из этих — наггетсы.", productIds: ["nuggets"] }),
  ]);
  const messages: ChatMessage[] = [
    { role: "user", content: "Горячее с курицей" },
    { role: "assistant", content: "Вот варианты.", productIds: ["schnitzel", "nuggets"] },
    { role: "user", content: "Оплата настоящая?" },
    { role: "assistant", content: "Деньги не списываются." },
    { role: "user", content: "А что из той подборки подешевле?" },
  ];
  const retriever = fakeRetriever();
  const { reply } = await consult(model, messages, context(retriever));
  assert.ok(reply?.blocks.some((block) => block.type === "products" && block.products[0].id === "nuggets"));
  assert.match(String(calls[0].messages[2].content), /Показанные карточки: Шницель, Наггетсы куриные/u);
  assert.match(String(calls[0].messages.at(-1)!.content), /Карточки из истории чата:.*"price_rubles":430/u);
  assert.deepEqual(retriever.queries, []);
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
      { role: "assistant", content: "Здравствуйте!", productIds: ranked.slice(0, 5).map(({ id }) => id) },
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
    () => toolCall("search_menu", { query: "паста карбонара" }),
    () => toolCall("answer", { text }),
  ]);
  const { reply } = await consult(model, user("Сколько стоит паста карбонара?"), context());
  assert.deepEqual(reply?.blocks, [{ type: "text", text }]);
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
