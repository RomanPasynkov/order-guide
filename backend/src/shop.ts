import { DatabaseSync } from "node:sqlite";
import type { Cart, Checkout, Order, OrderLine, OrderStatus, Product } from "./contracts.ts";

type OrderHeader = Pick<Order, "id" | "status" | "createdAt">;

export class ShopError extends Error {
  readonly statusCode: number;
  readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

const demoOrders = [
  {
    key: "demo-accepted",
    status: "accepted",
    createdAt: "2026-11-28T10:00:00Z",
    items: [["78edd5bbcfcbe9764000b72d", 1], ["60f93e1263fb836e2d30b125", 1]],
  },
  {
    key: "demo-courier",
    status: "courier_assigned",
    createdAt: "2026-11-28T10:15:00Z",
    items: [["36c919693226ed6f5e1747ca", 1]],
  },
] as const;

export function openShop(filename: string, catalog: Product[]) {
  const db = new DatabaseSync(filename);

  function transaction<T>(work: () => T): T {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 4000;

    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL,
      price_kopecks INTEGER NOT NULL CHECK (price_kopecks >= 0),
      image_url TEXT,
      display_order INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS cart_items (
      product_id TEXT PRIMARY KEY REFERENCES products(id),
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99)
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY,
      status TEXT NOT NULL CHECK (status IN ('accepted', 'courier_assigned')),
      created_at TEXT NOT NULL,
      seed_key TEXT UNIQUE
    );
    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY,
      order_id INTEGER NOT NULL REFERENCES orders(id),
      product_id TEXT NOT NULL REFERENCES products(id),
      name TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
      unit_price_kopecks INTEGER NOT NULL CHECK (unit_price_kopecks >= 0)
    );
    CREATE INDEX IF NOT EXISTS order_items_order_id ON order_items(order_id);
  `);

  const readProduct = db.prepare(`
    SELECT id, name, description, category, price_kopecks AS priceKopecks, image_url AS imageUrl
    FROM products WHERE id = ?
  `);
  const readMenuCategories = db.prepare(`
    SELECT category FROM products GROUP BY category ORDER BY min(display_order), category
  `);
  const writeOrder = db.prepare("INSERT INTO orders(status, created_at, seed_key) VALUES (?, ?, ?)");
  const writeOrderStatus = db.prepare(`
    UPDATE orders SET status = ? WHERE id = ?
    RETURNING id, status, created_at AS createdAt
  `);
  const writeOrderItem = db.prepare(`
    INSERT INTO order_items(order_id, product_id, name, quantity, unit_price_kopecks) VALUES (?, ?, ?, ?, ?)
  `);
  const readOrderItems = db.prepare(`
    SELECT product_id AS productId, name, quantity, unit_price_kopecks AS unitPriceKopecks,
           quantity * unit_price_kopecks AS lineTotalKopecks
    FROM order_items WHERE order_id = ? ORDER BY id
  `);

  function requireProduct(id: string): Product {
    const row = readProduct.get(id) as unknown as Product | undefined;
    if (!row) throw new ShopError(404, "product_not_found", "Блюдо не найдено.");
    return row;
  }

  try {
    transaction(() => {
      const saveProduct = db.prepare(`
        INSERT INTO products VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description,
          category = excluded.category, price_kopecks = excluded.price_kopecks,
          image_url = excluded.image_url, display_order = excluded.display_order
      `);
      catalog.forEach((product, index) => {
        saveProduct.run(
          product.id, product.name, product.description, product.category,
          product.priceKopecks, product.imageUrl, index,
        );
      });

      const hasOrder = db.prepare("SELECT id FROM orders WHERE seed_key = ?");
      for (const demo of demoOrders) {
        if (hasOrder.get(demo.key)) continue;
        const orderId = Number(writeOrder.run(demo.status, demo.createdAt, demo.key).lastInsertRowid);
        for (const [productId, quantity] of demo.items) {
          const product = requireProduct(productId);
          writeOrderItem.run(orderId, product.id, product.name, quantity, product.priceKopecks);
        }
      }
    });
  } catch (error) {
    db.close();
    throw error;
  }

  function totals(items: OrderLine[]): Cart {
    return { items, totalKopecks: items.reduce((sum, item) => sum + item.lineTotalKopecks, 0) };
  }

  function menu(): Product[] {
    return db.prepare(`
      SELECT id, name, description, category, price_kopecks AS priceKopecks, image_url AS imageUrl
      FROM products ORDER BY display_order
    `).all() as unknown as Product[];
  }

  function menuCategories(): string[] {
    return readMenuCategories.all().map((row) => String(row.category));
  }

  function cart(): Cart {
    const items = db.prepare(`
      SELECT p.id AS productId, p.name, c.quantity, p.price_kopecks AS unitPriceKopecks,
             c.quantity * p.price_kopecks AS lineTotalKopecks
      FROM cart_items c JOIN products p ON p.id = c.product_id ORDER BY c.rowid
    `).all() as unknown as OrderLine[];
    return totals(items);
  }

  function setQuantity(id: string, quantity: number): Cart {
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 99) {
      throw new ShopError(400, "invalid_quantity", "Количество должно быть от 1 до 99.");
    }
    return transaction(() => {
      requireProduct(id);
      db.prepare(`
        INSERT INTO cart_items VALUES (?, ?)
        ON CONFLICT(product_id) DO UPDATE SET quantity = excluded.quantity
      `).run(id, quantity);
      return cart();
    });
  }

  function removeItem(id: string): Cart {
    return transaction(() => {
      requireProduct(id);
      db.prepare("DELETE FROM cart_items WHERE product_id = ?").run(id);
      return cart();
    });
  }

  function describeOrder(row: OrderHeader): Order {
    return { ...row, ...totals(readOrderItems.all(row.id) as unknown as OrderLine[]) };
  }

  function orders(): Order[] {
    const rows = db.prepare(`
      SELECT id, status, created_at AS createdAt FROM orders ORDER BY created_at DESC, id DESC
    `).all() as unknown as OrderHeader[];

    return rows.map(describeOrder);
  }

  function setOrderStatus(id: number, status: OrderStatus): Order {
    if (!Number.isSafeInteger(id) || id < 1) {
      throw new ShopError(400, "invalid_order_id", "Проверьте номер заказа.");
    }
    return transaction(() => {
      const row = writeOrderStatus.get(status, id) as unknown as OrderHeader | undefined;
      if (!row) throw new ShopError(404, "order_not_found", "Заказ не найден.");
      return describeOrder(row);
    });
  }

  function checkout(): Checkout {
    return transaction(() => {
      const previousCart = cart();
      if (previousCart.items.length === 0) {
        throw new ShopError(409, "empty_cart", "Добавьте блюдо в корзину, чтобы оформить заказ.");
      }
      const createdAt = new Date().toISOString();
      const status = "accepted";
      const id = Number(writeOrder.run(status, createdAt, null).lastInsertRowid);
      for (const item of previousCart.items) {
        writeOrderItem.run(id, item.productId, item.name, item.quantity, item.unitPriceKopecks);
      }
      db.exec("DELETE FROM cart_items");
      return { order: { id, status, createdAt, ...previousCart }, cart: cart() };
    });
  }

  return { db, menu, menuCategories, cart, setQuantity, removeItem, orders, setOrderStatus, checkout, close: () => db.close() };
}
