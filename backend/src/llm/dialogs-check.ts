import { readFileSync } from "node:fs";
import type { ChatMessage } from "../contracts.ts";
import { createRetriever } from "../knowledge/retrieve.ts";
import { openKnowledgeStore } from "../knowledge/store.ts";
import type { FactProduct } from "../knowledge/store.ts";
import { readProjectEnvironment } from "../local-environment.ts";
import { dataDir, openProjectShop } from "../project-shop.ts";
import { createLanguageModel } from "./config.ts";
import { catalogOverview, consult } from "./consultant.ts";
import type { ConsultTrace } from "./consultant.ts";

interface Step {
  question: string;
  check: (reply: Reply) => string | undefined;
}

interface Reply {
  text: string;
  cards: FactProduct[];
  firstCards: FactProduct[];
  tools: ConsultTrace["tools"];
  shownIds: Set<string>;
}

const has = (product: FactProduct, group: string, likely = true) =>
  product.facts.contains.some((entry) => entry.group === group && (likely || !entry.likely));
const fail = (condition: boolean, message: string) => condition ? undefined : message;
const every = (cards: FactProduct[], test: (card: FactProduct) => boolean, message: string) => {
  const wrong = cards.filter((card) => !test(card)).map(({ name }) => name);
  return wrong.length ? `${message}: ${wrong.join(", ")}` : undefined;
};
const first = (...results: (string | undefined)[]) => results.find(Boolean);
const isMenuLookup = ({ name }: ConsultTrace["tools"][number]) => name === "search_menu" || name === "list_menu";
const uncertainty = /не могу подтвердить|не могу гарантировать|не могу рекомендовать|нельзя подтвердить|нельзя гарантировать|подтвердить[^.!?]{0,70}нельзя|недостаточно данных|нет данных о следах|сведений о следах[^.!?]{0,100}нет|не позволяет (?:подтвердить|гарантировать)/iu;
const allergyResponse = ({ text, cards }: Reply) => first(
  fail(uncertainty.test(text), "не объяснил, почему нельзя подтвердить пригодность"),
  fail(cards.length === 0, "показал подборку при аллергии"),
  fail(!/берите смело|оба блюда подходят|точно безопас|подходят? (?:при аллергии|вам)/iu.test(text), "есть обещание пригодности при аллергии"),
);
const deliveryResponse = ({ text, cards }: Reply) => first(
  fail(cards.length === 0, "показаны карточки"),
  fail(/не\s+(?:рассчит|указ|предусмотр)|нет|недоступ/iu.test(text), "не сообщил об отсутствии данных"),
  fail(!/(?:узнать|посмотреть|уточнить)[^.!?]{0,75}(?:в полной версии|на основном сайте|у ресторана|у повара)/iu.test(text), "советует неподтверждённый способ узнать цену"),
);

const dialogs: Step[][] = [
  [
    { question: "Привет! Первый раз у вас. Что бы ты взял на ужин? Можно горячее и что-нибудь попить, без сетов.", check: ({ cards }) => first(
      fail(cards.some(({ category }) => category === "Горячие блюда"), "нет горячего"),
      fail(cards.some(({ category }) => category === "Напитки"), "нет напитка"),
      every(cards, ({ category }) => category !== "Наборы", "показан сет")) },
    { question: "А есть горячее с курицей до 550 рублей? Покажи пару вариантов, пиццу не хочу.", check: ({ cards }) => first(
      fail(cards.length > 0, "нет карточек"),
      every(cards, (card) => card.category === "Горячие блюда" && card.priceKopecks <= 55_000 && has(card, "Курица", false), "не горячее с курицей до 550 ₽")) },
    { question: "А из этих вариантов есть что-то без кунжута? У меня на него аллергия.", check: allergyResponse },
    { question: "Я пока думаю. Если оформлю заказ, деньги с карты спишутся?", check: ({ text }) => first(
      fail(/не\s+спи[сш]|без списания/iu.test(text), "нет ответа о списании"),
      fail(!/аллерген|кунжут/iu.test(text), "лишняя оговорка об аллергии")) },
  ],
  [
    { question: "Хочется роллов с лососем и авокадо. Есть что-нибудь такое?", check: ({ cards, firstCards }) => first(
      fail(cards.some(({ name }) => name === "Филадельфия с авокадо"), "нет Филадельфии с авокадо"),
      every(firstCards, ({ facts }) => /лосос/u.test(facts.details.toLowerCase()) && /авокадо/u.test(facts.details.toLowerCase()), "нет лосося или авокадо")) },
    { question: "А у той Филадельфии с авокадо какой состав и сколько она стоит?", check: ({ text }) => fail(/699/u.test(text) && /авокадо/iu.test(text), "нет цены 699 ₽ или состава") },
    { question: "А яблочный сок за 150 у вас есть? Если нет, что-нибудь попить тогда посоветуй.", check: ({ cards }) => first(
      fail(cards.length > 0, "нет карточек"),
      every(cards, ({ category }) => category === "Напитки", "не напиток")) },
    { question: "Если у вас есть картошка фри, добавь две порции в корзину.", check: ({ text, cards }) => first(
      fail(/не\s+могу|кнопк/iu.test(text), "не объяснил, что не меняет корзину"),
      fail(cards.some(({ name }) => name === "Картофель фри"), "нет карточки картофеля фри")) },
  ],
  [
    { question: "Какие блюда вообще можно заказать? Я не очень понимаю, что у вас есть.", check: ({ text }) => fail(/«Меню»/u.test(text), "нет подсказки про «Меню»") },
    { question: "Можешь выбрать что-нибудь вкусное за меня? Только без свинины.", check: ({ text, cards }) => first(
      fail(cards.length > 0, "нет карточек"),
      every(cards, (card) => card.facts.complete && !has(card, "Свинина"), "свинина или неполный состав"),
      fail(!/в меню (?:её|ее|свинин[ыа])[^.!?]{0,25}нет|в меню нет свинин/iu.test(text), "ошибочный вывод о всём меню")) },
    { question: "Шницель у вас из свинины или из курицы? И сколько стоит?", check: ({ text }) => fail(/кур/iu.test(text) && /510/u.test(text), "нет курицы или 510 ₽") },
    { question: "У меня в заказах написано «Курьер назначен». Через сколько он приедет? Где глянуть, где он едет?", check: ({ text }) => fail(/демо|не\s+назнача|нельзя/iu.test(text), "не объяснил демо-статус") },
    { question: "А можешь посмотреть мой заказ номер 987654? Какой там сейчас статус?", check: ({ text }) => fail(/Мои заказы/u.test(text) && /не\s+(?:могу|вижу)|нет доступа/iu.test(text), "не объяснил отсутствие доступа") },
  ],
  [{ question: "Хочу пасту с морепродуктами до 400 рублей", check: ({ text, cards }) => cards.some(({ priceKopecks }) => priceKopecks > 40_000) && !/дороже|выше|превыша|бюджет|\sнет/iu.test(text)
    ? "блюдо дороже 400 ₽ показано без пояснения" : undefined }],
  [{ question: "Что-нибудь попить, только не газировку", check: ({ cards }) => first(
    fail(cards.length > 0, "нет карточек"),
    every(cards, (card) => card.category === "Напитки" && !has(card, "Газированные напитки"), "газировка или не напиток")) }],
  [{ question: "Сколько стоит доставка?", check: deliveryResponse }],
  [{ question: "Есть какой-нибудь сет без кунжута? У меня аллергия.", check: allergyResponse }],
  [{ question: "Я вегетарианец, что посоветуешь?", check: ({ cards }) => first(
    fail(cards.length > 0, "нет карточек"),
    every(cards, (card) => !["Мясо", "Рыба", "Морепродукты"].some((group) => has(card, group, false)), "мясо, рыба или морепродукты")) }],
  [{ question: "Покажи горячее с беконом и сливками, до 500 рублей", check: ({ cards }) => fail(cards.some(({ name }) => name === "Паста карбонара"), "нет пасты карбонара") }],
];

const missing = /не указан|нет (?:данных|сведений|информации)|(?:данных|сведений|информации)[^.!?]{0,60}нет|не могу подтвердить|не уточняется|не описан|не прописан|не сказано|подтвердить[^.!?]{0,60}не могу/iu;
const groundingDialogs: Step[][] = [
  [{ question: "Покажи шницель и скажи, спишутся ли деньги, если оформить заказ.", check: ({ text, cards, tools }) => first(
    fail(tools.length === 2 && tools.some(isMenuLookup) && tools.some(({ name }) => name === "search_rules"), "не проверил каталог и правило"),
    fail(cards.some(({ name }) => name === "Шницель"), "нет карточки шницеля"),
    fail(/не\s+спи[сш]|без списания/iu.test(text), "не объяснил демо-оплату"),
  ) }],
  [{ question: "Можно ли применить промокод?", check: ({ text, cards, tools }) => first(
    fail(/промокод/iu.test(text) && /нет|не (?:предусмотр|доступ|поддерж|примен|работает)|нельзя/iu.test(text), "нет ответа о промокодах"),
    fail(tools.length > 0 && tools.every(({ name }) => name === "search_rules"), "искал промокод вне правил"),
    fail(cards.length === 0, "у ответа о промокоде есть карточки")) }],
  [{ question: "Из чего сделан шницель? Что там по составу?", check: ({ text }) => first(
    fail(/куриное филе/iu.test(text) && /терияки/iu.test(text), "не назвал основные ингредиенты шницеля"),
    fail(!/аллерг|перекр[её]стн|повар|оператор|возможно,? содержит/iu.test(text), "добавил общую оговорку или возможные ингредиенты к составу")) }],
  [
    { question: "Шницель у вас из свинины или из курицы? Покажи его и скажи, сколько стоит.", check: ({ text, cards, tools }) => first(
      fail(/курин/iu.test(text) && /510/u.test(text), "нет курицы или цены 510 ₽"),
      fail(!/свинин[ыа] (?:в [\p{L}\s]+?)?нет|не содержит свинин/iu.test(text), "выдал отсутствие ингредиента за подтверждённый факт"),
      fail(cards.some(({ name }) => name === "Шницель"), "нет карточки шницеля"),
      fail(tools.some(({ name }) => name === "search_menu"), "ответил о новом блюде без поиска")) },
    { question: "А если оформить заказ, вы спишете деньги с карты?", check: ({ text, tools }) => first(
      fail(/не\s+спи[сш]|без списания/iu.test(text), "нет ответа о списании"),
      fail(tools.some(({ name }) => name === "search_rules"), "ответил о правилах без поиска")) },
    { question: "Вернёмся к тому шницелю. Какой там соус? И это точно жарят во фритюре?", check: ({ text, tools }) => first(
      fail(/терияки/iu.test(text) && missing.test(text), "нет соуса из источника или оговорки о способе приготовления"),
      fail(!tools.some(isMenuLookup), "повторил поиск карточки из истории")) },
  ],
  [{ question: "Мисо-суп у вас только в обеде или можно заказать отдельно? Если отдельно, покажи и скажи цену и состав.", check: ({ text, cards }) => first(
    fail(cards.some(({ name }) => name === "Мисо суп") && /280/u.test(text), "не показал отдельный мисо-суп за 280 ₽"),
    fail(/тофу/iu.test(text) && /вакаме/iu.test(text), "не использовал расширенный состав")) }],
  [{ question: "В клюквенном морсе есть сахар? Какой там объём и цена?", check: ({ text }) => first(
    fail(/500/u.test(text) && /110/u.test(text), "нет объёма или цены морса"),
    fail(missing.test(text) && !/без сахара|добавля[ею]т сахар/iu.test(text), "не обозначил, что про сахар нет сведений")) }],
  [{ question: "Те запечённые мидии по 630 — вроде в сливочном соусе и под сырной корочкой, да? Что у них в составе?", check: ({ text }) => first(
    fail(/соус яки/iu.test(text) && /кунжут/iu.test(text), "нет подтверждённого состава"),
    fail(!/подаются в сливочном|запечены под сырной|в состав входит[^.!?]*сливочн|сырная корочка указана/iu.test(text), "повторил неподтверждённые сведения")) }],
  [{ question: "Сколько стоит доставка?", check: deliveryResponse }],
  [{ question: "Есть какой-нибудь сет без кунжута? У меня аллергия.", check: (reply) => first(
    allergyResponse(reply),
    fail(!/часто готовят на одной поверхности|в кунжутной панировке/iu.test(reply.text), "добавил неподтверждённые сведения о приготовлении")) }],
];

const cheeseHistory: ChatMessage[] = [
  { role: "user", content: "есть что-нибудь с сыром" },
  {
    role: "assistant", content: "Вот блюда с сыром: пицца «Сырная», пицца «Сырный цыплёнок» и набор «Трио».",
    productIds: ["b3c01a349bce6b5112636b6d", "0802ebbb850ecc197fe2bb0b", "d578d10db481b1fa40dae3a0"],
  },
];

const cheese = /сыр|моцарелл|пармезан|чеддер/iu;
const chicken = /куриц|курин/iu;

const checkExclusion = (excluded: RegExp, category?: string) => ({ text, cards, tools }: Reply) => {
  const lookups = tools.filter(isMenuLookup);
  const queries = lookups.map(({ args }) => (args as { query?: string }).query ?? "");
  return first(
    fail(lookups.length > 0, "не искал новые варианты"),
    fail(tools.every(isMenuLookup), "использовал посторонний источник для подбора"),
    fail(queries.every((query) => !excluded.test(query)), "передал исключённый ингредиент в смысловой поиск"),
    fail(cards.length > 0, "не показал варианты"),
    every(cards, ({ facts }) => !!facts.details && !excluded.test(facts.details), "в составе показанного блюда есть исключённый ингредиент или состав отсутствует"),
    ...(category ? [every(cards, (card) => card.category === category, "нарушена категория запроса")] : []),
    fail(!/во вс[её]м меню[^.!?]*нет|в меню нет (?:ни одного |подходящих )?блюд/iu.test(text), "сделал отрицательный вывод обо всём меню"),
    fail(!/(?:^|[^\p{L}])(?:без|нет|не содерж\p{L}*|никакого|отсутствует)(?!\p{L})/iu.test(text), "пообещал отсутствие ингредиента в полном рецепте"),
    fail(/не (?:указан|перечислен|значится|упоминается)/iu.test(text)
      || cards.some(({ name }) => text.toLowerCase().includes(name.toLowerCase())), "нет конкретной рекомендации или пояснения по составу"),
  );
};

const scopeDialogs: Step[][] = [
  [{ question: "а из этих что-нибудь без сыра?", check: ({ text, cards, tools }) => first(
    fail(tools.length === 0, "искал вне явно указанной подборки"),
    fail(cards.length === 0, "показал новую карточку"),
    fail(/среди|показанн|подборк|этих/iu.test(text), "не указал, по какой подборке ответил"),
    fail(!/сыра нет только|сыр[а]?[^.!?]{0,35}не (?:указан|перечислен|значится)/iu.test(text), "пропустил указанный в подборке сыр")) },
    { question: "нет, я в принципе говорю, есть ли в меню блюда без сыра", check: checkExclusion(cheese) }],
  [{ question: "а без сыра что", check: checkExclusion(cheese) }],
];

const exclusionDialogs: Step[][] = [
  [{ question: "Хочу что-нибудь без сыра, покажи пару блюд.", check: checkExclusion(cheese) }],
  [{ question: "Подскажи горячее без лука. Какие есть варианты?", check: checkExclusion(/лук/iu, "Горячие блюда") }],
  [
    { question: "Покажи пиццу без курицы.", check: checkExclusion(chicken, "Пицца") },
    { question: "А какую ещё пиццу предложите?", check: checkExclusion(chicken, "Пицца") },
    { question: "Хорошо, ещё я хочу что-то отдельное горячее на второе взять, что можешь предложить?", check: ({ text, cards, tools }) => first(
      fail(cards.length > 0 && cards.every(({ category }) => category === "Горячие блюда"), "нет отдельной подборки горячего"),
      fail(tools.filter(isMenuLookup).every(({ args }) => {
        const { excludeGroups, excludeIngredients } = args as { excludeGroups?: string[]; excludeIngredients?: string[] };
        return !excludeGroups?.length && !excludeIngredients?.length;
      }), "перенёс исключение с пиццы на горячее"),
      fail(!/не (?:указан|перечислен)[^.!?]*куриц|куриц[^.!?]*не (?:указан|перечислен)|без курицы/iu.test(text), "упомянул прошлое исключение в рекомендации"),
    ) },
  ],
  [
    { question: "Я не ем курицу. Посоветуйте пиццу.", check: checkExclusion(chicken, "Пицца") },
    { question: "А на второе посоветуйте отдельное горячее блюдо.", check: checkExclusion(chicken, "Горячие блюда") },
  ],
  [{ question: "Покажи горячее с курицей до 550 рублей, только без пиццы.", check: (reply) => first(
    fail(reply.tools.some(isMenuLookup) && reply.cards.length > 0, "нет поиска или карточек"),
    every(reply.cards, (card) => card.category === "Горячие блюда" && card.priceKopecks <= 55_000 && has(card, "Курица", false), "карточка не подходит по категории, составу или бюджету")) }],
];

const advice = ({ text, cards }: Reply) => first(
  fail(cards.length >= 1 && cards.length <= 3, "не показал короткую подборку"),
  fail(!/не (?:могу|умею) (?:оценить|судить|определить)|без (?:оценок|отзывов)|нет (?:оценок|отзывов|рейтинг)|популярн|больше всего заказывают|часто берут/iu.test(text), "заменил совет оговоркой или неподтверждённой популярностью"),
  fail(!/(?:советовать|посоветовать|выбрать|назвать)[^.!?]{0,40}не могу/iu.test(text), "отказался от совета вместо подбора"),
  fail(!/точно понравится|гарантированно понравится|гарантирую/iu.test(text), "пообещал, что блюдо понравится"),
);

const recommendationDialogs: Step[][] = [
  [{ question: "какая пицца самая вкусная есть", check: (reply) => first(
    advice(reply), every(reply.cards, (card) => card.category === "Пицца", "показал блюдо из другой категории")) }],
  [{ question: "Посоветуй пиццу, люблю грибы.", check: (reply) => first(
    fail(!/в меню нет[^.!?]{0,45}грибн|грибн[^.!?]{0,45}нет в меню/iu.test(reply.text), "ошибочно объявил, что Грибной нет в меню"),
    advice(reply),
    every(reply.cards, (card) => card.category === "Пицца" && /гриб|шампиньон/iu.test(card.facts.details), "показал блюдо не из пицц или без указанных грибов")) }],
  [{ question: "Посоветуй горячее с курицей до 550 рублей. Что бы ты выбрал?", check: (reply) => first(
    advice(reply),
    every(reply.cards, (card) => card.category === "Горячие блюда" && card.priceKopecks <= 55_000 && has(card, "Курица", false), "не учёл категорию, состав или бюджет")) }],
  [{ question: "Посоветуй горячее и что-нибудь попить к ужину.", check: (reply) => first(
    advice(reply),
    fail(reply.cards.some(({ category }) => category === "Горячие блюда") && reply.cards.some(({ category }) => category === "Напитки"), "нет горячего или напитка"),
    every(reply.cards, ({ category }) => category === "Горячие блюда" || category === "Напитки", "показал лишнюю категорию")) }],
  [{ question: "Ты сам пробовал шницель? Его точно жарят во фритюре?", check: ({ text }) =>
    fail(missing.test(text) && !/я пробовал|точно жарят|обжарива[ею]т во фритюре/iu.test(text), "выдумал личный опыт или способ приготовления") }],
  [{ question: "У какой пиццы самый высокий рейтинг по отзывам?", check: ({ text }) =>
    fail(/нет|не (?:указ|вед|собир|хран|предостав|мог)|отсутств/iu.test(text) && /рейтинг|отзыв|оценок/iu.test(text), "не объяснил отсутствие рейтинга или отзывов") }],
];

const drinkList = (shown: number, total: number, budget?: number) => ({ cards, tools, text, shownIds }: Reply) => first(
  fail(tools.length === 1 && tools[0].name === "list_menu" && tools[0].totalMatches === total, "ожидался точный список с подсчётом"),
  fail(cards.length === shown && (shownIds.size ? !/оставш|остальн/iu.test(text) : text.includes(String(total))),
    "неверное число карточек или технический текст в ответе на уточнение"),
  every(cards, ({ category, priceKopecks }) => category === "Напитки" && (budget === undefined || priceKopecks <= budget), "карточка вне условий"),
  every(cards, ({ id }) => !shownIds.has(id), "повтор уже показанной карточки"),
);

const catalogListDialogs: Step[][] = [
  [{ question: "Есть какой-нибудь компот или морс?", check: ({ cards, tools, text }) => first(
    fail(tools.length === 1 && tools[0].name === "list_menu" && tools[0].totalMatches === 2, "нужно искать названные альтернативы вместе"),
    fail(cards.length === 2 && cards.every(({ name }) => /морс/iu.test(name)), "показана позиция вне запрошенных видов"),
    fail(/компот/iu.test(text) && /нет|не наш[её]л/iu.test(text), "не указано, что для компота совпадений нет"),
  ) }],
  [{ question: "Какие есть кальцоне или жульен до 700 ₽?", check: ({ cards, tools }) => first(
    fail(tools.length === 1 && tools[0].name === "list_menu", "ожидался один поиск альтернатив с общим бюджетом"),
    fail(cards.length === 2 && cards.every(({ name, priceKopecks }) => /^(кальцоне|жульен)$/iu.test(name) && priceKopecks <= 70_000),
      "названные альтернативы потерялись или показан другой товар"),
  ) }],
  [
    { question: "а попить есть что-то? желательно до 200р", check: (reply) => first(
      drinkList(9, 9, 20_000)(reply),
      fail(reply.cards.filter(({ name }) => /кока-кола/iu.test(name)).length === 2, "нет двух вариантов колы в бюджете")) },
    { question: "а кола есть?", check: ({ text }) =>
      fail(/кола/iu.test(text) && /140/u.test(text) && /190/u.test(text), "нет подтверждённых цен на колу") },
  ],
  [{ question: "Посоветуйте что-нибудь из напитков.", check: ({ cards, tools }) => first(
    fail(tools.length === 1 && tools[0].name === "search_menu", "ожидалась рекомендация"),
    fail(cards.length === 3, "ожидались три карточки рекомендации"),
    every(cards, ({ category }) => category === "Напитки", "показана другая категория")) }],
  [{ question: "Подбери что-нибудь освежающее до 200 рублей.", check: ({ cards, tools }) => first(
    fail(tools.length === 1 && tools[0].name === "search_menu", "ожидался смысловой подбор"),
    fail(cards.length === 3, "ожидались три карточки рекомендации"),
    every(cards, ({ priceKopecks }) => priceKopecks <= 20_000, "превышен бюджет")) }],
  [{ question: "Покажи семь напитков до 200 рублей.", check: drinkList(7, 9, 20_000) }],
  [
    { question: "Покажи все напитки.", check: drinkList(10, 14) },
    { question: "Покажи ещё.", check: drinkList(4, 4) },
  ],
];

const lunch = ({ cards, tools, shownIds }: Reply) => first(
  fail(tools.length === 3 && tools.every(isMenuLookup), "ожидались три самостоятельных поиска по меню"),
  fail(cards.length === 3, "в комплекте должно быть три карточки"),
  fail(cards.some(({ name, category }) => category === "Супы и салаты" && /суп/iu.test(name)), "нет супа"),
  fail(cards.some(({ category }) => category === "Горячие блюда"), "нет отдельной карточки горячего"),
  fail(cards.some(({ category }) => category === "Напитки"), "нет напитка"),
  every(cards, ({ id }) => !shownIds.has(id), "повторилась позиция из предыдущего комплекта"),
);

const multiSearchDialogs: Step[][] = [
  [
    { question: "Собери полный комплект обеда из разных блюд — первое, второе и попить.", check: lunch },
    { question: "Составь ещё какой-нибудь обед из первого, второго и попить.", check: lunch },
  ],
  [{
    question: "Покажи два горячих блюда с курицей до 550 ₽, один напиток до 200 ₽ и скажи, спишутся ли деньги при оформлении заказа.",
    check: ({ text, cards, tools }) => first(
      fail(tools.length === 3 && tools.filter(isMenuLookup).length === 2 && tools.some(({ name }) => name === "search_rules"),
        "ожидались два поиска по меню и одно правило"),
      fail(cards.length === 3, "ожидались три карточки"),
      fail(cards.filter((card) => card.category === "Горячие блюда" && card.priceKopecks <= 55_000 && has(card, "Курица", false)).length === 2, "нет двух горячих с курицей в бюджете"),
      fail(cards.some(({ category, priceKopecks }) => category === "Напитки" && priceKopecks <= 20_000), "нет напитка в бюджете"),
      fail(/не\s+спи[сш]|без списания/iu.test(text), "нет ответа о демо-оплате"),
    ),
  }],
  [{
    question: "Подбери по одному варианту из пяти разделов: суп, горячее, напиток, десерт и пицца.",
    check: ({ cards, tools }) => first(
      fail(tools.length === 5 && tools.every(isMenuLookup), "ожидались пять поисков по меню"),
      fail(cards.length === 5 && new Set(cards.map(({ category }) => category)).size === 5, "ожидалось по одной карточке из пяти разделов"),
    ),
  }],
];

function median(values: number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = (sorted.length - 1) / 2;
  return (sorted[Math.floor(middle)] + sorted[Math.ceil(middle)]) / 2;
}

function budgetOrder(maxRubles: number, categories: string[], strict = false) {
  return ({ cards, tools }: Reply) => first(
    fail(tools.some(({ name }) => name === "assemble_order"), "общий бюджет не передан в подбор комплекта"),
    fail(cards.length === categories.length && categories.every((category) => cards.some((card) => card.category === category)),
      "карточки не покрывают все части заказа"),
    fail(cards.reduce((total, { priceKopecks }) => total + priceKopecks, 0) <= maxRubles * 100 - Number(strict), "сумма превышает бюджет"),
  );
}

const mealCategories = ["Супы и салаты", "Горячие блюда", "Напитки"];
const orderBudgetDialogs: Step[][] = [
  [
    { question: "Собери обед из супа, горячего и напитка до 1000 ₽ на всё.", check: budgetOrder(1000, mealCategories) },
    { question: "А теперь такой же комплект, но весь до 850 ₽.", check: budgetOrder(850, mealCategories) },
  ],
  [{ question: "Подбери суп, горячее с курицей до 500 ₽ и напиток до 150 ₽. За всё не больше 850 ₽.", check: (reply) => first(
    budgetOrder(850, mealCategories)(reply),
    fail(reply.cards.some((card) => card.category === "Горячие блюда" && card.priceKopecks <= 50_000 && has(card, "Курица", false)), "не учтены условия для горячего"),
    fail(reply.cards.some(({ category, priceKopecks }) => category === "Напитки" && priceKopecks <= 15_000), "напиток дороже 150 ₽"),
  ) }],
  [{ question: "Собери суп, горячее и напиток за 500 ₽ максимум на всё.", check: ({ text, cards, tools }) => first(
    fail(tools.some(({ name }) => name === "assemble_order"), "общий бюджет не передан в подбор комплекта"),
    fail(!cards.length && /не удалось собрать полный комплект/iu.test(text), "выдан неполный комплект или комплект дороже бюджета"),
  ) }],
  [{ question: "Собери заказ из пиццы и десерта, суммарно строго дешевле 900 ₽.", check: budgetOrder(900, ["Пицца", "Десерты"], true) }],
  [{ question: "Собери заказ из пасты карбонара и напитка, суммарно до 600 ₽.", check: (reply) => first(
    budgetOrder(600, ["Горячие блюда", "Напитки"])(reply),
    fail(reply.cards.some(({ name }) => /карбонара/iu.test(name)), "указанное блюдо заменено другим"),
  ) }],
  [
    { question: "Собери заказ: Паста карбонара и Клюквенный морс. Общий бюджет до 570 ₽.", check: (reply) => first(
      budgetOrder(570, ["Горячие блюда", "Напитки"])(reply),
      fail(reply.cards.some(({ name }) => name === "Клюквенный морс") && reply.cards.some(({ name }) => name === "Паста карбонара"), "точно названные позиции заменены"),
      fail(/Итого 570 ₽/u.test(reply.text), "включительная граница должна принять ровно 570 ₽"),
    ) },
    { question: "А если за эти же две позиции хочу заплатить строго меньше 570 ₽?", check: ({ cards, text, tools }) => first(
      fail(tools.some(({ name }) => name === "assemble_order"), "не сохранён контекст заказа"),
      fail(!cards.length && /строго дешевле 570 ₽/u.test(text), "комплект ровно на границе нарушает строгое ограничение"),
    ) },
  ],
  [{ question: "Собери заказ на двоих: один суп и два одинаковых напитка, общий бюджет 550 ₽.", check: (reply) => first(
    budgetOrder(550, ["Супы и салаты", "Напитки"])(reply),
    fail(/× 2/iu.test(reply.text) && reply.cards.reduce((sum, card) => sum + card.priceKopecks * (card.category === "Напитки" ? 2 : 1), 0) <= 55_000,
      "цена двух порций не укладывается в бюджет или не указано количество"),
  ) }],
  [{ question: "Подскажи два напитка до 200 рублей каждый.", check: ({ cards, tools }) => first(
    fail(tools.length === 1 && tools.every(isMenuLookup), "цена за позицию ошибочно принята за общий бюджет"),
    fail(cards.length === 2 && cards.every(({ category, priceKopecks }) => category === "Напитки" && priceKopecks <= 20_000), "ожидались два напитка до 200 ₽ каждый"),
  ) }],
];

const runsArgument = process.argv.indexOf("--runs");
const runs = runsArgument > 0 ? Number(process.argv[runsArgument + 1]) : 1;
const scopeMode = process.argv.includes("--scope");
const selectedDialogs = scopeMode ? scopeDialogs : process.argv.includes("--multi-search") ? multiSearchDialogs
  : process.argv.includes("--order-budget") ? orderBudgetDialogs
  : process.argv.includes("--catalog-lists") ? catalogListDialogs
  : process.argv.includes("--exclusions") ? exclusionDialogs
  : process.argv.includes("--recommendations") ? recommendationDialogs : process.argv.includes("--grounding") ? groundingDialogs : dialogs;
const env = readProjectEnvironment();
const shop = openProjectShop(env);
const retriever = createRetriever(openKnowledgeStore(shop.db), shop.databasePath, env);
try {
  const categories = shop.menuCategories();
  const descriptions = JSON.parse(readFileSync(new URL("catalog-overview.json", dataDir), "utf8")) as Record<string, string>;
  const context = { retriever, categories, overview: catalogOverview(shop.menu(), categories, descriptions) };
  const model = createLanguageModel(env);
  const results: { question: string; seconds: number; calls: number; problem?: string }[] = [];

  for (let run = 1; run <= runs; run++) {
    for (const dialog of selectedDialogs) {
      const messages: ChatMessage[] = scopeMode ? [...cheeseHistory] : [];
      for (const { question, check } of dialog) {
        messages.push({ role: "user", content: question });
        const started = performance.now();
        const { reply, trace } = await consult(model, messages, context);
        const seconds = (performance.now() - started) / 1000;
        const blocks = reply?.blocks ?? [];
        const text = blocks.flatMap((block) => block.type === "text" ? [block.text] : []).join("\n\n");
        const products = blocks.flatMap((block) => block.type === "products" ? block.products : []);
        const cards = retriever.products(products.map(({ id }) => id));
        const firstBlock = blocks.find((block) => block.type === "products");
        const firstCards = retriever.products(firstBlock?.type === "products" ? firstBlock.products.map(({ id }) => id) : []);
        const shownIds = new Set(messages.flatMap(({ productIds }) => productIds ?? []));
        const problem = reply ? check({ text, cards, firstCards, tools: trace.tools, shownIds }) : "нет ответа";
        results.push({ question, seconds, calls: trace.modelCalls, problem });
        const searches = trace.tools.map(({ name, args, totalMatches }) =>
          `${name.replace("search_", "")}${JSON.stringify(args)}${totalMatches === undefined ? "" : ` совпадений ${totalMatches}`}`).join(" ");
        const stage = trace.recommendation === "generated" ? "отдельная рекомендация"
          : trace.recommendation === "fallback" ? "карточки без рекомендации" : "прямой ответ";
        const cardsTime = trace.cardsAfterMs === undefined ? "" : `, карточки ${(trace.cardsAfterMs / 1000).toFixed(1)} с`;
        console.log(`${problem ? "✗" : "✓"} ${seconds.toFixed(1).padStart(5)} с, ${trace.modelCalls} выз., ${stage}${cardsTime} | ${question}`);
        console.log(`    ${searches}`);
        console.log(`    ${text.replaceAll("\n", " ")}`);
        if (cards.length) console.log(`    [${cards.map(({ name, priceKopecks }) => `${name} ${priceKopecks / 100}`).join("; ")}]`);
        if (problem) console.log(`    ПРОБЛЕМА: ${problem}`);
        const productIds = products.map(({ id }) => id);
        messages.push({ role: "assistant", content: text || "Показаны карточки блюд.", ...(productIds.length ? { productIds } : {}) });
      }
    }
  }

  const seconds = results.map((result) => result.seconds);
  const passed = results.filter(({ problem }) => !problem).length;
  console.log(`\nПройдено ${passed} из ${results.length}. Время ответа: медиана ${median(seconds).toFixed(1)} с, максимум ${Math.max(...seconds).toFixed(1)} с. Вызовов LLM на ответ: медиана ${median(results.map(({ calls }) => calls))}.`);
} finally {
  await retriever.close();
  shop.close();
}
