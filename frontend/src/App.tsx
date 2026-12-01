import { useEffect, useRef, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation } from "react-router";
import type { Cart, Order, OrderStatus, Product } from "../../backend/src/contracts";
import { errorMessage, loadShop, placeOrder, updateOrderStatus, updateQuantity } from "./api";
import { CartPanel } from "./cart/CartPanel";
import { ChatPage } from "./pages/ChatPage";
import { MenuPage } from "./pages/MenuPage";
import { OrdersPage } from "./pages/OrdersPage";

export function App() {
  const [menu, setMenu] = useState<Product[]>([]);
  const [cart, setCart] = useState<Cart>({ items: [], totalKopecks: 0 });
  const [orders, setOrders] = useState<Order[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<{ orderId: number; message: string } | null>(null);
  const [orderNumber, setOrderNumber] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [cartOpen, setCartOpen] = useState(false);
  const lock = useRef(false);
  const cartControl = useRef<HTMLDivElement>(null);
  const cartButton = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();

  useEffect(() => {
    setCartOpen(false);
    window.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    const controller = new AbortController();
    void loadShop(controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      setMenu(result.menu);
      setCart(result.cart);
      setOrders(result.orders);
      setReady(true);
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) setLoadError(errorMessage(error));
    });
    return () => controller.abort();
  }, [attempt]);

  useEffect(() => {
    if (!cartOpen) return;

    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !cartControl.current?.contains(event.target)) {
        setCartOpen(false);
      }
    }

    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") closeCart();
    }

    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [cartOpen]);

  function closeCart() {
    setCartOpen(false);
    cartButton.current?.focus();
  }

  const products = new Map(menu.map((product) => [product.id, product]));
  const quantities = new Map(cart.items.map((item) => [item.productId, item.quantity]));
  const itemCount = cart.items.reduce((sum, item) => sum + item.quantity, 0);

  async function modifyShop(action: () => Promise<void>, onError: (message: string) => void) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    try {
      await action();
    } catch (error) {
      onError(errorMessage(error));
      // A response can be lost after the server commits a change.
      try {
        const fresh = await loadShop();
        setCart(fresh.cart);
        setOrders(fresh.orders);
      } catch {
        // Keep showing the last confirmed state until the connection returns.
      }
    } finally {
      lock.current = false;
      setPending(false);
    }
  }

  function modifyCart(action: () => Promise<void>) {
    void modifyShop(async () => {
      setActionError(null);
      setOrderNumber(null);
      await action();
    }, setActionError);
  }

  function changeQuantity(id: string, quantity: number) {
    modifyCart(async () => setCart(await updateQuantity(id, quantity)));
  }

  function addProduct(id: string) {
    const next = (quantities.get(id) ?? 0) + 1;
    if (next <= 99) changeQuantity(id, next);
  }

  function checkout() {
    modifyCart(async () => {
      const result = await placeOrder();
      setCart(result.cart);
      setOrders((previous) => [result.order, ...previous]);
      setOrderNumber(result.order.id);
    });
  }

  function changeOrderStatus(orderId: number, status: OrderStatus) {
    void modifyShop(async () => {
      setStatusError(null);
      const updated = await updateOrderStatus(orderId, status);
      setOrders((previous) => previous.map((order) => order.id === updated.id ? updated : order));
    }, (message) => setStatusError({ orderId, message }));
  }

  const loadingState = loadError ? (
    <div className="page-state" role="alert">
      <p>{loadError}</p>
      <button className="primary-button" type="button" onClick={() => { setLoadError(null); setAttempt((last) => last + 1); }}>
        Повторить
      </button>
    </div>
  ) : !ready ? <p className="page-state" role="status">Загружаем данные…</p> : null;

  return (
    <>
      <header className="site-header">
        <div className="shell header-content">
          <Link to="/" className="brand"><span className="brand-mark" aria-hidden="true">O</span>OrderGuide</Link>
          <nav className="site-nav" aria-label="Разделы сайта">
            <NavLink to="/" end>Меню</NavLink>
            <NavLink to="/orders">Мои заказы</NavLink>
            <NavLink to="/chat">Чат</NavLink>
          </nav>
          {ready && (
              <div className="basket-control" ref={cartControl}>
                <button
                  className="basket-trigger"
                  type="button"
                  ref={cartButton}
                  aria-expanded={cartOpen}
                  aria-controls="cart"
                  onClick={() => setCartOpen((open) => !open)}
                >
                  <span className="bag-icon" aria-hidden="true"></span>
                  Корзина <span className="count" aria-live="polite">{itemCount}</span>
                </button>
                <CartPanel
                  open={cartOpen} cart={cart} products={products} itemCount={itemCount}
                  pending={pending} error={actionError} orderNumber={orderNumber}
                  onQuantityChange={changeQuantity} onCheckout={checkout} onClose={closeCart}
                />
              </div>
          )}
        </div>
      </header>
      <main className="shell main-content">
        <Routes>
          <Route path="/" element={loadingState ?? (
            <MenuPage menu={menu} pending={pending} quantities={quantities} error={cartOpen ? null : actionError} onAdd={addProduct} />
          )} />
          <Route path="/orders" element={loadingState ?? (
            <OrdersPage orders={orders} pending={pending} statusError={statusError} onStatusChange={changeOrderStatus} />
          )} />
          <Route path="/chat" element={
            <ChatPage
              products={products} quantities={quantities} cartPending={!ready || pending}
              cartError={cartOpen ? null : actionError} onAdd={addProduct}
            />
          } />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
    </>
  );
}
