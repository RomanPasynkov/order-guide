import { CHAT_PRODUCT_LIMIT, MAX_CHAT_LOOKUPS, MAX_CHAT_PRODUCTS } from "../contracts.ts";
import type { ChatMessage, ChatReply, Product } from "../contracts.ts";
import { describeContains, loadGlossary, normalize } from "../knowledge/ingredients.ts";
import type { Retriever } from "../knowledge/retrieve.ts";
import type { FactProduct, MenuFilters } from "../knowledge/store.ts";
import { dataDir } from "../project-shop.ts";
import { chatReply, menuCard, resolveChatAnswer } from "./chat-answer.ts";
import type { GenerationOptions, LanguageModel, ModelMessage, ToolCall, ToolDefinition } from "./chat-completions.ts";
import { selectOrder } from "./order-selection.ts";

const replyOptions: GenerationOptions = { temperature: 0.2, maxTokens: 320, enableThinking: false };
const ingredientGroups = loadGlossary(dataDir).groups.map(({ title }) => title);
const searchNames = ["list_menu", "search_menu", "search_rules", "search_ingredients"];
const allergyMention = /(?:^|[^\p{L}])аллерг\p{L}*/iu;
const allergyRuleQuery = "сведения о составе блюд и пригодность при аллергии";
const menuOverviewQuestion = /^(?:а\s+)?(?:что(?:\s+ещ[её])?|какие\s+(?:ещ[её]\s+)?блюда)\s+(?:(?:у вас\s+)?есть\s+(?:у вас\s+)?(?:ещ[её]\s+)?)?в\s+(?:(?:вашем|этом)\s+)?меню(?:\s+ещ[её])?[?!.]*$/iu;
const moreCategoryQuestion = /^(?:а\s+)?(?:(?:какие|есть|покажи(?:те)?|предложи(?:те)?)\s+)?ещ[её]\s+(.+?)(?:\s+(?:можете предложить|посоветуете))?[?!.]*$/iu;
const unsupportedExclusionClaim = /(?:^|[^\p{L}])(?:без|нет|никакого|никаких|никакой|отсутств\p{L}*|не\s+(?:содерж\p{L}*|вход\p{L}*|добав\p{L}*|использ\p{L}*))(?!\p{L})/iu;
const explicitExclusion = /(?:^|[^\p{L}])(?:без|кроме|исключ\p{L}*|не|нельзя)(?!\p{L})/iu;
const generalDietRestriction = /(?:^|[^\p{L}])(?:не\s+(?:ем|едим|переношу|переносим)|(?:мне|нам)\s+нельзя|аллерг\p{L}*)(?!\p{L})/iu;
const wholeOrderScope = /(?:^|[^\p{L}])(?:(?:вс[её]м|весь)\s+заказ\p{L}*|(?:все|всех|всем)\s+блюд\p{L}*)(?!\p{L})/iu;
const priceFormat = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 });
const factsPrompt = `Ты внимательный официант OrderGuide. Пиши на языке гостя, коротко и естественно.
Для совета сразу назови один-два варианта и по одному подтверждённому факту, который помогает выбрать. Карточки появляются отдельно. Если гость просит только показать несколько блюд, достаточно одной короткой реплики к карточкам. Полный состав перечисляй только по просьбе. Для прямого вопроса ответь только по подтверждённым сведениям. Упоминай только блюда из переданной выдачи, сохраняй их названия, цены и ингредиенты. Выдача — часть меню. Не говори, сколько блюд или видов есть во всём меню. Для конкретного блюда проверь его название. Не додумывай рейтинг, популярность, способ приготовления, вкус и свойства.
При исключении ингредиента описывай только указанный состав. Не обещай, что ингредиента нет в полном рецепте. Для вопроса об аллергии сообщи, что данных об отсутствии следов недостаточно, и воздержись от рекомендаций. При пустом или нерелевантном результате скажи, чего в нём не было, без вывода обо всём меню.
Для вопроса о сервисе используй переданное правило. Если правило не было найдено в этом запросе, предложи спросить о работе сервиса отдельным сообщением. Не отправляй гостя к официанту, на ресепшен или во внешнюю поддержку. Предыдущие вопросы помогают понять уточнение, но не подтверждают факты. Верни только текст для гостя.`;
const cardReplyRules = `Карточки уже видны. Это подборка. Если гость просит показать варианты, дай одну реплику до 10 слов об их общем признаке, например «Вот несколько вариантов в вашем бюджете». Перечисление названий, цен и составов оставь карточкам. Для совета сразу назови один-два варианта и по одному факту из карточки. При субъективном выборе предложи блюдо без оговорок об оценке вкуса. До двух предложений, до 22 слов. Подробности давай по просьбе.`;
const cardsPrompt = `Ты официант OrderGuide. Отвечай на языке гостя по переданной выдаче. Сохраняй точные названия, состав и цены. Не додумывай свойства, оценки и причины.
${cardReplyRules}`;
const recommendationPrompt = `Ты доброжелательный консультант ресторана OrderGuide. Отвечай на языке гостя, обращайся на «вы». Говори живо и предлагай блюдо от своего лица. Можешь образно описывать ингредиенты, указанные в карточке. Сохраняй точные названия, цены и ингредиенты каждого блюда. Утверждения об остроте, форме, размере, толщине, количестве ингредиентов, способе приготовления и оценках допустимы только по данным карточки.
${cardReplyRules}
В рекомендации переходи сразу к блюду. Заверши ответ на детали, которая помогает выбрать. Обещания и призывы к заказу опускай.`;
const countWords: Record<string, number> = {
  ноль: 0, один: 1, одну: 1, одно: 1, два: 2, две: 2, двух: 2, пару: 2,
  три: 3, трех: 3, четыре: 4, четырех: 4, пять: 5, пяти: 5,
  шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10,
};
const selectionRequest = /(?:^|[^\p{L}\p{N}])(?:покажи|подскажи|подбери|посоветуй|предложи|дай|выбери|перечисли|назови|давай|можно|хочу)(?:те)?\s+(?:мне\s+)?(?:(?:ещ[её]|до|хотя бы|не больше|ровно|только)\s+|топ[-\s]+)*(\d+|\p{L}+)(?![\p{L}\p{N}])/giu;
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
  return `Ты консультант OrderGuide. Для простого запроса выбери один инструмент. Если в сообщении есть самостоятельные части, верни до ${MAX_CHAT_LOOKUPS} вызовов в одном плане.
- Вызывай assemble_order только когда гость указал общий денежный предел на комплект. Сумму передай из запроса или текущего уточняемого заказа. Для комплекта без явно заданной общей суммы делай обычные поиски по отдельным частям. Указывай priceLimit только у той части, для которой назван отдельный порог. При уточнении общей суммы сохрани части и их условия.
- Разделяй поиск по результату, который нужен гостю. Для конкретного комплекта сделай по одному поиску на каждую нужную часть в порядке запроса и дай ей название section. Для взаимозаменяемых вариантов с общими условиями делай один поиск. Разные условия для разных групп и отдельный вопрос о сервисе требуют отдельных поисков. Общие условия передавай в каждый связанный поиск, частные — в свою часть.
- Передавай в excludeGroups или excludeIngredients только группы или ингредиенты, которые гость явно просит исключить. Сохраняй уровень конкретности каждого исключения. Сохраняй условие для уточнения того же блюда или поиска другой позиции на его место. Если гость добавляет отдельное блюдо к заказу, учитывай его собственные условия и явно общие ограничения на весь заказ или питание гостя. Слово «ещё» само по себе может означать и новый компонент, и замену.
- Для каждой части передавай только категории, которые соответствуют её роли в заказе и разрешены гостем. Если гость исключил раздел меню, убери его из categories. Используй excludeGroups и excludeIngredients для состава. Формулируй query только о том, что нужно найти. Когда достаточно категории и фильтров, оставь query пустым.
- Если гость указал количество для части запроса, передай именно это число в limit её вызова. Для одной позиции комплекта используй limit:1. Для выбора из вариантов дай несколько подходящих. Сервисный вопрос и вопрос о фактах могут дать часть ответа без карточек.
- Когда гость просит ещё варианты для той же подборки, выполни новый search_menu с её предметом, условиями и excludeShown:true. Если гость продолжает явно запрошенный полный список, выполни новый list_menu с его фильтрами и excludeShown:true. Вопрос про меню в целом начинает широкий подбор: вызови search_menu с wholeMenu:true и без категорий, названий и других условий из предыдущей реплики. Для общего обзора достаточно нескольких карточек из разных разделов.
- Сначала определи, к каким карточкам относится уточнение. «Из этих», «из предложенного» и «из всего» без явного упоминания меню относятся к последней показанной подборке. Если гость просит из неё по одному варианту на каждую категорию без дополнительных фильтров, используй pick_from_selection. Категории определяются карточками этой подборки. Для других вопросов по показанным блюдам используй answer, если данных хватает. Более ранние карточки используй при явной ссылке.
- В answer отвечай коротко и по существу. При сравнении цены назови только блюда, цены и разницу. При субъективном выборе сразу предложи блюдо с причиной из карточки, без оговорок об оценке вкуса. Не приписывай блюдам неподтверждённых свойств и превосходства. Если прямо спросили о рейтинге или отзывах, сообщи, что известно. Отсутствие ингредиента в описании не подтверждает его отсутствие в рецепте.
- Если гость называет варианты и хочет посмотреть, что из них есть или подходит, сделай один вызов list_menu с массивом nameTerms для всех альтернатив с общими условиями. Названия передавай в словарной форме. Для явно запрошенного списка раздела без названных видов используй list_menu с категорией. Пожелание по бюджету передавай фильтром.
- Для совета по смысловым признакам, поиска похожих блюд или вопроса о конкретном свойстве блюда используй search_menu. Если весь запрос состоит из одной подборки, по умолчанию покажи до трёх карточек. Уточнение сохраняет условия предыдущего подбора, кроме тех, которые гость изменил. При поиске дешевле названного блюда используй ID именно этой карточки. Самостоятельный запрос начинает новый подбор. Бюджет и условия по составу передавай отдельными полями даже при смысловой фразе.
- Для оплаты, заказов, доставки, акций и функций сервиса вызови search_rules. Сформулируй запрос по конкретному правилу. При явном упоминании аллергии используй правило о составе и пригодности при аллергии. Для отдельной справки об ингредиенте вызови search_ingredients.
Категории меню:
${overview}`;
}

function toolsFor(categories: string[], shownIds: string[], latestIds: string[], cardLimit: number): ToolDefinition[] {
  const query = { type: "string", minLength: 1, description: "Короткая формулировка на русском." };
  const groupList = { type: "array", maxItems: 5, items: { type: "string", enum: ingredientGroups } };
  const terms = { type: "array", maxItems: 5, items: { type: "string", minLength: 2, maxLength: 80 } };
  const priceLimit = {
    type: "object", additionalProperties: false, required: ["rubles", "comparison"],
    properties: {
      rubles: { type: "number", minimum: 0 },
      comparison: {
        type: "string", enum: ["less_than", "at_most"], description: "at_most — до суммы включительно, не дороже, максимум. less_than — строго дешевле или меньше суммы.",
      },
    },
  };
  const menuConditions = {
    categories: { type: "array", maxItems: 5, items: { type: "string", enum: categories }, description: "Подходящие категории для этой части подбора. Для общей выдачи можешь указать несколько категорий." },
    nameTerms: { ...terms, description: "Явно названные виды или названия позиций в словарной форме. Совпадение по любой фразе в названии. Категории, свойства, вкус и ингредиенты задавай в других полях." },
    priceLimit: { ...priceLimit, description: "Порог цены одной позиции, если гость явно назвал эту сумму." },
    sortByPrice: { type: "boolean", description: "Сначала самые дешёвые подходящие позиции. Обычный бюджет сортировку не меняет." },
    ...(shownIds.length ? { excludeShown: { type: "boolean", description: "Убрать из нового поиска ID уже показанных позиций, когда гость хочет посмотреть другие." } } : {}),
    includeGroups: { ...groupList, description: "Все явно требуемые группы из справочника. Заполняй и при наличии query." },
    excludeGroups: { ...groupList, description: "Группы продуктов, которые гость просит исключить в этой части запроса или во всём заказе." },
    includeIngredients: { ...terms, description: "Названия явно требуемых ингредиентов, которых нет в справочнике групп." },
    excludeIngredients: { ...terms, description: "Ингредиенты в словарной форме, которые гость просит исключить в этой части запроса или во всём заказе." },
    section: { type: "string", maxLength: 80, description: "Короткое название части запроса при составном подборе." },
  };
  const filterProperties = {
    ...menuConditions,
    limit: { type: "integer", minimum: 0, maximum: MAX_CHAT_PRODUCTS, description: "Сколько карточек нужно гостю именно для этого результата. Явно запрошенное число укажи точно. Для одной готовой позиции используй 1. Для вариантов на выбор можно больше." },
  };
  return [
    { type: "function", function: {
      name: "assemble_order",
      description: "Подобрать один комплект в пределах общей суммы, явно названной гостем. Без указанной общей суммы используй отдельные поиски.",
      parameters: {
        type: "object", additionalProperties: false, required: ["totalBudget", "parts"],
        properties: {
          totalBudget: {
            type: "object", additionalProperties: false, required: ["rubles"],
            description: "Ограничение на сумму всех позиций с учётом количества. Верхняя граница включена по умолчанию.",
            properties: {
              rubles: priceLimit.properties.rubles,
              strict: { type: "boolean", description: "Передавай true только при явной просьбе потратить строго меньше суммы. Для «до», «не дороже» и «максимум» пропусти поле." },
              sourceText: { ...query, description: "Дословный фрагмент реплики гостя с общей суммой. Особенно важен, когда сумма написана словами." },
            },
          },
          parts: {
            type: "array", minItems: 1, maxItems: MAX_CHAT_LOOKUPS,
            items: {
              type: "object", additionalProperties: false, required: ["section"],
              properties: {
                ...menuConditions,
                section: { ...menuConditions.section, description: "Название части без количества и цены." },
                query: { ...query, description: "Точное название выбранного блюда или описание этой части, если категория и фильтры недостаточны." },
                quantity: { type: "integer", minimum: 1, maximum: MAX_CHAT_PRODUCTS, description: "Число порций одной позиции. По умолчанию одна. Разные позиции запиши отдельными частями." },
              },
            },
          },
        },
      },
    } },
    ...(latestIds.length ? [{ type: "function", function: {
      name: "pick_from_selection",
      description: "Выбрать по одной карточке из каждой категории последней показанной подборки без нового поиска и дополнительных фильтров.",
      parameters: {
        type: "object", additionalProperties: false, required: ["productIds"],
        properties: {
          productIds: { type: "array", items: { type: "string", enum: latestIds }, description: "По одному ID из каждой представленной категории." },
        },
      },
    } } satisfies ToolDefinition] : []),
    { type: "function", function: {
      name: "list_menu",
      description: "Точный список с подсчётом совпадений. Для наличия конкретных видов или названий всегда передавай nameTerms. Используй один вызов для альтернатив с общими условиями.",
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
          wholeMenu: { type: "boolean", description: "Поиск по всему меню. Пропусти categories, когда гость хочет общий обзор без отдельного раздела." },
          ...(shownIds.length ? {
            cheaperThanSelection: {
              type: "boolean", description: "Более доступные варианты относительно последней подборки, когда гость не назвал конкретное блюдо или сумму.",
            },
            cheaperThanProductId: {
              type: "string", enum: shownIds, description: "Строго дешевле конкретной карточки, на которую гость явно указал. Пропусти при общей просьбе подешевле.",
            },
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

function readPriceLimit(value: unknown): { amount: number; strict: boolean } {
  const price = value as { rubles?: unknown; comparison?: unknown } | null | undefined;
  const amount = priceInKopecks(price?.rubles);
  if (amount === undefined || (price?.comparison !== "less_than" && price?.comparison !== "at_most")) {
    throw new Error("Некорректный предел цены.");
  }
  return { amount, strict: price.comparison === "less_than" };
}

function menuFilters(
  args: Record<string, unknown>, categories: string[], shownIds: string[], comparisonCategories: string[], priceReference?: FactProduct,
): MenuFilters {
  let maxPriceKopecks: number | undefined;
  let belowPrice: number | undefined;
  if (args.priceLimit !== undefined) {
    const { amount, strict } = readPriceLimit(args.priceLimit);
    if (strict) belowPrice = amount;
    else maxPriceKopecks = amount;
  }
  const belowPriceKopecks = priceReference ? Math.min(priceReference.priceKopecks, belowPrice ?? Infinity) : belowPrice;
  const requestedCategories = readTerms(args.categories, categories);
  const nameTerms = readTerms(args.nameTerms);
  return {
    categories: requestedCategories.length || args.wholeMenu === true ? requestedCategories : comparisonCategories,
    ...(nameTerms.length ? { nameTerms } : {}),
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

function menuQuery(args: Record<string, unknown>): string {
  const query = typeof args.query === "string" ? args.query.trim() : "";
  const hasExclusions = [args.excludeGroups, args.excludeIngredients].some((terms) => Array.isArray(terms) && terms.length);
  if (!hasExclusions) return query;
  return query.replace(/(?:^|\s+)(?:без|кроме)\s+[\p{L}-]+(?:\s+[\p{L}-]+){0,3}?(?=\s+(?:с|со|на|под|до|но|плюс)\s+|[,;.!?]|$)/giu, "")
    .replace(/^[,;\s]+|[,;\s]+$/gu, "");
}

function withoutUnqualifiedExclusions(text: string): string {
  return text.trim().split(/(?<=[.!?])\s+|\n+/u)
    .filter((sentence) => !unsupportedExclusionClaim.test(sentence)).join(" ");
}

function explicitAvailabilityAlternatives(question: string): string[] {
  const terms = question.trim().match(/^(?:а\s+)?(?:у вас\s+)?есть(?:\s+ли)?\s+(?:у вас\s+)?(?:(?:какой|какая|какое|какие)-(?:нибудь|то)\s+)?([\p{L}-]+(?:\s+или\s+[\p{L}-]+){1,4})[?!.]*$/iu)?.[1];
  return terms ? [...new Set(normalize(terms).split(/\s+или\s+/u))] : [];
}

async function assembleOrder(
  args: Record<string, unknown>, context: ConsultantContext, shownIds: string[], signal?: AbortSignal,
): Promise<{ reply: ChatReply; products: FactProduct[]; problem?: string }> {
  const { retriever, categories } = context;
  let amount: number | undefined;
  const budget = args.totalBudget as { rubles?: unknown; strict?: unknown } | null | undefined;
  try {
    amount = priceInKopecks(budget?.rubles);
    if (amount === undefined || (budget?.strict !== undefined && typeof budget.strict !== "boolean")) throw new Error();
  } catch {
    return { reply: chatReply("Уточните общий бюджет заказа.", []), products: [], problem: "Некорректный общий бюджет." };
  }

  let parts: { section: string; query: string; quantity: number; filters: MenuFilters }[];
  try {
    if (!Array.isArray(args.parts) || !args.parts.length || args.parts.length > MAX_CHAT_LOOKUPS) throw new Error();
    parts = args.parts.map((part: unknown) => {
      if (!part || typeof part !== "object" || Array.isArray(part)) throw new Error();
      const input = part as Record<string, unknown>;
      const section = typeof input.section === "string" ? input.section.trim().slice(0, 80) : "";
      const query = menuQuery(input);
      const quantity = input.quantity ?? 1;
      const filters = menuFilters(input, categories, shownIds, []);
      if (!section || (!query && !filters.categories?.length && !filters.nameTerms?.length && !filters.includeGroups?.length && !filters.includeIngredients?.length)
        || typeof quantity !== "number" || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > MAX_CHAT_PRODUCTS) throw new Error();
      return { section, query, quantity, filters };
    });
  } catch {
    return { reply: chatReply("Уточните, какие блюда или категории включить в заказ.", []), products: [], problem: "Некорректные части заказа." };
  }

  const strict = budget?.strict === true;
  const maxPriceKopecks = amount - Number(strict);
  const candidateParts = await Promise.all(parts.map(async (part) => ({
    ...part,
    candidates: part.query ? await retriever.menu(part.query, part.filters) : retriever.listMenu(part.filters, MAX_CHAT_PRODUCTS).items,
  })));
  signal?.throwIfAborted();
  const missing = candidateParts.filter(({ candidates }) => !candidates.length).map(({ section }) => section);
  if (missing.length) {
    return { reply: chatReply(`Для полного комплекта по вашим условиям не удалось подобрать: ${missing.join(", ")}.`, []), products: [] };
  }

  let order = selectOrder(candidateParts, maxPriceKopecks);
  if (!order || order.priceKopecks > maxPriceKopecks) {
    await Promise.all(candidateParts.map(async (part) => {
      const filters = { ...part.filters, sortByPrice: true };
      const cheaper = part.query ? (await retriever.menu(part.query, filters)).sort((left, right) => right.score - left.score)
        : retriever.listMenu(filters, MAX_CHAT_PRODUCTS).items;
      const ids = new Set(part.candidates.map(({ id }) => id));
      part.candidates.push(...cheaper.filter(({ id }) => !ids.has(id)));
    }));
    signal?.throwIfAborted();
    order = selectOrder(candidateParts, maxPriceKopecks);
  }

  const rubles = (price: number) => `${priceFormat.format(price / 100)} ₽`;
  if (!order || order.priceKopecks > maxPriceKopecks) {
    const limit = `${strict ? "строго дешевле" : "не дороже"} ${rubles(amount)}`;
    const nearest = order ? ` Самый доступный из найденных полных комплектов стоит ${rubles(order.priceKopecks)}.` : "";
    return { reply: chatReply(`По вашим условиям не удалось собрать полный комплект ${limit}.${nearest}`, []), products: [] };
  }

  const lines = parts.map(({ section, quantity }, index) => {
    const product = order.products[index];
    const portionCount = quantity === 1 ? "" : ` × ${quantity}`;
    const label = normalize(section) === normalize(product.name) ? product.name : `${section} — ${product.name}`;
    return `- ${label}${portionCount} — ${rubles(product.priceKopecks * quantity)}`;
  });
  const hasExclusions = parts.some(({ filters }) => filters.excludeGroups?.length || filters.excludeIngredients?.length);
  const caveat = hasExclusions ? "\n\nИсключения проверены по указанному в меню составу." : "";
  return { reply: chatReply(`${lines.join("\n")}\n\n**Итого ${rubles(order.priceKopecks)}.**${caveat}`, order.products), products: order.products };
}

interface PlannedSearch {
  name: string;
  args: Record<string, unknown>;
  query: string;
  section: string;
}

function hasBudgetSource(value: unknown, messages: ChatMessage[]): boolean {
  const budget = value as { rubles?: unknown; sourceText?: unknown } | null | undefined;
  if (typeof budget?.rubles !== "number") return false;
  const questions = messages.filter(({ role }) => role === "user").map(({ content }) => normalize(content));
  const amount = budget.rubles;
  const numbers = questions.flatMap((question) => question.match(/(?<![\p{L}\p{N}])\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d{1,2})?/gu) ?? []);
  if (numbers.some((number) => Number(number.replace(/\s/gu, "").replace(",", ".")) === amount)) return true;
  const quote = typeof budget.sourceText === "string" ? normalize(budget.sourceText.trim()) : "";
  return !!quote && !/\d/u.test(quote) && /тысяч|сот|рубл|копе|hundred|thousand|rou?bles?|₽/iu.test(quote)
    && questions.some((question) => question.includes(quote));
}

function plannedSearches(calls: ToolCall[], discardLocalExclusions: boolean): PlannedSearch[] {
  const searches: PlannedSearch[] = [];
  const seen = new Set<string>();
  for (const call of calls) {
    const { name } = call.function;
    if (!searchNames.includes(name)) continue;
    const args = parseArguments(call);
    const query = name === "search_menu" ? menuQuery(args)
      : name !== "list_menu" && typeof args.query === "string" ? args.query.trim() : "";
    if (name === "search_menu" && typeof args.query === "string") args.query = query;
    if (discardLocalExclusions) {
      delete args.excludeGroups;
      delete args.excludeIngredients;
    }
    const filters = Object.entries(args).filter(([key]) => !["query", "section", "limit"].includes(key))
      .sort(([left], [right]) => left.localeCompare(right));
    const key = JSON.stringify([name, normalize(query), filters]);
    if (seen.has(key)) continue;
    seen.add(key);
    const section = (typeof args.section === "string" ? args.section.trim().slice(0, 80) : "")
      || query || (Array.isArray(args.categories) ? args.categories.join(", ") : "") || "Меню";
    searches.push({ name, args, query, section });
    if (searches.length === MAX_CHAT_LOOKUPS) break;
  }
  return searches;
}

type Reference = { title: string; text: string };
type PartPriceLimit = { up_to_rubles?: number; below_rubles?: number };

type Lookup =
  | { references: Reference[] }
  | {
    found: FactProduct[];
    limit: number;
    showCards: boolean;
    totalMatches?: number;
    missingNames?: string;
    byName?: boolean;
    recoveredNameTerms?: string[];
    exclusions: string[];
    priceLimit?: PartPriceLimit;
    priceReference?: FactProduct;
    emptyText: string;
  };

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
  const wantsMenuOverview = menuOverviewQuestion.test(question.trim());
  const askedCategory = question.trim().match(moreCategoryQuestion)?.[1];
  const moreCategory = askedCategory && categories.find((category) => normalize(category) === normalize(askedCategory));
  const requestedLimit = requestedCardLimit(question);
  const directCardLimit = requestedLimit ?? CHAT_PRODUCT_LIMIT;
  const historyMessages = messages.slice(0, -1);
  const discardLocalExclusions = /(?:^|[^\p{L}])отдельн\p{L}*/iu.test(question) && !explicitExclusion.test(question)
    && !historyMessages.some(({ role, content }) => role === "user" && (generalDietRestriction.test(content)
      || content.split(/[,.;!?]/u).some((clause) => wholeOrderScope.test(clause) && explicitExclusion.test(clause))));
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
  ], { tools: toolsFor(categories, [...shown.keys()], latestCards.map(({ id }) => id), directCardLimit), toolChoice: "required" }, signal);
  if (plan) trace.modelCalls++;
  signal?.throwIfAborted();

  const calls = plan?.toolCalls ?? [];
  const assembly = calls.find(({ function: { name } }) => name === "assemble_order");
  const assemblyArgs = assembly ? parseArguments(assembly) : undefined;
  if (!wantsMenuOverview && !moreCategory && assembly && assemblyArgs
    && hasBudgetSource(assemblyArgs.totalBudget, discardLocalExclusions ? messages.slice(-1) : messages)) {
    const { reply, products, problem } = await assembleOrder(assemblyArgs, context, shownIds, signal);
    trace.tools.push({ name: assembly.function.name, args: assemblyArgs, result: products.map(({ name }) => name) });
    if (problem) trace.answerProblems.push(problem);
    if (products.length) {
      trace.cardsAfterMs = performance.now() - started;
      onProducts?.(products.map(menuCard));
    }
    return { reply, trace };
  }

  const pick = plan?.toolCalls.find(({ function: { name } }) => name === "pick_from_selection");
  if (!wantsMenuOverview && !moreCategory && pick && latestCards.length) {
    const candidates = latestCards.flatMap(({ id }) => shown.get(id) ?? []);
    const preferred = resolveChatAnswer(pick.function.arguments, candidates, candidates.length)?.products ?? [];
    const byCategory = new Map<string, FactProduct>();
    for (const product of candidates) {
      if (!byCategory.has(product.category)) byCategory.set(product.category, product);
    }
    const preferredCategories = new Set<string>();
    for (const product of preferred) {
      if (preferredCategories.has(product.category)) continue;
      preferredCategories.add(product.category);
      byCategory.set(product.category, product);
    }
    const products = [...byCategory.values()];
    trace.tools.push({ name: pick.function.name, args: parseArguments(pick), result: products.map(({ name }) => name) });
    return { reply: chatReply("Вот по одному варианту из каждой категории предыдущей подборки.", products), trace };
  }

  const unpricedParts = Array.isArray(assemblyArgs?.parts) ? (assemblyArgs.parts as unknown[]).flatMap((part, index): ToolCall[] => {
    if (!part || typeof part !== "object" || Array.isArray(part)) return [];
    const input = part as Record<string, unknown>;
    return [{ id: `unpriced-part-${index}`, type: "function", function: {
      name: "search_menu", arguments: JSON.stringify({ ...input, limit: input.quantity ?? 1, showCards: true }),
    } }];
  }) : [];
  let searches = hasAllergy
    ? [{ name: "search_rules", args: { query: allergyRuleQuery }, query: allergyRuleQuery, section: "Аллергия" }]
    : wantsMenuOverview ? [{ name: "search_menu", query: "", section: "Меню", args: {
      showCards: true, wholeMenu: true, excludeShown: /ещ[её]/iu.test(question),
    } }] : plannedSearches([...unpricedParts, ...calls], discardLocalExclusions);
  if (!hasAllergy && moreCategory) {
    const planned = searches.find(({ name }) => name === "list_menu" || name === "search_menu");
    searches = [{
      name: planned?.name ?? "search_menu", query: planned?.query ?? moreCategory, section: moreCategory,
      args: { ...planned?.args, categories: [moreCategory], showCards: true, excludeShown: true },
    }];
  }
  if (!searches.length) {
    const answerCall = plan?.toolCalls.find(({ function: { name } }) => name === "answer");
    const answer = resolveChatAnswer(answerCall?.function.arguments ?? plan?.content ?? "", shown.values(), directCardLimit);
    return { ...(answer?.text ? { reply: chatReply(answer.text, answer.products) } : {}), trace };
  }

  const multiple = searches.length > 1;
  async function lookup({ name, args, query }: PlannedSearch): Promise<Lookup | undefined> {
    let listMenu = name === "list_menu";
    if (name !== "search_menu" && !listMenu) {
      if (!query) return undefined;
      const references = name === "search_rules" ? await retriever.rules(query, 1) : await retriever.ingredients(query);
      return { references: references.map(({ title, text }) => ({ title, text })) };
    }

    const plannedLimit = typeof args.limit === "number" && Number.isSafeInteger(args.limit) && args.limit >= 0
      ? Math.min(args.limit, MAX_CHAT_PRODUCTS) : undefined;
    const limit = multiple
      ? Math.max(1, Math.min(plannedLimit ?? 1, CHAT_PRODUCT_LIMIT))
      : requestedLimit ?? plannedLimit ?? (listMenu ? MAX_CHAT_PRODUCTS : CHAT_PRODUCT_LIMIT);
    let filters: MenuFilters;
    let priceReference: FactProduct | undefined;
    try {
      let comparisonCategories: string[] = [];
      if (args.cheaperThanProductId !== undefined) {
        priceReference = typeof args.cheaperThanProductId === "string" ? shown.get(args.cheaperThanProductId) : undefined;
        if (!priceReference) throw new Error("Карточка для сравнения цены не найдена.");
        comparisonCategories = [priceReference.category];
      } else if (args.cheaperThanSelection === true) {
        for (const id of latestIds) {
          const product = shown.get(id);
          if (product && (!priceReference || product.priceKopecks > priceReference.priceKopecks)) {
            priceReference = product;
          }
        }
        if (!priceReference) throw new Error("Нет показанных карточек для сравнения цен.");
        comparisonCategories = [...new Set(latestCards.map(({ category }) => category))];
      }
      filters = menuFilters(args, categories, shownIds, comparisonCategories, priceReference);
      if (!listMenu && args.wholeMenu === true && !filters.categories?.length && !priceReference) {
        filters = { ...filters, categories };
      }
      if (!query && args.wholeMenu !== true
        && !Object.values(filters).some((value) => Array.isArray(value) ? value.length : value !== undefined)) {
        throw new Error("Нужна поисковая фраза или условие поиска.");
      }
    } catch {
      trace.answerProblems.push("Модель вернула некорректное условие поиска меню.");
      return undefined;
    }

    let recoveredNameTerms: string[] | undefined;
    if (!multiple && !filters.nameTerms?.length && !priceReference) {
      const alternatives = explicitAvailabilityAlternatives(question);
      if (alternatives.length) {
        const namedFilters = { ...filters, nameTerms: alternatives };
        if (retriever.listMenu(namedFilters, 0).totalMatches) {
          filters = namedFilters;
          listMenu = true;
          recoveredNameTerms = alternatives;
        }
      }
    }
    // Fetch enough candidates to replace cards that overlap with an earlier part.
    const list = listMenu ? retriever.listMenu(filters, multiple ? MAX_CHAT_PRODUCTS : limit) : undefined;
    const found = list?.items ?? await retriever.menu(query, filters);
    const names = filters.nameTerms ?? [];
    const missing = list && args.excludeShown !== true ? names.filter((term) => !list.totalMatches
      || (names.length > 1 && !retriever.listMenu({ ...filters, nameTerms: [term] }, 0).totalMatches)) : [];
    const missingNames = missing.length ? `По заданным условиям совпадений для ${missing.map((term) => `«${term}»`).join(", ")} нет.` : undefined;
    const price = filters.belowPriceKopecks;
    const scope = filters.categories?.length === 1 ? ` в разделе «${filters.categories[0]}»` : "";
    const emptyText = args.excludeShown === true && price === undefined ? "Других вариантов по этим условиям не нашлось."
      : missingNames ?? (price === undefined ? "По этому запросу подходящих позиций не нашлось."
        : `По этим условиям${scope} позиций дешевле ${priceFormat.format(price / 100)} ₽ не нашлось.`);
    const priceLimit = price === undefined && filters.maxPriceKopecks === undefined ? undefined : {
      ...(filters.maxPriceKopecks === undefined ? {} : { up_to_rubles: filters.maxPriceKopecks / 100 }),
      ...(price === undefined ? {} : { below_rubles: price / 100 }),
    };
    return {
      found, limit, showCards: listMenu || args.showCards !== false, totalMatches: list?.totalMatches,
      byName: names.length > 0, missingNames, recoveredNameTerms,
      exclusions: [...(filters.excludeGroups ?? []), ...(filters.excludeIngredients ?? [])],
      priceLimit, priceReference, emptyText,
    };
  }

  const outcomes = await Promise.allSettled(searches.map(lookup));
  signal?.throwIfAborted();
  if (!outcomes.some((outcome) => outcome.status === "fulfilled" && outcome.value)) {
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    if (failed) throw failed.reason;
    return { trace };
  }

  const cards: FactProduct[] = [];
  const displayed = new Set<string>();
  function priceComparison(reference?: FactProduct) {
    if (!reference) return undefined;
    return {
      reference: { name: reference.name, price_rubles: reference.priceKopecks / 100 },
      previously_shown: latestCards.map(({ name, price_rubles }) => ({ name, price_rubles })),
    };
  }

  const parts = outcomes.map<{
    section: string;
    products: ReturnType<typeof cardFacts>[];
    references: Reference[];
    note?: string;
    listText?: string;
    exclusions?: string[];
    priceLimit?: PartPriceLimit;
    comparison?: ReturnType<typeof priceComparison>;
  }>((outcome, index) => {
    const { name, args, section } = searches[index];
    const available = { section, products: [], references: [] };
    if (outcome.status === "rejected" || !outcome.value) {
      if (outcome.status === "rejected") trace.answerProblems.push(`Не удалось выполнить поиск в части «${section}».`);
      return { ...available, note: "Эту часть запроса не удалось проверить." };
    }
    const result = outcome.value;
    if ("references" in result) {
      trace.tools.push({ name, args, result: result.references.map(({ title }) => title) });
      return { ...available, references: result.references, ...(result.references.length ? {} : {
        note: hasAllergy ? "По данным меню подтвердить пригодность блюда при аллергии нельзя."
          : "По этому запросу в базе знаний ничего не нашлось.",
      }) };
    }

    const { found, limit, showCards, totalMatches, byName, missingNames, recoveredNameTerms, exclusions } = result;
    trace.tools.push({
      name: recoveredNameTerms ? "list_menu" : name,
      args: recoveredNameTerms ? { ...args, nameTerms: recoveredNameTerms } : args,
      result: found.map(({ name }) => name), ...(totalMatches === undefined ? {} : { totalMatches }),
    });
    if (!(totalMatches ?? found.length)) return { ...available, note: result.emptyText };
    const selected = showCards ? found.filter(({ id }) => !displayed.has(id)).slice(0, limit) : [];
    for (const card of selected) {
      displayed.add(card.id);
      cards.push(card);
    }
    let listText: string | undefined;
    if (totalMatches !== undefined) {
      const fullList = selected.length === totalMatches;
      const count = byName && fullList && selected.length <= CHAT_PRODUCT_LIMIT
        ? `Есть ${selected.map(({ name, priceKopecks }) => `«${name}» за ${priceFormat.format(priceKopecks / 100)} ₽`).join(", ")}.`
        : selected.length === 0 ? `Всего совпадений — ${totalMatches}.`
        : args.excludeShown === true ? selected.length === 1 ? "Вот ещё один вариант." : "Вот ещё несколько вариантов."
          : fullList ? `Показываю все подходящие позиции (${totalMatches}).`
            : `Показываю ${selected.length} из ${totalMatches} подходящих позиций.`;
      listText = count + (missingNames ? ` ${missingNames}` : "");
    }
    const facts = multiple && showCards ? selected : selected.length ? selected : found;
    return {
      ...available, products: facts.map(cardFacts), listText, exclusions,
      priceLimit: result.priceLimit,
      comparison: priceComparison(result.priceReference),
      ...(multiple && showCards && !selected.length ? { note: "Подходящие позиции уже показаны в другой части ответа." } : {}),
    };
  });

  if (cards.length) {
    trace.cardsAfterMs = performance.now() - started;
    onProducts?.(cards.map(menuCard));
  }
  const first = parts[0];
  const hasExclusions = parts.some(({ exclusions }) => exclusions?.length);
  const directText = first.listText ?? first.note;
  if (!multiple && directText && !hasExclusions) return { reply: chatReply(directText, cards), trace };
  if (multiple && !hasExclusions && parts.every(({ listText, note, references }) => (listText || note) && !references.length)) {
    const text = parts.map(({ section, listText, note }) => `${section} — ${note ?? listText}`).join("\n");
    return { reply: chatReply(text, cards), trace };
  }
  const previousQuestions = wantsMenuOverview ? [] : historyMessages.filter(({ role }) => role === "user").slice(-2).map(({ content }) => content);
  const menuPrompt = first.comparison ? cardsPrompt : recommendationPrompt;
  const replyPrompt = [cards.length && !multiple ? menuPrompt : factsPrompt,
    wantsMenuOverview ? "Гость спрашивает о меню в целом. Коротко предложи несколько примеров из показанных разделов. Обзор без условий по бюджету." : "",
    searches.some(({ args }) => args.excludeShown === true) ? "Предложи найденные варианты. Обходись без формулировок про остаток списка и страницы выдачи." : "",
    multiple ? "Ответь коротко по каждой части в sections. Представленные позиции уже прошли фильтры своей части. Поле price_limit относится только к этой части. Для готового комплекта назови выбранные позиции с ценой из карточек. Для точного списка используй list_summary. Если в части есть note, объясни его. Для исключений говори только об указанном составе." : "",
    hasAllergy ? "В этом вопросе о подборе при аллергии ответь одним предложением о том, что каталог не позволяет подтвердить пригодность блюда. Не предлагай подбор и не называй блюда." : "",
    "Ограничения по составу бери только из поля exclusions у соответствующей части выдачи. При отсутствии exclusions предложи блюдо без упоминания прошлых исключений.",
    hasExclusions ? "Начни с конкретного блюда из карточек и объясни выбор по его описанию. Про исключённый ингредиент сообщай только, что он не указан в описании состава. Назови сам ингредиент. Формулировки «блюдо без ингредиента», «ингредиента нет» и «не содержит» недопустимы." : "",
    parts.some(({ comparison }) => comparison) ? "Для сравнения назови исходное блюдо и его цену из price_comparison.reference. Сравни с этой ценой. Равные цены называй равными. Не выдумывай причину разницы." : "",
  ].filter(Boolean).join("\n");
  const replyData = multiple ? {
    sections: parts.map(({ section, products, references, comparison, exclusions, priceLimit, listText, note }) => ({
      section, products, references, price_comparison: comparison, price_limit: priceLimit, exclusions, list_summary: listText, note,
    })),
  } : {
    products: first.products, references: first.references, price_comparison: first.comparison,
    ...(first.exclusions?.length ? { exclusions: first.exclusions, list_summary: first.listText } : {}),
  };
  trace.modelCalls++;
  try {
    const verifyExclusion = !multiple && hasExclusions && cards.length > 0;
    const input: ModelMessage[] = [
      { role: "system", content: replyPrompt },
      { role: "user", content: JSON.stringify({ question, previousQuestions, ...replyData }) },
    ];
    let { text } = await model.generate(input, signal, onTextDelta && !verifyExclusion ? { ...replyOptions, onTextDelta } : replyOptions);
    const positiveDraft = verifyExclusion ? withoutUnqualifiedExclusions(text) : "";
    if (verifyExclusion && unsupportedExclusionClaim.test(text)) {
      trace.modelCalls++;
      ({ text } = await model.generate([
        { role: "system", content: "Выбери одно блюдо из карточек. Коротко назови блюдо и одну привлекательную деталь из его состава. После этого скажи, что исключённый ингредиент не указан в описании блюда. Опирайся на поля products и exclusions. Не утверждай, что ингредиента нет в полном рецепте." },
        { role: "user", content: JSON.stringify(replyData) },
      ], signal, replyOptions));
    }
    const prose = verifyExclusion && unsupportedExclusionClaim.test(text)
      ? positiveDraft || withoutUnqualifiedExclusions(text)
      : text.trim();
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
  const fallback = multiple ? parts.map(({ section, note, listText, products, references }) =>
    `${section} — ${note ?? listText ?? (references.length ? references.map(({ text }) => text).join(" ") : products.map(({ name }) => name).join(", "))}`
  ).join("\n") : "Вот варианты из меню.";
  return { reply: chatReply(fallback, cards), trace };
}
