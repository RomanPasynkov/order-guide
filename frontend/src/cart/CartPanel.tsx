import { Link } from "react-router";
import type { Cart, Product } from "../../../backend/src/contracts";
import { formatPrice } from "../format";

interface CartPanelProps {
  open: boolean;
  cart: Cart;
  products: Map<string, Product>;
  itemCount: number;
  pending: boolean;
  error: string | null;
  orderNumber: number | null;
  onQuantityChange: (productId: string, quantity: number) => void;
  onCheckout: () => void;
  onClose: () => void;
}

export function CartPanel({
  open, cart, products, itemCount, pending, error, orderNumber, onQuantityChange, onCheckout, onClose,
}: CartPanelProps) {
  return (
    <aside id="cart" className="cart-panel" hidden={!open} aria-labelledby="cart-title" aria-busy={pending}>
      <div className="cart-heading">
        <h2 id="cart-title">Корзина</h2>
        <span className="count" aria-label={`Блюд в корзине: ${itemCount}`}>{itemCount}</span>
        <button className="cart-close" type="button" aria-label="Закрыть корзину" onClick={onClose}>×</button>
      </div>
      {cart.items.length === 0 ? (
        <p className="empty-text">Добавьте блюда из меню.</p>
      ) : (
        <ul className="cart-items">
          {cart.items.map((item) => {
            const imageUrl = products.get(item.productId)?.imageUrl;
            return (
              <li className="cart-item" key={item.productId}>
                <div className="cart-photo">{imageUrl && <img src={imageUrl} alt="" />}</div>
                <div>
                  <strong>{item.name}</strong>
                  <span className="cart-price">{formatPrice(item.lineTotalKopecks)}</span>
                  <button className="remove-item" type="button" aria-label={`Удалить: ${item.name}`} disabled={pending} onClick={() => onQuantityChange(item.productId, 0)}>
                    Удалить
                  </button>
                </div>
                <div className="quantity">
                  <button type="button" aria-label={`Уменьшить количество: ${item.name}`} disabled={pending} onClick={() => onQuantityChange(item.productId, item.quantity - 1)}>−</button>
                  <span>{item.quantity}</span>
                  <button type="button" aria-label={`Увеличить количество: ${item.name}`} disabled={pending || item.quantity === 99} onClick={() => onQuantityChange(item.productId, item.quantity + 1)}>+</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="cart-total" aria-live="polite"><span>Итого</span><strong>{formatPrice(cart.totalKopecks)}</strong></div>
      <button className="primary-button checkout" type="button" disabled={pending || itemCount === 0} onClick={onCheckout}>Оплатить демо-заказ</button>
      {error && <p className="action-error" role="alert">{error}</p>}
      {orderNumber !== null && (
        <p className="order-notice" role="status">Заказ №{orderNumber} оформлен. <Link to="/orders" onClick={onClose}>Мои заказы</Link></p>
      )}
    </aside>
  );
}
