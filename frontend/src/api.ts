import type { Cart, ChatMessage, ChatReply, Checkout, Collection, Order, OrderStatus, Product } from "../../backend/src/contracts";

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string } | null;
    throw new Error(body?.message ?? "Сервер недоступен. Попробуйте ещё раз.");
  }
  return await response.json() as T;
}

export async function loadShop(signal?: AbortSignal) {
  const [menu, cart, orders] = await Promise.all([
    request<Collection<Product>>("/api/menu", { signal }),
    request<Cart>("/api/cart", { signal }),
    request<Collection<Order>>("/api/orders", { signal }),
  ]);
  return { menu: menu.items, cart, orders: orders.items };
}

export function updateQuantity(productId: string, quantity: number) {
  const path = `/api/cart/items/${encodeURIComponent(productId)}`;
  return request<Cart>(path, quantity === 0
    ? { method: "DELETE" }
    : {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ quantity }),
    });
}

export function placeOrder() {
  return request<Checkout>("/api/orders", { method: "POST" });
}

export function updateOrderStatus(orderId: number, status: OrderStatus) {
  return request<Order>(`/api/orders/${orderId}/status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
}

export function sendChat(messages: ChatMessage[], signal: AbortSignal) {
  return request<ChatReply>("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ messages }),
    signal,
  });
}

export function errorMessage(error: unknown) {
  if (error instanceof TypeError) return "Сервер недоступен. Попробуйте ещё раз.";
  return error instanceof Error ? error.message : "Не удалось выполнить запрос.";
}
