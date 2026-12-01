import type { Product } from "../../../backend/src/contracts";
import { formatPrice } from "../format";
import { Icon } from "../icons";

export function Photo({ product, lazy = false }: { product: Product; lazy?: boolean }) {
  return product.imageUrl ? (
    <img src={product.imageUrl} alt="" loading={lazy ? "lazy" : undefined} width="500" height="350" />
  ) : null;
}

interface StepperProps {
  name: string;
  quantity: number;
  disabled: boolean;
  onChange: (quantity: number) => void;
}

export function Stepper({ name, quantity, disabled, onChange }: StepperProps) {
  return (
    <div className="stepper">
      <button type="button" aria-label={`Уменьшить количество: ${name}`} disabled={disabled} onClick={() => onChange(quantity - 1)}>
        <Icon name="minus" size={18} />
      </button>
      <span aria-live="polite">{quantity}</span>
      <button type="button" aria-label={`Увеличить количество: ${name}`} disabled={disabled || quantity >= 99} onClick={() => onChange(quantity + 1)}>
        <Icon name="plus" size={18} />
      </button>
    </div>
  );
}

interface ProductProps {
  product: Product;
  quantity: number;
  disabled: boolean;
  onAdd: (productId: string) => void;
  onQuantityChange: (productId: string, quantity: number) => void;
  lazy?: boolean;
}

function ProductControl({ product, quantity, disabled, onAdd, onQuantityChange, label }: ProductProps & { label: string }) {
  return quantity > 0 ? (
    <Stepper name={product.name} quantity={quantity} disabled={disabled} onChange={(next) => onQuantityChange(product.id, next)} />
  ) : (
    <button className="add-product" type="button" aria-label={`Добавить ${product.name} в корзину`} disabled={disabled} onClick={() => onAdd(product.id)}>
      <Icon name="plus" size={18} />{label && <span>{label}</span>}
    </button>
  );
}

export function ProductCard(props: ProductProps) {
  const { product, lazy } = props;
  return (
    <article className="product">
      <div className="product-photo"><Photo product={product} lazy={lazy} /></div>
      <strong className="product-price">{formatPrice(product.priceKopecks)}</strong>
      <h3>{product.name}</h3>
      {product.description && <p>{product.description}</p>}
      <div className="product-action"><ProductControl {...props} label="Добавить" /></div>
    </article>
  );
}

export function ProductRow(props: ProductProps) {
  const { product, lazy } = props;
  return (
    <article className="product-row">
      <div className="product-row-photo"><Photo product={product} lazy={lazy} /></div>
      <div className="product-row-copy">
        <h3>{product.name}</h3>
        {product.description && <p>{product.description}</p>}
        <strong>{formatPrice(product.priceKopecks)}</strong>
      </div>
      <ProductControl {...props} label="" />
    </article>
  );
}
