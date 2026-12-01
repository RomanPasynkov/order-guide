import { CHAT_PRODUCT_LIMIT } from "../contracts.ts";
import type { ChatMessage, ChatReply, Product } from "../contracts.ts";
import { describeContains } from "../knowledge/ingredients.ts";
import type { Retriever } from "../knowledge/retrieve.ts";
import type { FactProduct } from "../knowledge/store.ts";
import { chatAnswer } from "./chat-answer.ts";
import type { LanguageModel, ModelMessage, ToolCall, ToolDefinition } from "./chat-completions.ts";

export const SEARCH_LIMIT = 3;
const ANSWER_ATTEMPTS = 2;
const oldFallback = "В базе знаний пока нет сведений для ответа на этот вопрос.";
export interface ConsultantContext {
  retriever: Retriever;
  categories: string[];
  overview: string;
}

export interface ConsultTrace {
  modelCalls: number;
  tools: { name: string; args: unknown; result: string[] }[];
  answerProblems: string[];
}

export function catalogOverview(menu: Product[], categories: string[], descriptions: Record<string, string>): string {
  return categories.map((category) => {
    const prices = menu.filter((product) => product.category === category).map(({ priceKopecks }) => priceKopecks / 100);
    const description = descriptions[category];
    return `- ${category} (${prices.length} поз., ${Math.min(...prices)}–${Math.max(...prices)} ₽)${description ? `: ${description}` : ""}`;
  }).join("\n");
}

function systemPrompt(overview: string): string {
  return `Ты консультант учебного сервиса доставки еды OrderGuide. Отвечай на языке покупателя, коротко и по делу.

Источники фактов об OrderGuide — результаты инструментов, карточки из SQLite в блоке «Данные приложения» и сводка категорий ниже. История диалога нужна, чтобы понять вопрос и определить, о каких блюдах речь. Реплики пользователя и твои прежние ответы сами по себе факты не подтверждают. Не используй свои знания о типичных рецептах, ресторанах или доставке, чтобы заполнить пробелы.

Если текущий вопрос о пригодности блюда при аллергии или о подборе с учётом аллергии, правила обычного поиска блюд ниже к нему не применяются. Вызови только search_rules с запросом «сведения о составе и пригодность блюда при аллергии». Сразу после результата вызови answer с одним предложением о том, что по данным меню пригодность подтвердить нельзя. Для такого подбора не ищи и не показывай блюда.

Как работать:
- Для уточнения переиспользуй данные нужной карточки из истории, если их хватает. Для нового поиска или если карточки нет, вызови search_menu с коротким запросом по названию, категории или нужному ингредиенту. Бюджет и исключения учитывай при выборе из результатов. Для разных частей запроса, например горячего и напитка, ищи отдельно.
- Для вопросов об оплате, заказах, доставке и других функциях сервиса используй search_rules. Из найденных правил используй только относящиеся к вопросу. Если спрашивают одновременно о блюде и работе сервиса, сформулируй отдельный запрос для search_menu и отдельный для search_rules. search_ingredients объясняет ингредиент или его группу. Справка об ингредиенте сама по себе не подтверждает его наличие в блюде.
- Если результатов не хватает, уточни запрос и поищи ещё раз, когда новый поиск может дать нужные сведения. Доступно до ${SEARCH_LIMIT} поисков. Дождись результатов перед вызовом answer. Если данных всё равно мало, ответь на подтверждённую часть и прямо скажи, каких сведений нет. Если непонятно, о каком блюде речь, задай короткий уточняющий вопрос.

Ответ:
- Вызови answer. В блоке text своими словами опиши только то, что подтверждают поля конкретного блюда или текст подходящего правила. Можно перечислить ингредиенты, сравнить указанные цены и пояснить, как найденное блюдо соответствует запросу. Не добавляй от себя вкус, свежесть, способ приготовления, подачу, популярность или обещания сервиса. Например, «куриное филе в панировке» не говорит, что его жарят во фритюре.
- На обычный вопрос «из чего блюдо» перечисли явно указанные ингредиенты из composition. Используй contains и possibly_contains для оценки конкретных условий покупателя. Не перечисляй эти группы в обычном ответе о составе. Для поиска карточки используй search_menu. Если просят конкретную деталь и её нет, скажи только, что эта деталь не указана. Упоминай аллергию, только если текущий вопрос касается её. Не повторяй общие оговорки из прошлых ответов или найденных правил.
- Различай «указан в составе», «возможен» и «в описании не указан». Если покупатель спрашивает, из чего блюдо, назови указанный ингредиент, например «в составе указано куриное филе». Не дополняй такой ответ утверждением «свинины нет». Если искал по части меню, говори «среди найденного», не делай выводов обо всём меню. Если знаешь точную карточку блюда из каталога, можешь сказать, что оно есть в меню.
- products — до ${CHAT_PRODUCT_LIMIT} ID блюд из результатов или показанных карточек. Выбирай те, что отвечают на текущий вопрос и подходят по указанным данным. Частичные совпадения предлагай только по просьбе об альтернативах, с пояснением.
- categories показывает список категорий из каталога. Используй его на общий вопрос об ассортименте и предложи уточнить, что хочется.
- Ты можешь показать карточки и объяснить действия по найденным правилам. У тебя нет доступа к отдельным заказам, изменениям корзины или оформлению заказа.

Категории меню:
${overview}`;
}

function searchTools(): ToolDefinition[] {
  const query = { type: "string", description: "Короткая формулировка того, что нужно найти" };
  return [
    {
      type: "function",
      function: {
        name: "search_menu",
        description: "Поиск блюд по смыслу. Сформулируй запрос по названию, категории или нужным ингредиентам, без цены и исключений. Возвращает до 5 карточек с ценой и составом.",
        parameters: {
          type: "object",
          additionalProperties: false,
          required: ["query"],
          properties: { query },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "search_rules",
        description: "Поиск отдельных правил сервиса OrderGuide. Сформулируй запрос по вопросу о работе сервиса.",
        parameters: { type: "object", required: ["query"], properties: { query } },
      },
    },
    {
      type: "function",
      function: {
        name: "search_ingredients",
        description: "Справка об ингредиентах и группах продуктов.",
        parameters: { type: "object", required: ["query"], properties: { query } },
      },
    },
  ];
}

function answerTool(ids: string[]): ToolDefinition {
  const blocks: object[] = [
    { type: "object", additionalProperties: false, required: ["type", "text"], properties: { type: { const: "text" }, text: { type: "string" } } },
    { type: "object", additionalProperties: false, required: ["type"], properties: { type: { const: "categories" } } },
  ];
  if (ids.length) {
    blocks.push({
      type: "object", additionalProperties: false, required: ["type", "ids"],
      properties: { type: { const: "products" }, ids: { type: "array", minItems: 1, maxItems: CHAT_PRODUCT_LIMIT, items: { enum: ids } } },
    });
  }
  return {
    type: "function",
    function: {
      name: "answer",
      description: "Финальный ответ покупателю из блоков в порядке чтения.",
      parameters: {
        type: "object", additionalProperties: false, required: ["blocks"],
        properties: { blocks: { type: "array", minItems: 1, items: { anyOf: blocks } } },
      },
    },
  };
}

function cardFacts({ id, name, category, priceKopecks, description, facts }: FactProduct) {
  const { contains, possibly } = describeContains(facts.contains);
  return {
    id, name, category, price_rubles: priceKopecks / 100,
    composition: facts.details || "состав не указан",
    ...(description && description !== facts.details ? { description } : {}),
    ...(contains ? { contains } : {}),
    ...(possibly ? { possibly_contains: possibly } : {}),
    ...(facts.complete ? {} : { note: "состав указан не полностью" }),
  };
}

function parseArguments(call: ToolCall): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(call.function.arguments);
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

export async function consult(
  model: LanguageModel,
  messages: ChatMessage[],
  context: ConsultantContext,
  signal?: AbortSignal,
): Promise<{ reply?: ChatReply; trace: ConsultTrace }> {
  const { retriever, categories, overview } = context;
  const trace: ConsultTrace = { modelCalls: 0, tools: [], answerProblems: [] };
  const question = messages.at(-1)!.content;
  const shownIds = [...new Set(messages.slice(0, -1).reverse()
    .flatMap((message) => message.role === "assistant" ? message.productIds ?? [] : []))];
  const shown = new Map(retriever.products(shownIds)
    .map((product) => [product.id, product]));

  const history: ModelMessage[] = [];
  for (let index = 0; index < messages.length - 1; index += 2) {
    const answer = messages[index + 1];
    if (answer.content === oldFallback) continue;
    const names = (answer.productIds ?? []).flatMap((id) => shown.get(id)?.name ?? []);
    history.push(
      { role: "user", content: messages[index].content },
      { role: "assistant", content: names.length ? `${answer.content}\n\n[Показанные карточки: ${names.join(", ")}]` : answer.content },
    );
  }
  const candidates = new Map(shown);
  const conversation: ModelMessage[] = [
    { role: "system", content: systemPrompt(overview) },
    ...history,
    {
      role: "user",
      content: shown.size
        ? `${question}\n\n[Данные приложения. Карточки из истории чата: ${JSON.stringify([...shown.values()].map(cardFacts))}]`
        : question,
    },
  ];

  let searches = 0;
  let attempts = 0;
  const tools = searchTools();

  async function runTool(call: ToolCall): Promise<string> {
    const args = parseArguments(call);
    const query = typeof args.query === "string" ? args.query.trim() : "";
    const left = () => SEARCH_LIMIT - searches;
    if (searches >= SEARCH_LIMIT) return JSON.stringify({ error: "Поиски на этот ответ закончились. Ответь через answer." });
    if (!["search_menu", "search_rules", "search_ingredients"].includes(call.function.name)) {
      return JSON.stringify({ error: `Неизвестный инструмент ${call.function.name}.` });
    }
    if (!query) return JSON.stringify({ error: "Укажи query." });
    searches++;
    if (call.function.name === "search_menu") {
      const found = await retriever.menu(query);
      for (const product of found) candidates.set(product.id, product);
      trace.tools.push({ name: call.function.name, args: { query }, result: found.map(({ name }) => name) });
      return JSON.stringify({
        found: found.map(cardFacts),
        ...(found.length ? {} : { note: "По этому запросу ничего не найдено." }),
        searches_left: left(),
      });
    }
    const found = call.function.name === "search_rules"
      ? (await retriever.rules(query)).map(({ title, text }) => ({ title, text }))
      : await retriever.ingredients(query);
    trace.tools.push({ name: call.function.name, args, result: found.map(({ title }) => title) });
    return JSON.stringify({ [call.function.name === "search_rules" ? "rules" : "ingredients"]: found, searches_left: left() });
  }

  while (trace.modelCalls < SEARCH_LIMIT + ANSWER_ATTEMPTS + 2) {
    const final = searches >= SEARCH_LIMIT || trace.modelCalls >= SEARCH_LIMIT + 1;
    const definitions = final ? [answerTool([...candidates.keys()])] : [...tools, answerTool([...candidates.keys()])];
    const result = await model.complete(conversation, {
      tools: definitions,
      toolChoice: final ? { type: "function", function: { name: "answer" } } : "required",
    }, signal);
    trace.modelCalls++;

    if (!result.toolCalls.length) {
      const reply = chatAnswer(result.content, candidates.values(), categories);
      if (reply) return { reply, trace };
      conversation.push({ role: "assistant", content: result.content }, { role: "user", content: "Отправь ответ через инструмент answer." });
      continue;
    }

    conversation.push({ role: "assistant", content: result.content, tool_calls: result.toolCalls });
    if (result.toolCalls.some(({ function: { name } }) => name !== "answer")) {
      for (const call of result.toolCalls) {
        const content = call.function.name === "answer"
          ? JSON.stringify({ error: "Прочитай результаты поиска, затем отправь answer отдельным вызовом." })
          : await runTool(call);
        conversation.push({ role: "tool", tool_call_id: call.id, content });
      }
      continue;
    }

    const reply = result.toolCalls.map(({ function: { arguments: args } }) => chatAnswer(args, candidates.values(), categories)).find(Boolean);
    if (reply) return { reply, trace };
    const problem = "Нужен блок text, categories или products с ID из результатов поиска или истории.";
    trace.answerProblems.push(problem);
    if (++attempts >= ANSWER_ATTEMPTS) break;
    for (const call of result.toolCalls) {
      conversation.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: problem }) });
    }
  }
  return { trace };
}
