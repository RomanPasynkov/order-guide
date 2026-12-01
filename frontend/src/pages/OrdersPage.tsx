import { useState } from "react";
import { ORDER_STATUSES } from "../../../backend/src/contracts";
import type { Order, OrderStatus, Product } from "../../../backend/src/contracts";
import { dishCount } from "../cart/CartPanel";
import { formatPrice, orderDate } from "../format";

const statusLabels: Record<OrderStatus, string> = {
  accepted: "Принят",
  courier_assigned: "Курьер назначен",
};

const steps = ["Оформлен", statusLabels.accepted, statusLabels.courier_assigned];
const reachedSteps: Record<OrderStatus, number> = { accepted: 2, courier_assigned: 3 };

interface OrdersPageProps {
  orders: Order[];
  products: Map<string, Product>;
  pending: boolean;
  statusError: { orderId: number; message: string } | null;
  onStatusChange: (orderId: number, status: OrderStatus) => void;
}

export function OrdersPage({ orders, products, pending, statusError, onStatusChange }: OrdersPageProps) {
  const [openId, setOpenId] = useState<number | null>(orders[0]?.id ?? null);

  return (
    <section className="orders" aria-labelledby="order-title">
      <h1 id="order-title" className="page-title">Мои заказы</h1>
      {orders.length === 0 && <p className="empty-text">Здесь появятся оформленные заказы.</p>}
      {orders.map((order) => {
        const open = openId === order.id;
        const count = order.items.reduce((sum, item) => sum + item.quantity, 0);
        const detailsId = `order-${order.id}-details`;
        return (
          <article className="order-card" key={order.id} aria-labelledby={`order-${order.id}-title`}>
            <div className="order-head">
              <h2 id={`order-${order.id}-title`}>Заказ №{order.id}</h2>
              <span className="order-meta">
                <time dateTime={order.createdAt}>{orderDate.format(new Date(order.createdAt))}</time> · {dishCount(count)}
              </span>
              <span className={`status-badge ${order.status}`} aria-live="polite">{statusLabels[order.status]}</span>
            </div>
            <ol className="order-steps" aria-label="Ход заказа">
              {steps.map((step, index) => (
                <li key={step} data-done={index < reachedSteps[order.status]}>
                  {step}{index < reachedSteps[order.status] && <span className="sr-only"> — пройдено</span>}
                </li>
              ))}
            </ol>
            <div className="order-bottom">
              <div className="order-thumbs" aria-hidden="true">
                {order.items.slice(0, 5).map((item) => {
                  const imageUrl = products.get(item.productId)?.imageUrl;
                  return <span key={item.productId}>{imageUrl && <img src={imageUrl} alt="" loading="lazy" />}</span>;
                })}
                {order.items.length > 5 && <span className="order-more">+{order.items.length - 5}</span>}
              </div>
              <strong className="order-total">{formatPrice(order.totalKopecks)}</strong>
              <button
                className="secondary-button order-toggle" type="button" aria-expanded={open} aria-controls={detailsId}
                onClick={() => setOpenId(open ? null : order.id)}
              >
                {open ? "Скрыть состав" : "Состав"}<span className="chevron" aria-hidden="true" />
              </button>
            </div>
            {open && (
              <div className="order-details" id={detailsId}>
                <ul>
                  {order.items.map((item) => (
                    <li key={item.productId}>
                      <span>{item.name} <em>× {item.quantity}</em></span>
                      <strong>{formatPrice(item.lineTotalKopecks)}</strong>
                    </li>
                  ))}
                </ul>
                <fieldset className="status-switch" disabled={pending}>
                  <legend>Демо-статус</legend>
                  <div>
                    {ORDER_STATUSES.map((status) => (
                      <label key={status}>
                        <input
                          type="radio" name={`order-${order.id}-status`} value={status} checked={order.status === status}
                          onChange={() => onStatusChange(order.id, status)}
                        />
                        <span>{statusLabels[status]}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
                {statusError?.orderId === order.id && <p className="action-error" role="alert">{statusError.message}</p>}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}
