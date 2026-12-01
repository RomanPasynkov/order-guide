import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type { Product } from "../src/contracts.ts";
import type { SearchContext } from "../src/knowledge/store.ts";
import { attachNamedProduct, chatAnswer, recoverProductList } from "../src/llm/chat-answer.ts";
import { registerChatRoute } from "../src/llm/chat-route.ts";

const carbonara: Product = {
  id: "carbonara",
  name: "Паста карбонара",
  category: "Горячие блюда",
  description: "Пшеничная лапша, бекон, сливки.",
  priceKopecks: 46_000,
  imageUrl: "/media/carbonara.png",
};
const dishes = [
  carbonara,
  ...["pizza", "soup", "salad", "tea", "cake"].map((id) => ({ ...carbonara, id, name: id })),
];
const context: SearchContext = {
  products: dishes.map((dish) => ({ ...dish, field: "name", score: 0.95 })),
  rules: [],
};
const categories = ["Роллы", "Супы и салаты", "Горячие блюда"];
const textRecommendation = JSON.stringify({
  blocks: [{
    type: "text",
    text: "Вот подборка:\n- **Паста карбонара** — описание из модели.\n- **Выдуманный десерт** — 250 ₽.",
  }],
});

test("preserves block and card order, uses current SQLite values and limits the whole reply to five different cards", () => {
  const answer = chatAnswer(JSON.stringify({
    blocks: [
      { type: "text", text: "Вот горячие блюда." },
      { type: "products", ids: ["pizza", "orange-juice", "carbonara"], priceKopecks: 99_900 },
      { type: "text", text: "Можно посмотреть и другие варианты." },
      { type: "products", ids: ["carbonara", "salad", "soup", "tea", "cake"] },
      { type: "menu_link" },
    ],
  }), context);
  assert.deepEqual(answer?.blocks, [
    { type: "text", text: "Вот горячие блюда." },
    { type: "products", products: [dishes[1], dishes[0]] },
    { type: "text", text: "Можно посмотреть и другие варианты." },
    { type: "products", products: [dishes[3], dishes[2], dishes[4]] },
  ]);
});

test("rejects raw unstructured model output and unverified cards", () => {
  assert.equal(chatAnswer("Апельсиновый сок — 150 ₽.", context), undefined);
  assert.equal(chatAnswer('{"blocks":[{"type":"products","ids":["orange-juice"]}]}', context), undefined);
});

test("can give a text-only answer about the menu or explain a rule without appending other blocks", () => {
  const text = "Полный ассортимент можно посмотреть в разделе «Меню».";
  const fenced = '```json\n' + JSON.stringify({ blocks: [{ type: "text", text }] }) + '\n```';
  assert.deepEqual(chatAnswer(fenced, context)?.blocks, [{ type: "text", text }]);
});

test("a category block uses the catalog order and ignores category names supplied by the model", () => {
  const result = chatAnswer(JSON.stringify({
    blocks: [
      { type: "text", text: "Вот разделы меню." },
      { type: "categories", categories: ["Выпечка", "Закуски"] },
      { type: "categories", categories: ["Роллы"] },
      { type: "products", ids: ["carbonara"] },
    ],
  }), context, categories);
  assert.deepEqual(result?.blocks, [
    { type: "text", text: "Вот разделы меню." },
    { type: "categories", categories },
    { type: "products", products: [carbonara] },
  ]);
  assert.equal(chatAnswer('{"blocks":[{"type":"categories"}]}', context, []), undefined);
});

test("a recommendation formatted as a text list can be rebuilt using exact candidate names", () => {
  assert.deepEqual(recoverProductList(chatAnswer(textRecommendation, context), context)?.blocks, [
    { type: "text", text: "Вот что нашлось в меню." },
    { type: "products", products: [carbonara] },
  ]);
  const orderHelp = chatAnswer('{"blocks":[{"type":"text","text":"- Откройте заказы.\\n- Выберите нужный номер."}]}', context);
  assert.equal(recoverProductList(orderHelp, context), undefined);
});

test("an exact dish name in a question and a text-only answer gets its catalog card", () => {
  const answer = chatAnswer('{"blocks":[{"type":"text","text":"Паста карбонара стоит 460 ₽."}]}', context);
  assert.ok(answer);
  assert.deepEqual(attachNamedProduct(answer, "Сколько стоит паста карбонара?", context).blocks, [
    ...answer.blocks,
    { type: "products", products: [carbonara] },
  ]);
  assert.equal(attachNamedProduct(answer, "Что можно заказать?", context), answer);
  assert.equal(attachNamedProduct(answer, "Сколько стоит паста карбонарам?", context), answer);
});

test("chat retries the captured plain-text failure with the same retrieved cards and filters old error messages", async (t) => {
  const fallback = "В базе знаний пока нет сведений для ответа на этот вопрос.";
  const question = "какие блюда можно заказать";
  let attempts = 0;
  let searches = 0;
  let recover = true;
  let invalidOutput = fallback;
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/models")) return Response.json({ data: [{ id: "test" }] });
    assert.ok(url.endsWith("/chat/completions"));
    attempts++;
    const { messages } = JSON.parse(String(init?.body));
    assert.deepEqual(messages.slice(1).map(({ role }: { role: string }) => role), ["user", "assistant", "user"]);
    assert.equal(JSON.parse(messages[2].content).blocks[0].text, "Здравствуйте!");
    assert.ok(messages[0].content.includes('"id":"carbonara"'));
    assert.ok(messages[0].content.includes('"categories":' + JSON.stringify(categories)));
    assert.ok(messages.every(({ content }: { content: string }) => !content.includes(fallback)));
    assert.equal(messages[0].content.includes("Предыдущий ответ не прошёл проверку"), attempts % 2 === 0);
    const content = recover && attempts === 2
      ? '{"blocks":[{"type":"text","text":"Вот подходящее блюдо."},{"type":"categories","categories":["Выпечка"]},{"type":"products","ids":["carbonara"]}]}'
      : invalidOutput;
    return Response.json({ choices: [{ message: { content }, finish_reason: "stop" }] });
  });

  const app = Fastify();
  t.after(() => app.close());
  registerChatRoute(app, async (lastQuestion) => {
    assert.equal(lastQuestion, question);
    searches++;
    return context;
  }, () => categories);
  const request = {
    method: "POST" as const,
    url: "/api/chat",
    payload: {
      messages: [
        { role: "user", content: "Привет" },
        { role: "assistant", content: "Здравствуйте!" },
        { role: "user", content: question },
        { role: "assistant", content: fallback },
        { role: "user", content: question },
      ],
    },
  };

  const reply = await app.inject(request);
  assert.equal(reply.statusCode, 200);
  assert.deepEqual(reply.json().blocks[1], { type: "categories", categories });
  assert.deepEqual(reply.json().blocks.at(-1), { type: "products", products: [carbonara] });
  assert.equal(attempts, 2);
  assert.equal(searches, 1);

  recover = false;
  const failed = await app.inject(request);
  assert.equal(failed.statusCode, 502);
  assert.equal(failed.json().code, "llm_invalid_reply");
  assert.equal(attempts, 4);
  assert.equal(searches, 2);

  invalidOutput = textRecommendation;
  const textOnly = await app.inject(request);
  assert.equal(textOnly.statusCode, 200);
  assert.deepEqual(textOnly.json().blocks, [
    { type: "text", text: "Вот что нашлось в меню." },
    { type: "products", products: [carbonara] },
  ]);
  assert.equal(attempts, 6);
  assert.equal(searches, 3);
});
