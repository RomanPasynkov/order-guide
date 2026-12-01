import { CHAT_PRODUCT_LIMIT } from "../contracts.ts";
import type { ChatBlock, ChatReply, Product } from "../contracts.ts";

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function readBlocks(text: string): unknown[] {
  const json = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1] ?? text;
  try {
    const response = object(JSON.parse(json));
    return Array.isArray(response?.blocks) ? response.blocks : [];
  } catch {
    return [];
  }
}

export function menuCard({ id, name, category, description, priceKopecks, imageUrl }: Product): Product {
  return { id, name, category, description, priceKopecks, imageUrl };
}

export function chatAnswer(text: string, candidates: Iterable<Product>, categories: string[] = []): ChatReply | undefined {
  const cards = new Map([...candidates].map((product) => [product.id, menuCard(product)]));
  const selected = new Set<string>();
  const blocks: ChatBlock[] = [];
  let hasText = false;
  let hasCategories = false;

  for (const value of readBlocks(text)) {
    const block = object(value);
    if (block?.type === "text" && typeof block.text === "string" && block.text.trim()) {
      blocks.push({ type: "text", text: block.text.trim() });
      hasText = true;
    }
    if (block?.type === "categories" && categories.length && !hasCategories) {
      blocks.push({ type: "categories", categories });
      hasCategories = true;
    }
    if (block?.type === "products" && Array.isArray(block.ids) && selected.size < CHAT_PRODUCT_LIMIT) {
      const products: Product[] = [];
      for (const id of block.ids) {
        if (selected.size >= CHAT_PRODUCT_LIMIT) break;
        if (typeof id !== "string" || selected.has(id)) continue;
        const product = cards.get(id);
        if (!product) continue;
        selected.add(id);
        products.push(product);
      }
      if (products.length) blocks.push({ type: "products", products });
    }
  }

  if (!blocks.length) return undefined;
  if (!hasText) blocks.unshift({ type: "text", text: "Вот что нашлось в меню." });
  return { blocks };
}
