import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { ORDER_STATUSES } from "../../../backend/src/contracts";
import type { Order, OrderStatus } from "../../../backend/src/contracts";
import { formatPrice, orderDate } from "../format";

const statusLabels: Record<OrderStatus, string> = {
  accepted: "Принят",
  courier_assigned: "Курьер назначен",
};

interface StatusPickerProps {
  order: Order;
  pending: boolean;
  onChange: (orderId: number, status: OrderStatus) => void;
}

function StatusPicker({ order, pending, onChange }: StatusPickerProps) {
  const listId = useId();
  const label = `Демо-статус заказа №${order.id}`;
  const picker = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<OrderStatus | null>(null);
  const open = active !== null;

  useEffect(() => {
    if (!open) return;
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !picker.current?.contains(event.target)) setActive(null);
    }
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [open]);

  function select(status: OrderStatus) {
    setActive(null);
    if (!pending && status !== order.status) onChange(order.id, status);
  }

  function handleKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (pending) return;
    switch (event.key) {
      case "ArrowDown":
      case "ArrowUp": {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        const index = ORDER_STATUSES.indexOf(active ?? order.status);
        const next = Math.max(0, Math.min(ORDER_STATUSES.length - 1, index + step));
        setActive(open ? ORDER_STATUSES[next] : order.status);
        break;
      }
      case "Home":
      case "End":
        if (!open) return;
        event.preventDefault();
        setActive(event.key === "Home" ? ORDER_STATUSES[0] : ORDER_STATUSES[ORDER_STATUSES.length - 1]);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        if (active) select(active);
        else setActive(order.status);
        break;
      case "Escape":
        if (!open) return;
        event.preventDefault();
        event.stopPropagation();
        setActive(null);
        break;
    }
  }

  return (
    <div className="order-status-editor">
      <span>Демо-статус</span>
      <div className="order-status-picker" ref={picker}>
        <button
          type="button"
          className="order-status-trigger"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={active ? `${listId}-${active}` : undefined}
          aria-disabled={pending || undefined}
          onBlur={() => setActive(null)}
          onClick={() => { if (!pending) setActive(open ? null : order.status); }}
          onKeyDown={handleKey}
        >
          {statusLabels[order.status]}
          <span className="order-status-caret" aria-hidden="true" />
        </button>
        {open && (
          <div className="order-status-options" role="listbox" id={listId} aria-label={label}>
            {ORDER_STATUSES.map((status) => (
              <div
                key={status}
                id={`${listId}-${status}`}
                className="order-status-option"
                role="option"
                aria-selected={status === order.status}
                data-active={status === active}
                onPointerEnter={() => setActive(status)}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => select(status)}
              >
                {statusLabels[status]}
                {status === order.status && <span className="order-status-check" aria-hidden="true" />}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

interface OrdersPageProps {
  orders: Order[];
  pending: boolean;
  statusError: { orderId: number; message: string } | null;
  onStatusChange: (orderId: number, status: OrderStatus) => void;
}

export function OrdersPage({ orders, pending, statusError, onStatusChange }: OrdersPageProps) {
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
            <span className={`order-status ${order.status}`} aria-live="polite">{statusLabels[order.status]}</span>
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
          <div className="order-controls">
            <StatusPicker order={order} pending={pending} onChange={onStatusChange} />
            {statusError?.orderId === order.id && <p className="action-error" role="alert">{statusError.message}</p>}
          </div>
        </details>
      ))}
    </section>
  );
}
