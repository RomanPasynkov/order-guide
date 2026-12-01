import type { Product } from "../contracts.ts";
import { detectContains, normalize } from "./ingredients.ts";
import type { IngredientGroup, ProductFacts } from "./ingredients.ts";

export interface Compositions {
  rolls: Record<string, { name: string; composition: string; url: string }>;
  products: Record<string, { composition?: string; parts?: string[]; url?: string }>;
}

function hasComposition(product: Product): boolean {
  const description = normalize(product.description).trim();
  if (/^\d+(?:[.,]\d+)?\s*(?:мл|л|г|кг|шт)\.?$/u.test(description)) return false;
  const text = description.replace(/[^\p{L}\p{N}]+/gu, "");
  return text.length > 0 && text !== normalize(product.name).replace(/[^\p{L}\p{N}]+/gu, "");
}

export function productFacts(menu: Product[], compositions: Compositions, groups: IngredientGroup[]): Map<string, ProductFacts> {
  const byId = new Map(menu.map((product) => [product.id, product]));
  const own = new Map(menu.map((product) => {
    const filled = compositions.products[product.id];
    if (filled?.composition) return [product.id, { text: filled.composition, sources: filled.url ? [filled.url] : [] }];
    return [product.id, hasComposition(product) ? { text: product.description, sources: [] } : undefined];
  }));

  const facts = new Map<string, ProductFacts>();
  for (const product of menu) {
    const parts = compositions.products[product.id]?.parts;
    let details = own.get(product.id)?.text ?? "";
    let complete = own.has(product.id) && own.get(product.id) !== undefined;
    const sources = new Set(own.get(product.id)?.sources ?? []);
    if (parts) {
      const described = parts.map((part) => {
        const [kind, key] = part.split(/:(.*)/su);
        if (kind === "roll") {
          const roll = compositions.rolls[key];
          if (!roll) throw new Error(`Неизвестный ролл ${key} в наборе «${product.name}».`);
          sources.add(roll.url);
          return { name: roll.name, text: roll.composition };
        }
        if (kind === "product") {
          const item = byId.get(key);
          if (!item) throw new Error(`Неизвестная позиция ${key} в наборе «${product.name}».`);
          const entry = own.get(key);
          entry?.sources.forEach((source) => sources.add(source));
          return { name: item.name, text: entry?.text };
        }
        return { name: key, text: undefined };
      });
      details = described.map(({ name, text }) => `${name}: ${text ?? "состав не указан"}`).join("; ");
      complete = described.every(({ text }) => text !== undefined);
      const url = compositions.products[product.id]?.url;
      if (url) sources.add(url);
    }
    facts.set(product.id, {
      details,
      contains: detectContains(`${product.name}, ${details || product.description}`, groups),
      complete,
      sources: [...sources],
    });
  }
  return facts;
}
