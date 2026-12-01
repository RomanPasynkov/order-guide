import { useEffect, useId, useRef } from "react";
import { Link } from "react-router";
import type { Cart, Product } from "../../../backend/src/contracts";
import { formatPrice } from "../format";
import { Icon } from "../icons";
import { Stepper } from "../menu/Menu";

interface CartPanelProps {
  cart: Cart;
  products: Map<string, Product>;
  itemCount: number;
  pending: boolean;
  error: string | null;
  orderNumber: number | null;
  onQuantityChange: (productId: string, quantity: number) => void;
  onCheckout: () => void;
  onClose?: () => void;
}

export function dishCount(count: number) {
  const tens = count % 100;
  const ones = count % 10;
  const word = tens >= 11 && tens <= 14 ? "блюд" : ones === 1 ? "блюдо" : ones >= 2 && ones <= 4 ? "блюда" : "блюд";
  return `${count} ${word}`;
}

export function CartPanel({
  cart, products, itemCount, pending, error, orderNumber, onQuantityChange, onCheckout, onClose,
}: CartPanelProps) {
  const titleId = useId();
  return (
    <section className="cart-panel" aria-labelledby={titleId} aria-busy={pending}>
      <div className="cart-heading">
        <h2 id={titleId}>Корзина</h2>
        {itemCount > 0 && <span>{dishCount(itemCount)}</span>}
        {onClose && (
          <button className="icon-button" type="button" aria-label="Закрыть корзину" onClick={onClose}><Icon name="close" /></button>
        )}
      </div>
      {cart.items.length === 0 ? (
        <div className="cart-empty">
          <Icon name="bag" size={28} />
          <p>В корзине пока пусто</p>
          <span>Добавьте блюда из меню или попросите консультанта что-нибудь подобрать.</span>
        </div>
      ) : (
        <ul className="cart-items">
          {cart.items.map((item) => {
            const product = products.get(item.productId);
            return (
              <li className="cart-item" key={item.productId}>
                <div className="cart-photo">{product?.imageUrl && <img src={product.imageUrl} alt="" />}</div>
                <div className="cart-item-copy">
                  <strong>{item.name}</strong>
                  <span>{formatPrice(item.lineTotalKopecks)}</span>
                </div>
                <div className="cart-item-controls">
                  <Stepper name={item.name} quantity={item.quantity} disabled={pending} onChange={(next) => onQuantityChange(item.productId, next)} />
                  <button className="remove-item" type="button" aria-label={`Удалить: ${item.name}`} disabled={pending} onClick={() => onQuantityChange(item.productId, 0)}>
                    <Icon name="trash" size={16} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="cart-footer">
        <div className="cart-total" aria-live="polite"><span>Итого</span><strong>{formatPrice(cart.totalKopecks)}</strong></div>
        <button className="primary-button checkout" type="button" disabled={pending || itemCount === 0} onClick={onCheckout}>
          Оплатить демо-заказ
        </button>
        {error && <p className="action-error" role="alert">{error}</p>}
        {orderNumber !== null && (
          <p className="order-notice" role="status">Заказ №{orderNumber} оформлен. <Link to="/orders" onClick={onClose}>Мои заказы</Link></p>
        )}
      </div>
    </section>
  );
}

export function CartDrawer({ open, ...panel }: CartPanelProps & { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.showModal();
    if (!open && element.open) element.close();
  }, [open]);

  return (
    <dialog
      className="drawer cart-drawer" ref={dialog} aria-label="Корзина"
      onClose={panel.onClose}
      onClick={(event) => { if (event.target === event.currentTarget) panel.onClose(); }}
    >
      {open && <CartPanel {...panel} />}
    </dialog>
  );
}
