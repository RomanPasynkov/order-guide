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

export function chatAnswer(text: string, candidates: Iterable<Product>, cardLimit = CHAT_PRODUCT_LIMIT): ChatReply | undefined {
  const answer = readAnswer(text);
  if (typeof answer?.text !== "string" || !answer.text.trim()) return undefined;
  const blocks: ChatBlock[] = [{ type: "text", text: answer.text.trim() }];
  if (!Array.isArray(answer.productIds)) return { blocks };

  const cards = new Map([...candidates].map((product) => [product.id, product]));
  const products: Product[] = [];
  for (const id of new Set<unknown>(answer.productIds)) {
    if (products.length >= cardLimit) break;
    if (typeof id !== "string") continue;
    const product = cards.get(id);
    if (product) products.push(menuCard(product));
  }
  if (products.length) blocks.push({ type: "products", products });
  return { blocks };
}
