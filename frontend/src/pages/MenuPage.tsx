import { useState } from "react";
import type { Product } from "../../../backend/src/contracts";
import { Catalog, FeaturedDish } from "../menu/Menu";

interface MenuPageProps {
  menu: Product[];
  pending: boolean;
  quantities: Map<string, number>;
  error: string | null;
  onAdd: (productId: string) => void;
}

export function MenuPage({ menu, pending, quantities, error, onAdd }: MenuPageProps) {
  const [category, setCategory] = useState<string | null>(null);
  const featured = menu.find((item) => item.name === "Филадельфия лайт") ?? menu[0];
  const categories = Array.from(new Set(menu.map((product) => product.category)));
  const filtered = category === null ? menu : menu.filter((product) => product.category === category);

  return (
    <>
      <FeaturedDish featured={featured} pending={pending} quantities={quantities} onAdd={onAdd} />
      {error && <p className="action-error" role="alert">{error}</p>}
      <Catalog
        products={filtered} categories={categories} category={category} onCategoryChange={setCategory}
        pending={pending} quantities={quantities} onAdd={onAdd}
      />
    </>
  );
}
