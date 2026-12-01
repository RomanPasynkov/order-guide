import { CHAT_PRODUCT_LIMIT } from "../contracts.ts";
import type { ChatBlock, ChatReply, Product } from "../contracts.ts";
import type { SearchContext } from "../knowledge/store.ts";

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

function menuCard({ id, name, category, description, priceKopecks, imageUrl }: Product): Product {
  return { id, name, category, description, priceKopecks, imageUrl };
}

export function chatAnswer(text: string, context?: SearchContext, categories: string[] = []): ChatReply | undefined {
  const candidates = new Map(context?.products.map((product) => [product.id, menuCard(product)]));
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
        const product = candidates.get(id);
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

function normalizeProductName(name: string): string {
  return name.trim().normalize("NFC").toLowerCase().replaceAll("ё", "е");
}

function phrase(text: string): string {
  return ` ${normalizeProductName(text).replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
}

export function attachNamedProduct(answer: ChatReply, question: string, context?: SearchContext): ChatReply {
  if (!answer.blocks.every((block) => block.type === "text") || !context?.products.length) return answer;
  const asked = phrase(question);
  const answered = phrase(answer.blocks.map(({ text }) => text).join(" "));
  const matches = context.products.filter(({ name }) => {
    const title = phrase(name);
    return title.length > 2 && asked.includes(title) && answered.includes(title);
  });
  if (matches.length !== 1) return answer;
  return { blocks: [...answer.blocks, { type: "products", products: [menuCard(matches[0])] }] };
}

export function recoverProductList(answer: ChatReply | undefined, context?: SearchContext): ChatReply | undefined {
  if (!answer?.blocks.every((block) => block.type === "text") || !context?.products.length) return undefined;
  const items = answer.blocks.flatMap(({ text }) => text.split(/\r?\n/u)
    .map((line) => line.match(/^\s*(?:[-+*•]|\d+[.)])\s+(.+)$/u)?.[1])
    .filter((item) => item !== undefined));
  if (items.length < 2) return undefined;

  const candidates = new Map<string, Product | undefined>();
  for (const product of context.products) {
    const name = normalizeProductName(product.name);
    candidates.set(name, candidates.has(name) ? undefined : product);
  }
  const products: Product[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const name = item.match(/^(\*\*|__)(.+?)\1/u)?.[2] ?? item.split(/\s+[-–—]\s+|:\s/u, 1)[0];
    const product = candidates.get(normalizeProductName(name));
    if (!product || seen.has(product.id)) continue;
    products.push(menuCard(product));
    seen.add(product.id);
    if (products.length >= CHAT_PRODUCT_LIMIT) break;
  }
  if (!products.length) return undefined;
  return { blocks: [
    { type: "text", text: "Вот что нашлось в меню." },
    { type: "products", products },
  ] };
}
