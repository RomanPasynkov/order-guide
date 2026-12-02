import { useEffect, useRef, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from "react-router";
import type { Cart, Order, OrderStatus, Product } from "../../backend/src/contracts";
import { errorMessage, loadShop, placeOrder, updateOrderStatus, updateQuantity } from "./api";
import { CartDrawer, CartPanel, dishCount } from "./cart/CartPanel";
import { formatPrice } from "./format";
import { Icon } from "./icons";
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
  const [chatOpen, setChatOpen] = useState(false);
  const [chatStarted, setChatStarted] = useState(false);
  const [query, setQuery] = useState("");
  const lock = useRef(false);
  const chatWidget = useRef<HTMLDivElement>(null);
  const chatButton = useRef<HTMLButtonElement>(null);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const onChatPage = pathname === "/chat";

  useEffect(() => {
    setCartOpen(false);
    if (pathname === "/chat") setChatOpen(false);
    window.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    if (chatOpen) chatWidget.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }, [chatOpen]);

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

  function openChat() {
    setChatStarted(true);
    setChatOpen(true);
  }

  function closeChat() {
    setChatOpen(false);
    chatButton.current?.focus({ preventScroll: true });
  }

  function search(value: string) {
    setQuery(value);
    if (pathname !== "/") void navigate("/");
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

  const cartProps = {
    cart, products, itemCount, pending, orderNumber, onQuantityChange: changeQuantity, onCheckout: checkout,
  };

  return (
    <div className={pathname === "/" ? "app app-menu" : "app"}>
      <header className="site-header">
        <div className="header-content">
          <Link to="/" className="brand"><span className="brand-mark" aria-hidden="true">O</span><span>OrderGuide</span></Link>
          <nav className="site-nav" aria-label="Разделы сайта">
            <NavLink to="/" end>Меню</NavLink>
            <NavLink to="/chat">Консультант</NavLink>
            <NavLink to="/orders">Мои заказы</NavLink>
          </nav>
          <form className="site-search" role="search" onSubmit={(event) => event.preventDefault()}>
            <Icon name="search" size={18} />
            <label className="sr-only" htmlFor="menu-search">Поиск по меню</label>
            <input
              id="menu-search" type="search" value={query} autoComplete="off"
              placeholder="Искать блюдо или ингредиент"
              onChange={(event) => search(event.target.value)}
            />
          </form>
          {ready && (
            <button className="header-cart" type="button" aria-label={`Корзина: ${dishCount(itemCount)}, ${formatPrice(cart.totalKopecks)}`} onClick={() => setCartOpen(true)}>
              <Icon name="bag" size={18} />
              <span className="count" aria-hidden="true">{itemCount}</span>
              <span className="header-cart-total" aria-hidden="true">{formatPrice(cart.totalKopecks)}</span>
            </button>
          )}
        </div>
      </header>
      <main className="main-content">
        <Routes>
          <Route path="/" element={loadingState ?? (
            <MenuPage
              menu={menu} query={query} pending={pending} quantities={quantities} error={cartOpen ? null : actionError}
              onAdd={addProduct} onQuantityChange={changeQuantity} onAsk={openChat}
              cart={<aside className="cart-column" aria-label="Корзина"><CartPanel {...cartProps} error={cartOpen ? null : actionError} /></aside>}
            />
          )} />
          <Route path="/orders" element={loadingState ?? (
            <OrdersPage orders={orders} products={products} pending={pending} statusError={statusError} onStatusChange={changeOrderStatus} />
          )} />
          <Route path="/chat" element={
            <ChatPage
              products={products} quantities={quantities} cartPending={!ready || pending}
              cartError={cartOpen ? null : actionError} onAdd={addProduct} onQuantityChange={changeQuantity}
            />
          } />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </main>
      {ready && pathname === "/" && itemCount > 0 && (
        <button className="cart-bar" type="button" onClick={() => setCartOpen(true)}>
          <span><Icon name="bag" size={18} />Корзина<small>{dishCount(itemCount)}</small></span>
          <strong>{formatPrice(cart.totalKopecks)}</strong>
        </button>
      )}
      {!onChatPage && (
        <>
          <button
            className="chat-fab" type="button" ref={chatButton} hidden={chatOpen}
            aria-expanded={chatOpen} aria-controls="chat-widget" onClick={openChat}
          >
            <span className="chat-fab-icon"><Icon name="spark" /></span>
            <span className="chat-fab-copy">Спросить консультанта<small>Подберёт блюда по запросу</small></span>
          </button>
          <div
            id="chat-widget" className="chat-widget" ref={chatWidget} hidden={!chatOpen}
            onKeyDown={(event) => { if (event.key === "Escape") closeChat(); }}
          >
            {chatStarted && (
              <ChatPage
                variant="widget" onClose={closeChat}
                products={products} quantities={quantities} cartPending={!ready || pending}
                cartError={cartOpen ? null : actionError} onAdd={addProduct} onQuantityChange={changeQuantity}
              />
            )}
          </div>
        </>
      )}
      <CartDrawer open={cartOpen} {...cartProps} error={actionError} onClose={() => setCartOpen(false)} />
    </div>
  );
}
