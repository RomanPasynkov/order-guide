import { CHAT_PRODUCT_LIMIT } from "../contracts.ts";
import type { ChatMessage } from "../contracts.ts";
import type { SearchContext } from "../knowledge/store.ts";
import type { ModelMessage } from "./chat-completions.ts";

const identity = "Ты консультант учебного сервиса OrderGuide.";
const oldFallback = "В базе знаний пока нет сведений для ответа на этот вопрос.";

const experimentalPrompt = identity + " Отвечай на языке пользователя. "
  + "Используй предоставленные правила и карточки для фактов о сервисе. Используй только относящиеся к вопросу сведения. "
  + "Если точных данных нет, скажи об этом. У тебя нет доступа к отдельным заказам пользователя. Ты не можешь менять корзину. "
  + "Подборка карточек может быть неполной. За полным ассортиментом направляй в раздел «Меню». "
  + "Если в карточке не указан состав, не выводи его из названия и не утверждай отсутствие ингредиента. "
  + "Если используешь правило, упомяни его заголовок. Для сведений из каталога назови блюда.";

export function experimentalMessages(messages: ChatMessage[], context?: SearchContext): ModelMessage[] {
  const rules = context?.rules.map(({ title, text }) => ({ title, text })) ?? [];
  const products = context?.products.map(({ name, category, description, priceKopecks }) => ({
    name, category, description: description || "Состав не указан", priceRubles: priceKopecks / 100,
  })) ?? [];
  const facts = rules.length || products.length
    ? `\n\nНайденные сведения OrderGuide (JSON):\n${JSON.stringify({ rules, products })}`
    : "";
  return [{ role: "system", content: experimentalPrompt + facts }, ...messages];
}

const replyPrompt = `${identity} Отвечай на языке пользователя. Для фактов о меню и сервисе используй только найденные правила и карточки. История помогает понять вопрос. Если сведений не хватает, скажи, каких именно. У тебя нет доступа к отдельным заказам и возможности менять корзину или оформлять заказы.
На общий вопрос «Какие блюда можно заказать?» начни с подсказки из найденного правила, где посмотреть весь ассортимент. Пример: «Весь ассортимент — в разделе „Меню“. Вот несколько вариантов». По ситуации добавь категории или примеры блюд. Рекомендуй по вкусу. Данных о популярности блюд нет.

Верни один JSON-объект с массивом blocks в порядке чтения:
- {"type":"text","text":"Ответ или подводка"} — отвечай естественно, опираясь на источники.
- {"type":"categories"} — список категорий подставит приложение. Используй этот блок вместо перечисления категорий в тексте.
- {"type":"products","ids":["ID из products"]} — добавь карточку каждого найденного блюда, о котором рассказываешь или которое рекомендуешь. Используй до ${CHAT_PRODUCT_LIMIT} ID из текущей выдачи.

Состав и свойства блюда описывай по карточке. Список ингредиентов сам по себе не подтверждает способ приготовления или отсутствие аллергена.`;

export function chatMessages(
  messages: ChatMessage[],
  context: SearchContext | undefined,
  categories: string[],
  retryFormat = false,
): ModelMessage[] {
  const rules = context?.rules.map(({ id, title, text }) => ({ id, title, text })) ?? [];
  const products = context?.products.map(({ id, name, category, description, priceKopecks }) => ({
    id, name, category, description: description || null, priceRubles: priceKopecks / 100,
  })) ?? [];
  const facts = JSON.stringify({ rules, categories, products });
  const reminder = retryFormat
    ? "\nПредыдущий ответ не прошёл проверку формата. Начни с { и верни только JSON с массивом blocks. Для рекомендаций выбери точные ID текущих блюд и помести их в блок products, список названий в text не подходит. Если данных мало, сообщи об этом внутри текстового блока."
    : "";
  const history: ModelMessage[] = [];
  for (let index = 0; index < messages.length - 1; index += 2) {
    const question = messages[index];
    const answer = messages[index + 1];
    if (answer.content === oldFallback) continue;
    history.push(question, {
      role: "assistant",
      content: JSON.stringify({ blocks: [{ type: "text", text: answer.content }] }),
    });
  }
  return [
    { role: "system", content: `${replyPrompt}${reminder}\n\nНайденные сведения (JSON):\n${facts}` },
    ...history,
    messages[messages.length - 1],
  ];
}
