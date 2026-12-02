import type { FactProduct } from "../knowledge/store.ts";

interface OrderPart {
  quantity: number;
  candidates: FactProduct[];
}

interface OrderSelection {
  products: FactProduct[];
  priceKopecks: number;
  rank: number;
}

export function selectOrder(parts: OrderPart[], maxPriceKopecks: number): OrderSelection | undefined {
  const minimumRemaining = new Array<number>(parts.length + 1).fill(0);
  for (let index = parts.length - 1; index >= 0; index--) {
    const { quantity, candidates } = parts[index];
    if (!candidates.length) return undefined;
    minimumRemaining[index] = minimumRemaining[index + 1]
      + Math.min(...candidates.map(({ priceKopecks }) => priceKopecks)) * quantity;
  }

  const products: FactProduct[] = [];
  const used = new Set<string>();
  let best: OrderSelection | undefined;
  function visit(index: number, priceKopecks: number, rank: number) {
    const minimumPrice = priceKopecks + minimumRemaining[index];
    if (best) {
      if (best.priceKopecks <= maxPriceKopecks) {
        if (minimumPrice > maxPriceKopecks || rank > best.rank
          || (rank === best.rank && minimumPrice >= best.priceKopecks)) return;
      } else if (minimumPrice >= best.priceKopecks) return;
    }
    if (index === parts.length) {
      best = { products: [...products], priceKopecks, rank };
      return;
    }

    const { quantity, candidates } = parts[index];
    for (const [position, product] of candidates.entries()) {
      if (used.has(product.id)) continue;
      used.add(product.id);
      products.push(product);
      visit(index + 1, priceKopecks + product.priceKopecks * quantity, rank + position);
      products.pop();
      used.delete(product.id);
    }
  }
  visit(0, 0, 0);
  return best;
}
