import type { Order } from "../../../backend/src/contracts";
import { formatPrice, orderDate } from "../format";

const statusLabels: Record<Order["status"], string> = {
  accepted: "Принят",
  courier_assigned: "Курьер назначен",
};

export function OrdersPage({ orders }: { orders: Order[] }) {
  return (
    <section id="orders" className="orders" aria-labelledby="order-title">
      <h1 id="order-title" className="section-title">Мои заказы</h1>
      {orders.length === 0 && <p className="empty-text">Здесь появятся оформленные заказы.</p>}
      {orders.map((order) => (
        <details className="order" key={order.id}>
          <summary>
            <div className="order-info">
              <strong>Заказ №{order.id}</strong>
              <time dateTime={order.createdAt}>{orderDate.format(new Date(order.createdAt))}</time>
            </div>
            <span className={`order-status ${order.status}`}>{statusLabels[order.status]}</span>
            <strong className="order-total">{formatPrice(order.totalKopecks)}</strong>
            <span className="order-chevron" aria-hidden="true"></span>
          </summary>
          <ul>
            {order.items.map((item) => (
              <li key={item.productId}>
                <span>{item.name} × {item.quantity}</span>
                <strong>{formatPrice(item.lineTotalKopecks)}</strong>
              </li>
            ))}
          </ul>
        </details>
      ))}
    </section>
  );
}
