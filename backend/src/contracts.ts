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

export interface Order extends Cart {
  id: number;
  status: "accepted" | "courier_assigned";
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

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface ChatReply {
  answer: string;
}
