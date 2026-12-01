import type { Cart, ChatEvent, ChatMessage, ChatReply, Checkout, Collection, Order, OrderStatus, Product } from "../../backend/src/contracts";

async function checkedFetch(path: string, options?: RequestInit): Promise<Response> {
  const response = await fetch(path, options);
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { message?: string } | null;
    throw new Error(body?.message ?? "Сервер недоступен. Попробуйте ещё раз.");
  }
  return response;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  return await (await checkedFetch(path, options)).json() as T;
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

export async function sendChat(
  messages: ChatMessage[], signal: AbortSignal,
  updates: { onProducts: (products: Product[]) => void; onTextDelta: (delta: string) => void },
): Promise<ChatReply> {
  const response = await checkedFetch("/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
    body: JSON.stringify({ messages }),
    signal,
  });
  if (!response.headers.get("content-type")?.includes("application/x-ndjson")) return await response.json() as ChatReply;

  const reader = response.body?.pipeThrough(new TextDecoderStream()).getReader();
  if (!reader) throw new Error("Сервер не вернул ответ консультанта.");
  let buffer = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        const event = JSON.parse(line) as ChatEvent;
        if (event.type === "products") updates.onProducts(event.products);
        if (event.type === "text_delta") updates.onTextDelta(event.delta);
        if (event.type === "reply") return event.reply;
        if (event.type === "error") throw new Error(event.message);
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  throw new Error("Соединение прервалось до ответа консультанта.");
}

export function errorMessage(error: unknown) {
  if (error instanceof TypeError) return "Сервер недоступен. Попробуйте ещё раз.";
  return error instanceof Error ? error.message : "Не удалось выполнить запрос.";
}
