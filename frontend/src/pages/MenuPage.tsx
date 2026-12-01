import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Product } from "../../../backend/src/contracts";
import { Icon } from "../icons";
import { Photo, ProductCard } from "../menu/Menu";

interface MenuPageProps {
  menu: Product[];
  query: string;
  pending: boolean;
  quantities: Map<string, number>;
  error: string | null;
  cart: ReactNode;
  onAdd: (productId: string) => void;
  onQuantityChange: (productId: string, quantity: number) => void;
  onAsk: () => void;
}

const bannerDishes = ["Горячий сет", "Пепперони"];

function matches(product: Product, words: string[]) {
  const text = `${product.name} ${product.description} ${product.category}`.toLocaleLowerCase("ru");
  return words.every((word) => text.includes(word));
}

function byCategory(products: Product[]) {
  const groups = new Map<string, Product[]>();
  for (const product of products) groups.set(product.category, [...groups.get(product.category) ?? [], product]);
  return groups;
}

function scrollBehavior(): ScrollBehavior {
  return matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

export function MenuPage({ menu, query, pending, quantities, error, cart, onAdd, onQuantityChange, onAsk }: MenuPageProps) {
  const words = query.toLocaleLowerCase("ru").split(/\s+/).filter(Boolean);
  const found = words.length ? menu.filter((product) => matches(product, words)) : menu;
  const groups = Array.from(byCategory(found));
  const counts = byCategory(menu);
  const [active, setActive] = useState<string | null>(null);
  const nav = useRef<HTMLElement>(null);
  const sectionKey = groups.map(([category]) => category).join("|");

  useEffect(() => {
    const sections = document.querySelectorAll<HTMLElement>(".menu-group");
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.find((entry) => entry.isIntersecting);
      if (visible) setActive(visible.target.getAttribute("data-category"));
    }, { rootMargin: "-25% 0px -70% 0px" });
    sections.forEach((section) => observer.observe(section));
    return () => observer.disconnect();
  }, [sectionKey]);

  useEffect(() => {
    nav.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  function jump(index: number) {
    document.getElementById(`menu-group-${index}`)?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  }

  const current = active ?? groups[0]?.[0];
  const banner = bannerDishes.flatMap((name) => menu.find((product) => product.name === name) ?? []);

  return (
    <div className="menu-layout">
      <nav className="category-nav" aria-label="Категории меню" ref={nav}>
        {groups.map(([category], index) => (
          <button type="button" key={category} aria-current={category === current} onClick={() => jump(index)}>
            {category}<span>{words.length ? groups[index][1].length : counts.get(category)?.length}</span>
          </button>
        ))}
      </nav>
      <div className="menu-main">
        {!words.length && (
          <section className="banner" aria-labelledby="banner-title">
            <div className="banner-copy">
              <h1 id="banner-title">Подберём ужин за минуту</h1>
              <p>Опишите, чего хочется, и консультант покажет подходящие блюда из меню.</p>
              <button className="primary-button" type="button" onClick={onAsk}><Icon name="spark" size={18} />Спросить консультанта</button>
            </div>
            <div className="banner-art" aria-hidden="true">{banner.map((product) => <Photo key={product.id} product={product} />)}</div>
          </section>
        )}
        {error && <p className="action-error" role="alert">{error}</p>}
        {words.length > 0 && (
          <h1 className="search-title">
            {found.length ? <>Найдено: {found.length}</> : "Ничего не нашлось"}
            <span>по запросу «{query.trim()}»</span>
          </h1>
        )}
        {words.length > 0 && !found.length && (
          <div className="search-empty">
            <p>Попробуйте другое слово или спросите консультанта: он ищет по составу и смыслу.</p>
            <button className="secondary-button" type="button" onClick={onAsk}><Icon name="spark" size={18} />Спросить консультанта</button>
          </div>
        )}
        {!menu.length && <p className="empty-text">В меню пока нет блюд.</p>}
        {groups.map(([category, products], index) => (
          <section className="menu-group" id={`menu-group-${index}`} data-category={category} key={category} aria-labelledby={`menu-group-title-${index}`}>
            <h2 id={`menu-group-title-${index}`}>{category}</h2>
            <div className="product-grid">
              {products.map((product, productIndex) => (
                <ProductCard
                  key={product.id} product={product} lazy={index > 0 || productIndex > 5}
                  quantity={quantities.get(product.id) ?? 0} disabled={pending}
                  onAdd={onAdd} onQuantityChange={onQuantityChange}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
      {cart}
    </div>
  );
}
