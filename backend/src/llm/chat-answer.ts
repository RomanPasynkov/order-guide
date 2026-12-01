import { CHAT_PRODUCT_LIMIT } from "../contracts.ts";
import type { ChatBlock, ChatReply, Product } from "../contracts.ts";

function readAnswer(text: string): { text?: unknown; productIds?: unknown } | undefined {
  const json = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? text;
  try {
    const answer: unknown = JSON.parse(json);
    if (answer && typeof answer === "object" && !Array.isArray(answer)) return answer;
  } catch {
    return undefined;
  }
}

export function menuCard({ id, name, category, description, priceKopecks, imageUrl }: Product): Product {
  return { id, name, category, description, priceKopecks, imageUrl };
}

export function resolveChatAnswer<T extends Product>(
  raw: string, candidates: Iterable<T>, cardLimit = CHAT_PRODUCT_LIMIT,
): { text: string; products: T[] } | undefined {
  const answer = readAnswer(raw);
  if (!answer) return undefined;
  const text = typeof answer.text === "string" ? answer.text.trim() : "";
  const ids = Array.isArray(answer.productIds) ? answer.productIds : [];
  const cards = new Map([...candidates].map((product) => [product.id, product]));
  const products: T[] = [];
  for (const id of new Set<unknown>(ids)) {
    if (products.length >= cardLimit) break;
    if (typeof id !== "string") continue;
    const product = cards.get(id);
    if (product) products.push(product);
  }
  if (text || products.length) return { text, products };
}

export function chatReply(text: string, products: Product[]): ChatReply {
  const blocks: ChatBlock[] = [{ type: "text", text }];
  if (products.length) blocks.push({ type: "products", products: products.map(menuCard) });
  return { blocks };
}
