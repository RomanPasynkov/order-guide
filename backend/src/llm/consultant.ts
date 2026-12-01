import { CHAT_PRODUCT_LIMIT, MAX_CHAT_PRODUCTS } from "../contracts.ts";
import type { ChatMessage, ChatReply, Product } from "../contracts.ts";
import { describeContains, loadGlossary, normalize } from "../knowledge/ingredients.ts";
import type { Retriever } from "../knowledge/retrieve.ts";
import type { FactProduct, MenuFilters } from "../knowledge/store.ts";
import { dataDir } from "../project-shop.ts";
import { chatReply, menuCard, resolveChatAnswer } from "./chat-answer.ts";
import type { GenerationOptions, LanguageModel, ModelMessage, ToolCall, ToolDefinition } from "./chat-completions.ts";

const replyOptions: GenerationOptions = { temperature: 0.2, maxTokens: 320, enableThinking: false };
const ingredientGroups = loadGlossary(dataDir).groups.map(({ title }) => title);
const searchNames = ["list_menu", "search_menu", "search_rules", "search_ingredients"];
const allergyMention = /(?:^|[^\p{L}])аллерг\p{L}*/iu;
const allergyRuleQuery = "сведения о составе блюд и пригодность при аллергии";
const priceFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const factsPrompt = `Ты внимательный официант OrderGuide. Пиши на языке гостя, коротко и естественно.
Для совета сразу назови один-два варианта и по одному подтверждённому факту, который помогает выбрать. Карточки появляются отдельно. Если гость просит только показать несколько блюд, достаточно одной короткой реплики к карточкам. Полный состав перечисляй только по просьбе. Для прямого вопроса ответь только по подтверждённым сведениям. Упоминай только блюда из переданной выдачи, сохраняй их названия, цены и ингредиенты. Выдача — часть меню. Не говори, сколько блюд или видов есть во всём меню. Для конкретного блюда проверь его название. Не додумывай рейтинг, популярность, способ приготовления, вкус и свойства.
При исключении ингредиента описывай только указанный состав. Не обещай, что ингредиента нет в полном рецепте. Для вопроса об аллергии сообщи, что данных об отсутствии следов недостаточно, и воздержись от рекомендаций. При пустом или нерелевантном результате скажи, чего в нём не было, без вывода обо всём меню.
Для вопроса о сервисе используй переданное правило. Если правило не было найдено в этом запросе, предложи спросить о работе сервиса отдельным сообщением. Не отправляй гостя к официанту, на ресепшен или во внешнюю поддержку. Предыдущие вопросы помогают понять уточнение, но не подтверждают факты. Верни только текст для гостя.`;
const cardsPrompt = `Ты официант OrderGuide. Отвечай на языке гостя по переданной выдаче. Сохраняй точные названия, состав и цены. Не додумывай свойства, оценки и причины.
Карточки уже видны. Это подборка. Если гость просит показать варианты, дай одну реплику до 10 слов об их общем признаке, например «Вот несколько вариантов в вашем бюджете». Перечисление названий, цен и составов оставь карточкам. Для совета сразу назови один-два варианта и по одному факту из карточки. При субъективном выборе предложи блюдо без оговорок об оценке вкуса. До двух предложений, до 22 слов. Подробности давай по просьбе.`;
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
  tools: { name: string; args: unknown; result: string[]; totalMatches?: number }[];
  answerProblems: string[];
  recommendation?: "generated" | "fallback";
  cardsAfterMs?: number;
}

export function catalogOverview(menu: Product[], categories: string[], descriptions: Record<string, string>): string {
  return categories.map((category) => {
    const prices = menu.filter((product) => product.category === category).map(({ priceKopecks }) => priceKopecks / 100);
    const description = descriptions[category];
    return `- ${category} (${prices.length} поз., ${Math.min(...prices)}–${Math.max(...prices)} ₽)${description ? `: ${description}` : ""}`;
  }).join("\n");
}


function systemPrompt(overview: string): string {
  return `Ты консультант OrderGuide. Выбери ровно один инструмент. Для смешанного вопроса выбери источник для главной части.
- Используй answer для приветствия, обзора меню и вопросов по показанным блюдам, если данных хватает. «Из этих» означает последнюю подборку. Более ранние карточки используй при явной ссылке.
- В answer отвечай коротко и по существу. При сравнении цены назови только блюда, цены и разницу. При субъективном выборе сразу предложи блюдо с причиной из карточки, без оговорок об оценке вкуса. Не приписывай блюдам неподтверждённых свойств и превосходства. Если прямо спросили о рейтинге или отзывах, сообщи, что известно. Отсутствие ингредиента в описании не подтверждает его отсутствие в рецепте.
- Используй list_menu, если гость спрашивает, какие позиции есть в категории или по точным фильтрам, либо просит показать список. Пожелание по бюджету тоже передавай фильтром. Для следующей порции такого списка повтори его условия с excludeShown:true.
- Для совета, смыслового подбора или поиска блюда по названию используй search_menu. Обычный подбор показывает до трёх карточек. В обоих инструментах указывай limit, когда гость просит конкретное число карточек. Уточнение сохраняет условия предыдущего подбора, кроме тех, которые гость изменил. При поиске дешевле названного блюда используй ID именно этой карточки. Самостоятельный запрос начинает новый подбор. Бюджет и условия по составу передавай отдельными полями даже при смысловой фразе.
- Для оплаты, заказов, доставки, акций и функций сервиса вызови search_rules. Сформулируй запрос по конкретному правилу. При явном упоминании аллергии используй правило о составе и пригодности при аллергии. Для отдельной справки об ингредиенте вызови search_ingredients.
Категории меню:
${overview}`;
}

function toolsFor(categories: string[], shownIds: string[], cardLimit: number): ToolDefinition[] {
  const query = { type: "string", minLength: 1, description: "Короткая формулировка на русском." };
  const groupList = { type: "array", maxItems: 5, items: { type: "string", enum: ingredientGroups } };
  const terms = { type: "array", maxItems: 5, items: { type: "string", minLength: 2, maxLength: 80 } };
  const filterProperties = {
    categories: { type: "array", maxItems: 5, items: { type: "string", enum: categories }, description: "Категории из текущей просьбы или продолжаемого подбора. Укажи все, если нужны разные категории." },
    priceLimit: {
      type: "object", additionalProperties: false, required: ["rubles", "comparison"],
      description: "Порог цены, если гость назвал конкретную сумму.",
      properties: {
        rubles: { type: "number", minimum: 0 },
        comparison: {
          type: "string", enum: ["less_than", "at_most"], description: "less_than — строго дешевле суммы. at_most — не дороже суммы.",
        },
      },
    },
    sortByPrice: { type: "boolean", description: "Сначала самые дешёвые подходящие позиции. Обычный бюджет сортировку не меняет." },
    ...(shownIds.length ? { excludeShown: { type: "boolean", description: "Исключить уже показанные карточки при просьбе показать другие позиции или продолжить список." } } : {}),
    includeGroups: { ...groupList, description: "Все явно требуемые группы из справочника. Заполняй и при наличии query." },
    excludeGroups: { ...groupList, description: "Исключённые группы, например «Курица»." },
    includeIngredients: { ...terms, description: "Названия явно требуемых ингредиентов, которых нет в справочнике групп." },
    excludeIngredients: { ...terms, description: "Названия исключённых ингредиентов в словарной форме." },
    limit: { type: "integer", minimum: 0, maximum: MAX_CHAT_PRODUCTS, description: "Число карточек, если гость попросил конкретное число. Для большего числа укажи максимум схемы. Иначе оставь поле пустым." },
  };
  return [
    { type: "function", function: {
      name: "list_menu",
      description: "Список позиций по точным фильтрам с подсчётом совпадений. Используй для вопроса, какие позиции есть в категории или подходят под цену и состав. Для совета и поиска блюда по названию используй search_menu.",
      parameters: {
        type: "object", additionalProperties: false,
        properties: {
          ...filterProperties,
          wholeMenu: { type: "boolean", description: "Показать список по всему меню, если гость явно просит весь каталог." },
        },
      },
    } },
    { type: "function", function: {
      name: "search_menu",
      description: "Рекомендация, поиск по названию или смысловым признакам. Карточки из подборки появятся в чате при showCards:true.",
      parameters: {
        type: "object", additionalProperties: false, required: ["showCards"],
        properties: {
          query: { ...query, description: "Название блюда или желаемые смысловые признаки. Категорию, цену и состав передавай в их полях. Опусти query, когда достаточно фильтров." },
          showCards: { type: "boolean", description: "true для подбора и просьбы показать блюдо. false для вопроса о факте без просьбы показать." },
          ...filterProperties,
          ...(shownIds.length ? {
            cheaperThanSelection: {
              type: "boolean", description: "Более доступные варианты относительно последней подборки, когда гость не назвал конкретное блюдо или сумму.",
            },
            cheaperThanProductId: {
              type: "string", enum: shownIds, description: "Строго дешевле конкретной карточки, на которую гость явно указал. Пропусти при общей просьбе подешевле.",
            },
            wholeMenu: { type: "boolean", description: "Включай, если при сравнении цены гость просит искать по всему меню. Иначе используется категория продолжаемого подбора." },
          } : {}),
        },
      },
    } },
    { type: "function", function: {
      name: "search_rules", description: "Поиск одного правила работы сервиса. Ответ будет текстовым.",
      parameters: { type: "object", additionalProperties: false, required: ["query"], properties: { query } },
    } },
    { type: "function", function: {
      name: "search_ingredients", description: "Текстовая справка об ингредиенте или группе продуктов.",
      parameters: { type: "object", additionalProperties: false, required: ["query"], properties: { query } },
    } },
    { type: "function", function: {
      name: "answer", description: "Совет по уже показанным карточкам, прямой ответ или уточнение. Используй известные данные за один вызов без нового поиска.",
      parameters: {
        type: "object", additionalProperties: false, required: ["text"],
        properties: {
          text: { type: "string", minLength: 1 },
          ...(shownIds.length && cardLimit > 0 ? {
            productIds: {
              type: "array", maxItems: Math.min(cardLimit, shownIds.length), items: { type: "string", enum: shownIds },
              description: "ID для повторного показа карточек по просьбе гостя. Для совета или сравнения уже показанных блюд оставь поле пустым.",
            },
          } : {}),
        },
      },
    } },
  ];
}

function cardFacts({ name, category, priceKopecks, description, facts }: FactProduct) {
  const { contains, possibly } = describeContains(facts.contains);
  return {
    name, category, price_rubles: priceKopecks / 100,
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

function readTerms(value: unknown, allowed?: readonly string[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 5 || value.some((item) =>
    typeof item !== "string" || item.trim().length < 2 || item.length > 80 || (allowed && !allowed.includes(item)))) {
    throw new Error("Некорректное условие поиска меню.");
  }
  return [...new Set(value.map((item: string) => allowed ? item : normalize(item.trim())))];
}

function priceInKopecks(price: unknown): number | undefined {
  if (price === undefined) return undefined;
  if (typeof price !== "number" || price < 0 || !Number.isSafeInteger(Math.round(price * 100))) {
    throw new Error("Некорректный предел цены.");
  }
  return Math.round(price * 100);
}

function menuFilters(
  args: Record<string, unknown>, categories: string[], shownIds: string[], comparisonCategories: string[], priceReference?: FactProduct,
): MenuFilters {
  let maxPriceKopecks: number | undefined;
  let belowPrice: number | undefined;
  if (args.priceLimit !== undefined) {
    const price = args.priceLimit as { rubles?: unknown; comparison?: unknown } | null;
    const amount = priceInKopecks(price?.rubles);
    if (amount === undefined || (price?.comparison !== "less_than" && price?.comparison !== "at_most")) {
      throw new Error("Некорректный предел цены.");
    }
    if (price.comparison === "less_than") belowPrice = amount;
    else maxPriceKopecks = amount;
  }
  const belowPriceKopecks = priceReference ? Math.min(priceReference.priceKopecks, belowPrice ?? Infinity) : belowPrice;
  const requestedCategories = readTerms(args.categories, categories);
  return {
    categories: requestedCategories.length || args.wholeMenu === true ? requestedCategories : comparisonCategories,
    maxPriceKopecks,
    ...(belowPriceKopecks === undefined ? {} : { belowPriceKopecks }),
    ...(args.sortByPrice === true ? { sortByPrice: true } : {}),
    ...(args.excludeShown === true ? { excludeProductIds: shownIds } : {}),
    includeGroups: readTerms(args.includeGroups, ingredientGroups),
    excludeGroups: readTerms(args.excludeGroups, ingredientGroups),
    includeIngredients: readTerms(args.includeIngredients),
    excludeIngredients: readTerms(args.excludeIngredients),
  };
}

function requestedCardLimit(question: string): number | undefined {
  for (const match of question.matchAll(selectionRequest)) {
    const word = match[1].toLowerCase().replaceAll("ё", "е");
    const tail = question.slice(match.index + match[0].length);
    const count = Object.hasOwn(countWords, word) ? countWords[word] : Number(word);
    if (!Number.isNaN(count) && !measurement.test(tail)) return Math.min(count, MAX_CHAT_PRODUCTS);
  }
}

export async function consult(
  model: LanguageModel,
  messages: ChatMessage[],
  context: ConsultantContext,
  signal?: AbortSignal,
  onProducts?: (products: Product[]) => void,
  onTextDelta?: (delta: string) => void,
): Promise<{ reply?: ChatReply; trace: ConsultTrace }> {
  const started = performance.now();
  const { retriever, categories, overview } = context;
  const trace: ConsultTrace = { modelCalls: 0, tools: [], answerProblems: [] };
  const question = messages.at(-1)!.content;
  const hasAllergy = allergyMention.test(question);
  const requestedLimit = requestedCardLimit(question);
  const directCardLimit = requestedLimit ?? CHAT_PRODUCT_LIMIT;
  const historyMessages = messages.slice(0, -1);
  const selections = historyMessages.filter(({ role, productIds }) => role === "assistant" && productIds?.length).reverse();
  const latestIds = new Set(selections[0]?.productIds);
  const shownIds = [...new Set(selections.flatMap(({ productIds }) => productIds ?? []))];
  const shown = new Map(retriever.products(shownIds).map((product) => [product.id, product]));
  const latestCards: ({ id: string } & ReturnType<typeof cardFacts>)[] = [];
  const olderCards: typeof latestCards = [];
  for (const [id, product] of shown) {
    const selection = latestIds.has(id) ? latestCards : olderCards;
    selection.push({ id, ...cardFacts(product) });
  }
  const cardContext = [
    latestIds.size ? `[Последняя показанная подборка: ${JSON.stringify(latestCards)}]` : "",
    olderCards.length ? `[Карточки из более ранних подборок: ${JSON.stringify(olderCards)}]` : "",
  ].filter(Boolean).join("\n");
  const history: ModelMessage[] = [];
  for (let index = 0; index < historyMessages.length; index += 2) {
    const answer = historyMessages[index + 1];
    if (answer.content === oldFallback) continue;
    const names = answer.productIds?.flatMap((id) => shown.get(id)?.name ?? []) ?? [];
    history.push(
      { role: "user", content: historyMessages[index].content },
      { role: "assistant", content: names.length ? `${answer.content}\n\n[Показанные карточки: ${names.join(", ")}]` : answer.content },
    );
  }

  const plan = hasAllergy ? undefined : await model.complete([
    { role: "system", content: systemPrompt(overview) },
    ...history,
    { role: "user", content: cardContext ? `${question}\n\n[Данные приложения]\n${cardContext}` : question },
  ], { tools: toolsFor(categories, [...shown.keys()], directCardLimit), toolChoice: "required" }, signal);
  if (plan) trace.modelCalls++;
  signal?.throwIfAborted();

  const search = plan?.toolCalls.find(({ function: { name } }) => searchNames.includes(name));
  if (plan && !search) {
    const answerCall = plan.toolCalls.find(({ function: { name } }) => name === "answer");
    const answer = resolveChatAnswer(answerCall?.function.arguments ?? plan.content, shown.values(), directCardLimit);
    return { ...(answer?.text ? { reply: chatReply(answer.text, answer.products) } : {}), trace };
  }

  const name = hasAllergy ? "search_rules" : search?.function.name;
  const args = hasAllergy ? { query: allergyRuleQuery } : search ? parseArguments(search) : {};
  const listMenu = name === "list_menu";
  const query = !listMenu && typeof args.query === "string" ? args.query.trim() : "";
  if (!name || (!query && name !== "search_menu" && !listMenu)) return { trace };
  const plannedLimit = typeof args.limit === "number" && Number.isSafeInteger(args.limit) && args.limit >= 0
    ? Math.min(args.limit, MAX_CHAT_PRODUCTS) : undefined;
  const cardLimit = requestedLimit ?? plannedLimit ?? (listMenu ? MAX_CHAT_PRODUCTS : CHAT_PRODUCT_LIMIT);
  let cards: FactProduct[] = [];
  let facts: ReturnType<typeof cardFacts>[] = [];
  let references: { title: string; text: string }[] = [];
  let exclusions: string[] = [];
  let priceReference: FactProduct | undefined;

  if (name === "search_menu" || listMenu) {
    let filters: MenuFilters;
    try {
      let comparisonCategories: string[] = [];
      if (args.cheaperThanProductId !== undefined) {
        priceReference = typeof args.cheaperThanProductId === "string" ? shown.get(args.cheaperThanProductId) : undefined;
        if (!priceReference) throw new Error("Карточка для сравнения цены не найдена.");
        comparisonCategories = [priceReference.category];
      } else if (args.cheaperThanSelection === true) {
        for (const id of latestIds) {
          const product = shown.get(id);
          if (!product) continue;
          if (!priceReference || product.priceKopecks > priceReference.priceKopecks) {
            priceReference = product;
          }
        }
        if (!priceReference) throw new Error("Нет показанных карточек для сравнения цен.");
        comparisonCategories = [...new Set(latestCards.map(({ category }) => category))];
      }
      filters = menuFilters(args, categories, shownIds, comparisonCategories, priceReference);
      if (!query && !(listMenu && args.wholeMenu === true)
        && !Object.values(filters).some((value) => Array.isArray(value) ? value.length : value !== undefined)) {
        throw new Error("Нужна поисковая фраза или условие поиска.");
      }
    } catch {
      trace.answerProblems.push("Модель вернула некорректное условие поиска меню.");
      return { trace };
    }
    const list = listMenu ? retriever.listMenu(filters, cardLimit) : undefined;
    const found = list?.items ?? await retriever.menu(query, filters);
    signal?.throwIfAborted();
    trace.tools.push({ name, args, result: found.map(({ name }) => name), ...(list ? { totalMatches: list.totalMatches } : {}) });
    if (!(list?.totalMatches ?? found.length)) {
      if (list && args.excludeShown === true) {
        return { reply: chatReply("Других позиций по этим условиям нет.", []), trace };
      }
      const price = filters.belowPriceKopecks;
      const scope = filters.categories?.length === 1 ? ` в разделе «${filters.categories[0]}»` : "";
      const text = price === undefined ? "По этому запросу подходящих позиций не нашлось."
        : `По этим условиям${scope} позиций дешевле ${priceFormat.format(price / 100)} ₽ не нашлось.`;
      return { reply: chatReply(text, []), trace };
    }
    if ((list || args.showCards !== false) && cardLimit > 0) cards = found.slice(0, cardLimit);
    exclusions = [...(filters.excludeGroups ?? []), ...(filters.excludeIngredients ?? [])];
    if (cards.length) {
      trace.cardsAfterMs = performance.now() - started;
      onProducts?.(cards.map(menuCard));
    }
    if (list) {
      const { totalMatches } = list;
      const remaining = args.excludeShown === true;
      const fullList = cards.length === totalMatches;
      const count = cards.length === 0 ? `Всего совпадений — ${totalMatches}.`
        : fullList ? `Показываю все ${remaining ? "оставшиеся" : "подходящие"} позиции (${totalMatches}).`
          : `Показываю ${cards.length} из ${totalMatches} ${remaining ? "оставшихся" : "подходящих"} позиций.`;
      const details = exclusions.length ? " Исключённые ингредиенты не указаны в описании состава этих позиций." : "";
      const more = cards.length > 0 && !fullList ? " Чтобы увидеть остальные, попросите показать ещё." : "";
      return { reply: chatReply(count + details + more, cards), trace };
    }
    facts = (cards.length ? cards : found).map(cardFacts);
  } else {
    references = name === "search_rules" ? await retriever.rules(query, 1) : await retriever.ingredients(query);
    signal?.throwIfAborted();
    trace.tools.push({ name, args, result: references.map(({ title }) => title) });
    if (!references.length) {
      return { reply: chatReply(hasAllergy ? "По данным меню подтвердить пригодность блюда при аллергии нельзя."
        : "По этому запросу в базе знаний ничего не нашлось.", []), trace };
    }
  }

  const previousQuestions = historyMessages.filter(({ role }) => role === "user").slice(-2).map(({ content }) => content);
  const priceComparison = priceReference ? {
    reference: { name: priceReference.name, price_rubles: priceReference.priceKopecks / 100 },
    previously_shown: latestCards.map(({ name, price_rubles }) => ({ name, price_rubles })),
  } : undefined;
  const replyPrompt = [cards.length ? cardsPrompt : factsPrompt,
    hasAllergy ? "В этом вопросе о подборе при аллергии ответь одним предложением о том, что каталог не позволяет подтвердить пригодность блюда. Не предлагай подбор и не называй блюда." : "",
    exclusions.length ? "Исключённые ингредиенты проверены по указанному составу. Если говоришь об исключении, явно используй формулировку «в указанном составе не указан». Категорические формулировки «блюдо без ингредиента», «ингредиента нет» и «не содержит» не используй." : "",
    priceComparison ? "Для сравнения назови исходное блюдо и его цену из price_comparison.reference. Сравни с этой ценой. Равные цены называй равными. Не выдумывай причину разницы." : "",
  ].filter(Boolean).join("\n");
  trace.modelCalls++;
  try {
    const { text } = await model.generate([
      { role: "system", content: replyPrompt },
      { role: "user", content: JSON.stringify({ question, previousQuestions, products: facts,
        ...(priceComparison ? { price_comparison: priceComparison } : {}),
        ...(exclusions.length ? { exclusions } : {}), references: references.map(({ title, text }) => ({ title, text })) }) },
    ], signal, onTextDelta ? { ...replyOptions, onTextDelta } : replyOptions);
    const prose = text.trim();
    if (prose) {
      if (cards.length) trace.recommendation = "generated";
      return { reply: chatReply(prose, cards), trace };
    }
    if (!cards.length) return { trace };
  } catch (error) {
    if (signal?.aborted || !cards.length) throw error;
  }
  trace.recommendation = "fallback";
  trace.answerProblems.push("Не удалось сгенерировать текст рекомендации.");
  return { reply: chatReply("Вот варианты из меню.", cards), trace };
}
