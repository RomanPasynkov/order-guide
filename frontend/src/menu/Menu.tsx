import type { Product } from "../../../backend/src/contracts";
import { formatPrice } from "../format";

interface MenuProps {
  featured: Product | undefined;
  pending: boolean;
  quantities: Map<string, number>;
  onAdd: (productId: string) => void;
}

function Photo({ product, lazy = false }: { product: Product; lazy?: boolean }) {
  return product.imageUrl ? (
    <img src={product.imageUrl} alt="" loading={lazy ? "lazy" : undefined} width="500" height="350" />
  ) : null;
}

export function FeaturedDish({ featured, pending, quantities, onAdd }: MenuProps) {
  if (!featured) return null;
  const isPhiladelphia = featured.name === "Филадельфия лайт";
  return (
    <section className="hero" aria-labelledby="featured-title">
      <div className="hero-copy">
        <h1 id="featured-title">
          {isPhiladelphia ? <>Филадельфия<br /><em>лайт</em></> : featured.name}
        </h1>
        {featured.description && <p>{featured.description}</p>}
        <button
          className="primary-button hero-add"
          type="button"
          disabled={pending || quantities.get(featured.id) === 99}
          onClick={() => onAdd(featured.id)}
        >
          Добавить <span>{formatPrice(featured.priceKopecks)}</span>
        </button>
      </div>
      <div className="hero-art" aria-hidden="true"><Photo product={featured} /></div>
    </section>
  );
}

interface CatalogProps extends Omit<MenuProps, "featured"> {
  products: Product[];
  categories: string[];
  category: string | null;
  onCategoryChange: (category: string | null) => void;
}

export function Catalog({ products, categories, category, onCategoryChange, pending, quantities, onAdd }: CatalogProps) {
  return (
    <section id="menu" className="menu-section" aria-labelledby="menu-title">
      <h2 id="menu-title" className="section-title">Меню</h2>
      {categories.length > 0 && (
        <nav className="filters" aria-label="Категории меню">
          <button type="button" aria-pressed={category === null} onClick={() => onCategoryChange(null)}>Всё меню</button>
          {categories.map((name) => (
            <button type="button" key={name} aria-pressed={category === name} onClick={() => onCategoryChange(name)}>
              {name}
            </button>
          ))}
        </nav>
      )}
      {products.length > 0 ? (
        <div className="product-grid">
          {products.map((product, index) => (
            <article className="product" key={product.id}>
              <div className="product-photo"><Photo product={product} lazy={index > 2} /></div>
              <div className="product-copy">
                <h3>{product.name}</h3>
                {product.description && <p>{product.description}</p>}
              </div>
              <div className="product-actions">
                <strong>{formatPrice(product.priceKopecks)}</strong>
                <button
                  className="add-product"
                  type="button"
                  aria-label={`Добавить ${product.name}`}
                  disabled={pending || quantities.get(product.id) === 99}
                  onClick={() => onAdd(product.id)}
                >+</button>
              </div>
            </article>
          ))}
        </div>
      ) : <p className="empty-text">В меню пока нет блюд.</p>}
    </section>
  );
}
