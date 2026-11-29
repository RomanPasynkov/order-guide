import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import staticFiles from "@fastify/static";
import Fastify from "fastify";
import type { Product } from "./contracts.ts";
import { registerChatRoute } from "./llm/chat-route.ts";
import { defaultApiPort, localHost, readPort, readProjectEnvironment } from "./local-environment.ts";
import { openShop, ShopError } from "./shop.ts";

const data = new URL("../../data/", import.meta.url);
const env = readProjectEnvironment();
const dbFile = env.ORDER_GUIDE_DB ?? fileURLToPath(new URL("order-guide.sqlite", data));
const port = readPort(env, "ORDER_GUIDE_API_PORT", defaultApiPort);
if (dbFile !== ":memory:") mkdirSync(dirname(dbFile), { recursive: true });

const menu = JSON.parse(readFileSync(new URL("menu.seed.json", data), "utf-8")) as Product[];
const shop = openShop(dbFile, menu);
const app = Fastify({
  ajv: { customOptions: { coerceTypes: false } },
});

app.addHook("onClose", async () => shop.close());
app.setErrorHandler((error, request, reply) => {
  if (error instanceof ShopError) {
    return reply.code(error.statusCode).send({ code: error.code, message: error.message });
  }
  if (error instanceof Error && "statusCode" in error && typeof error.statusCode === "number"
      && error.statusCode >= 400 && error.statusCode < 500) {
    return reply.code(error.statusCode).send({ code: "invalid_request", message: "Проверьте данные запроса." });
  }
  console.error(request.method, error);
  return reply.code(500).send({ code: "internal_error", message: "Не удалось обработать запрос." });
});

app.get("/api/menu", () => ({ items: shop.menu() }));
app.get("/api/cart", () => shop.cart());
app.put<{ Params: { productId: string }; Body: { quantity: number } }>(
  "/api/cart/items/:productId",
  {
    schema: {
      body: {
        type: "object",
        required: ["quantity"],
        properties: { quantity: { type: "integer" } },
      },
    },
  },
  (request) => shop.setQuantity(request.params.productId, request.body.quantity),
);
app.delete<{ Params: { productId: string } }>(
  "/api/cart/items/:productId",
  (request) => shop.removeItem(request.params.productId),
);
app.get("/api/orders", () => ({ items: shop.orders() }));
app.post("/api/orders", (_request, reply) => reply.code(201).send(shop.checkout()));
registerChatRoute(app);

await app.register(staticFiles, {
  root: fileURLToPath(new URL("menu-images/", data)),
  prefix: "/media/",
  decorateReply: false,
});

const web = new URL("../../frontend/dist/", import.meta.url);
if (existsSync(new URL("index.html", web))) {
  await app.register(staticFiles, { root: fileURLToPath(web) });
  app.get("/orders", (_request, reply) => reply.sendFile("index.html"));
  app.get("/chat", (_request, reply) => reply.sendFile("index.html"));
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close().catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
  });
}

try {
  const address = await app.listen({ host: localHost, port });
  console.log(`OrderGuide API: ${address}`);
} catch (error) {
  console.error(error);
  await app.close();
  process.exitCode = 1;
}
