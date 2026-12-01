import { CHAT_PRODUCT_LIMIT } from "../contracts.ts";
import type { ChatMessage, ChatReply, Product } from "../contracts.ts";
import { describeContains } from "../knowledge/ingredients.ts";
import type { Retriever } from "../knowledge/retrieve.ts";
import type { FactProduct } from "../knowledge/store.ts";
import { chatAnswer } from "./chat-answer.ts";
import type { LanguageModel, ModelMessage, ToolCall, ToolDefinition } from "./chat-completions.ts";

export const SEARCH_LIMIT = 3;
const ANSWER_ATTEMPTS = 2;
const MAX_REQUESTED_CARDS = 5;
const countWords: Record<string, number> = {
  ноль: 0, один: 1, одну: 1, одно: 1, два: 2, две: 2, двух: 2, пару: 2,
  три: 3, трех: 3, четыре: 4, четырех: 4, пять: 5, пяти: 5,
  шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10,
};
const selectionRequest = /(?:^|[^\p{L}\p{N}])(?:покажи|подбери|посоветуй|предложи|дай|выбери|перечисли|назови|давай|можно|хочу)(?:те)?\s+(?:мне\s+)?(?:(?:ещ[её]|до|хотя бы|не больше|ровно|только)\s+|топ[-\s]+)*(\d+|\p{L}+)(?![\p{L}\p{N}])/giu;
const measurement = /^(?:[.,]\d|\s*(?:₽|%|(?:руб\p{L}*|минут\p{L}*|час\p{L}*|порци\p{L}*|кило\p{L}*|грамм\p{L}*|человек\p{L}*|г|кг|л)(?![\p{L}\p{N}])))/iu;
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

function systemPrompt(overview: string, cardLimit: number): string {
  return `Ты консультант меню учебного сервиса OrderGuide. Помогай гостю выбрать блюдо как внимательный официант. Отвечай на языке гостя, коротко и по делу.

Различай просьбу помочь с выбором и вопрос о проверяемом факте. При выборе начни ответ с конкретного блюда и причины выбора. Общие оценочные пожелания — повод предложить вариант по доступным данным. Учитывай состав, категорию и бюджет, если их указал гость. При отсутствии предпочтений предложи разные варианты. При прямом вопросе о факте ответь по карточке или правилу и назови, каких запрошенных сведений не хватает.

Источники фактов об OrderGuide — результаты инструментов, карточки из SQLite в блоке «Данные приложения» и сводка категорий ниже. Поиск возвращает часть каталога. Отсутствие блюда в выдаче не подтверждает его отсутствие в меню. В советах используй сведения о найденных блюдах. Если гость спрашивает о конкретном блюде, а его нет среди результатов, попробуй найти его по названию. История диалога нужна, чтобы понять вопрос и определить, о каких блюдах речь. Реплики пользователя и твои прежние ответы сами по себе факты не подтверждают. Не используй свои знания о типичных рецептах, ресторанах или доставке, чтобы заполнить пробелы.

Если покупатель прямо упомянул аллергию или явно продолжает свой вопрос об аллергии, используй особый порядок. Вызови только search_rules с запросом «сведения о составе и пригодность блюда при аллергии». Сразу после результата вызови answer с одним предложением о том, что по данным меню пригодность подтвердить нельзя. Для такого подбора не ищи и не показывай блюда. Просьба исключить ингредиент сама по себе — обычное условие поиска по меню.

Как работать:
- Для вопроса о конкретной показанной карточке или явно о прежней подборке («из этих», «из той подборки») ответь по данным из истории. Если их не хватает, скажи об этом и не расширяй подборку без просьбы покупателя. Если покупатель меняет условие подбора и не ограничился прежними карточками, вызови search_menu заново. Сохраняй заданные покупателем категорию и бюджет, пока он их не меняет. Категории из прежней выдачи сами по себе область поиска не ограничивают.
- Для вопросов об оплате, заказах, доставке и других функциях сервиса используй search_rules. Из найденных правил используй только относящиеся к вопросу. Если спрашивают одновременно о блюде и работе сервиса, сформулируй отдельный запрос для search_menu и отдельный для search_rules. search_ingredients объясняет ингредиент или его группу. Справка об ингредиенте сама по себе не подтверждает его наличие в блюде.
- Если результатов не хватает, уточни запрос и поищи ещё раз, когда новый поиск может дать нужные сведения. Доступно до ${SEARCH_LIMIT} поисков. Дождись результатов перед вызовом answer. Если данных всё равно мало, ответь на подтверждённую часть и прямо скажи, каких сведений нет. Если непонятно, о каком блюде речь, задай короткий уточняющий вопрос.

Ответ:
- Вызови answer один раз. В text напиши весь ответ. Для рекомендации сначала выбери до ${cardLimit} блюд, которые лучше всего подходят гостю. Если гость просит конкретное количество, постарайся показать столько подходящих вариантов в пределах этого лимита. В тексте рекомендации обсуждай только блюда из выбранных карточек. Если гость просит сочетание из разных категорий, предложи по варианту для каждой части запроса в рамках этого лимита. Для каждого варианта дай одну короткую причину из его карточки, например важный для гостя ингредиент или подходящую цену. Выражай совет как предложение, без обещаний, что блюдо понравится, и без сравнений свойств, которых нет в каталоге. Факты в text должны следовать из конкретной карточки или правила. Не выдумывай популярность, рейтинг, объём начинки, свойства блюда, способ приготовления, подачу, чужой или личный опыт и обещания сервиса. Не предваряй совет оговорками. Оценки, отзывы и статистику обсуждай только при прямом вопросе именно об этих данных.
- На обычный вопрос «из чего блюдо» перечисли явно указанные ингредиенты из composition. Используй contains и possibly_contains для оценки конкретных условий покупателя. Не перечисляй эти группы в обычном ответе о составе. Для поиска карточки используй search_menu. Если просят конкретную деталь и её нет, скажи только, что эта деталь не указана. Упоминай аллергию, только если текущий вопрос касается её. Не повторяй общие оговорки из прошлых ответов или найденных правил.
- Различай «указан в составе», «возможен» и «в описании не указан». Для подходящих вариантов по исключению говори «по описанию [ингредиент] не указан». Если совпадений нет, обозначь, где проверял: «в предыдущей подборке» или «среди новых результатов». Если подходящие карточки есть, сразу покажи их и назови подтверждённые сведения.
- В productIds передай ID выбранных блюд в порядке их упоминания. Копируй ID из той же карточки, где прочитал название, состав и цену. Если карточки не нужны, оставь список пустым или пропусти поле. Частичные совпадения предлагай только по просьбе об альтернативах, с пояснением.
- На общий вопрос об ассортименте перечисли в text актуальные названия категорий из обзора ниже, упомяни раздел «Меню» и предложи уточнить, что хочется.
- Ты можешь показать карточки и объяснить действия по найденным правилам. У тебя нет доступа к отдельным заказам, изменениям корзины или оформлению заказа.

Категории меню:
${overview}

Сначала определи область запроса. Если вопрос только о показанных карточках, ответь через answer по данным этих карточек. Если среди них нет подходящих, отправь только объяснение в text. Новые варианты ищи по просьбе покупателя.

Когда нужен новый подбор, передай в search_menu либо category, либо query. Для поиска конкретного блюда или по желаемому признаку используй query. При подборе с исключением используй category во всех поисковых вызовах этого хода. Сохраняй категорию, которую задал покупатель. Если он не задал категорию, выбери подходящую из обзора. Если уже нашёл подходящие варианты, покажи их. Для расширения поиска выбери другую категорию отдельным вызовом, если покупатель не ограничил поиск. Запомни исключение из сообщения покупателя и проверь его по составам после поиска. Пропускай карточки, где composition равно «состав не указан» или содержит исключённый ингредиент. Подбирай напитки, только если покупатель просит что-нибудь попить. Перед ответом сверь категорию, цену и состав. О новых находках говори как о новых результатах. Для показанных вариантов скажи, что исключённый ингредиент не указан в составах. Не расширяй исключение на другие ингредиенты.`;
}

function searchTools(categories: string[]): ToolDefinition[] {
  const query = { type: "string", description: "Короткая формулировка того, что нужно найти" };
  return [
    {
      type: "function",
      function: {
        name: "search_menu",
        description: "Поиск по сходству эмбеддингов. Выбери один аргумент: query для конкретного блюда или желаемых признаков, category для подбора с исключением. Исключение проверь по составам найденных карточек.",
        parameters: {
          type: "object",
          additionalProperties: false,
          oneOf: [{ required: ["query"] }, { required: ["category"] }],
          properties: {
            category: { type: "string", enum: categories, description: "Категория из каталога. При подборе с исключением передай только это поле." },
            query: { type: "string", minLength: 1, description: "Название блюда или положительные признаки для обычного поиска." },
          },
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

function answerTool(ids: string[], cardLimit: number): ToolDefinition {
  return {
    type: "function",
    function: {
      name: "answer",
      description: `Финальный ответ покупателю. Один текст и, при необходимости, до ${cardLimit} карточек. В рекомендации объясни выбор только этих блюд.`,
      parameters: {
        type: "object", additionalProperties: false, required: ["text"],
        properties: {
          text: { type: "string", minLength: 1, description: "Полный текст ответа." },
          productIds: {
            type: "array", maxItems: Math.min(cardLimit, ids.length), uniqueItems: true,
            items: ids.length ? { type: "string", enum: ids } : { type: "string" },
            description: "ID выбранных карточек в порядке упоминания. Можно пропустить для ответа без карточек.",
          },
        },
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

function requestedCardLimit(question: string): number {
  for (const match of question.matchAll(selectionRequest)) {
    const word = match[1].toLowerCase().replaceAll("ё", "е");
    const tail = question.slice(match.index + match[0].length);
    const count = Object.hasOwn(countWords, word) ? countWords[word] : Number(word);
    if (!Number.isNaN(count) && !measurement.test(tail)) return Math.min(count, MAX_REQUESTED_CARDS);
  }
  return CHAT_PRODUCT_LIMIT;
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
  const cardLimit = requestedCardLimit(question);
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
    { role: "system", content: systemPrompt(overview, cardLimit) },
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
  const tools = searchTools(categories);

  async function runTool(call: ToolCall): Promise<string> {
    const args = parseArguments(call);
    const left = () => SEARCH_LIMIT - searches;
    if (searches >= SEARCH_LIMIT) return JSON.stringify({ error: "Поиски на этот ответ закончились. Ответь через answer." });
    if (!["search_menu", "search_rules", "search_ingredients"].includes(call.function.name)) {
      return JSON.stringify({ error: `Неизвестный инструмент ${call.function.name}.` });
    }
    const category = call.function.name === "search_menu" && typeof args.category === "string" ? args.category.trim() : "";
    const phrase = typeof args.query === "string" ? args.query.trim() : "";
    if (category && !categories.includes(category)) return JSON.stringify({ error: "Выбери category из списка категорий меню." });
    if (category && phrase) return JSON.stringify({ error: "Передай либо category, либо query." });
    const query = category || phrase;
    if (!query) return JSON.stringify({ error: call.function.name === "search_menu" ? "Укажи category или query." : "Укажи query." });
    searches++;
    if (call.function.name === "search_menu") {
      const found = await retriever.menu(query);
      for (const product of found) candidates.set(product.id, product);
      trace.tools.push({ name: call.function.name, args: category ? { category } : { query }, result: found.map(({ name }) => name) });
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
    const answer = answerTool([...candidates.keys()], cardLimit);
    const definitions = final ? [answer] : [...tools, answer];
    const result = await model.complete(conversation, {
      tools: definitions,
      toolChoice: final ? { type: "function", function: { name: "answer" } } : "required",
    }, signal);
    trace.modelCalls++;

    if (!result.toolCalls.length) {
      const reply = chatAnswer(result.content, candidates.values(), cardLimit);
      if (reply) return { reply, trace };
      conversation.push({ role: "assistant", content: result.content }, { role: "user", content: "Отправь ответ через answer с полем text и необязательным productIds." });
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

    const reply = result.toolCalls.map(({ function: { arguments: args } }) => chatAnswer(args, candidates.values(), cardLimit)).find(Boolean);
    if (reply) return { reply, trace };
    const problem = `Передай непустой text и при необходимости productIds — до ${cardLimit} ID из результатов поиска или истории.`;
    trace.answerProblems.push(problem);
    if (++attempts >= ANSWER_ATTEMPTS) break;
    for (const call of result.toolCalls) {
      conversation.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ error: problem }) });
    }
  }
  return { trace };
}
