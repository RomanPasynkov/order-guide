import type { ChatMessage } from "../contracts.ts";
import type { SearchContext } from "../knowledge/store.ts";
import type { ModelMessage } from "./chat-completions.ts";

const identity = "Ты консультант учебного сервиса OrderGuide.";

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
