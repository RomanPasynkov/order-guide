export interface Product {
  id: string;
  name: string;
  description: string;
  category: string;
  priceKopecks: number;
  imageUrl: string | null;
}

export interface OrderLine {
  productId: string;
  name: string;
  quantity: number;
  unitPriceKopecks: number;
  lineTotalKopecks: number;
}

export interface Cart {
  items: OrderLine[];
  totalKopecks: number;
}

export const ORDER_STATUSES = ["accepted", "courier_assigned"] as const;
export type OrderStatus = typeof ORDER_STATUSES[number];

export interface Order extends Cart {
  id: number;
  status: OrderStatus;
  createdAt: string;
}

export interface Collection<T> {
  items: T[];
}

export interface Checkout {
  order: Order;
  cart: Cart;
}

export const CHAT_INPUT_LIMIT = 4000;
export const CHAT_REPLY_CONTEXT_LIMIT = 12000;
export const CHAT_HISTORY_TURNS = 6;
export const CHAT_PRODUCT_LIMIT = 3;
export const MAX_CHAT_PRODUCTS = 10;
export const MAX_CHAT_LOOKUPS = 5;
export const MAX_CHAT_HISTORY_PRODUCTS = MAX_CHAT_LOOKUPS * CHAT_PRODUCT_LIMIT;

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
  productIds?: string[];
}

export type ChatBlock =
  | { type: "text"; text: string }
  | { type: "products"; products: Product[] }
  | { type: "categories"; categories: string[] };

export interface ChatReply {
  blocks: ChatBlock[];
}

export type ChatEvent =
  | { type: "products"; products: Product[] }
  | { type: "text_delta"; delta: string }
  | { type: "reply"; reply: ChatReply }
  | { type: "error"; code: string; message: string };
