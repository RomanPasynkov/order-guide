import assert from "node:assert/strict";
import { test } from "node:test";
import { dimensions } from "../src/embeddings/model.ts";
import { openKnowledgeStore, prepareSqlSearch } from "../src/knowledge/store.ts";
import type { SearchDocument } from "../src/knowledge/store.ts";
import { openProjectShop } from "../src/project-shop.ts";

const productId = "78edd5bbcfcbe9764000b72d";
const vector = new Float32Array(dimensions);
vector[0] = 1;
const blob = Buffer.from(vector.buffer);

for (const type of ["BLOB", "TEXT"]) {
  test(`splits a legacy ${type} index and preserves catalog and orders on reopen`, (t) => {
    const shop = openProjectShop({ ORDER_GUIDE_DB: ":memory:" });
    t.after(() => shop.close());
    const { db } = shop;
    const orders = db.prepare("SELECT * FROM orders ORDER BY id").all();
    const catalog = shop.menu();
    db.exec(`CREATE TABLE search_entries (
      id TEXT PRIMARY KEY, source_type TEXT, source_id TEXT, variant TEXT, title TEXT,
      text TEXT, embedding ${type}
    )`);
    const insert = db.prepare("INSERT INTO search_entries VALUES (?, ?, ?, ?, ?, ?, ?)");
    const legacyVector = type === "TEXT" ? JSON.stringify([...vector]) : blob;
    insert.run("demo-payment", "rule", "checkout", "fragment", "Демо-оплата", "Деньги не списываются", legacyVector);
    insert.run("checkout", "rule", "checkout", "article", "Заказы", "Целая статья", legacyVector);
    insert.run("product:name", "product", productId, "name", "Блюдо", "Название", legacyVector);
    insert.run("product:full", "product", productId, "full", "Блюдо", "Полный текст", legacyVector);
    insert.run("ingredient:rice", "ingredient", "rice", "entry", "Рис", "Справка", legacyVector);

    assert.deepEqual({ ...openKnowledgeStore(db).counts() }, { fragments: 1, products: 2, ingredients: 1 });
    assert.deepEqual({ ...openKnowledgeStore(db).counts() }, { fragments: 1, products: 2, ingredients: 1 });
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'search_entries'").get(), undefined);
    assert.deepEqual(Buffer.from(db.prepare("SELECT embedding FROM rule_search_entries").get()?.embedding as Uint8Array), blob);
    assert.equal(db.prepare("SELECT article_id FROM rule_search_entries WHERE id = 'demo-payment'").get()?.article_id, "checkout");
    assert.deepEqual(db.prepare("SELECT * FROM orders ORDER BY id").all(), orders);
    assert.deepEqual(shop.menu(), catalog);

    db.function("vec_distance_cosine", (_left, _right) => 0);
    const search = prepareSqlSearch(db);
    assert.deepEqual(search.rules(vector, 3).map(({ id }) => id), ["demo-payment"]);
    assert.deepEqual(search.menu(vector, 5).map(({ id }) => id), [productId]);
    assert.deepEqual(search.ingredients(vector, 2).map(({ id }) => id), ["ingredient:rice"]);
  });
}

test("an invalid product reference rolls back a rebuild across all search tables", (t) => {
  const shop = openProjectShop({ ORDER_GUIDE_DB: ":memory:" });
  t.after(() => shop.close());
  const store = openKnowledgeStore(shop.db);
  const rule: SearchDocument = {
    id: "demo-payment", sourceId: "checkout", sourceType: "rule", variant: "fragment",
    title: "Демо-оплата", text: "Деньги не списываются",
  };
  store.replace([rule], [vector], new Map());

  const product: SearchDocument = {
    id: "bad", sourceId: "missing", sourceType: "product", variant: "name", title: "Блюдо", text: "Название",
  };
  assert.throws(() => store.replace([{ ...rule, id: "replacement" }, product], [vector, vector], new Map()), /FOREIGN KEY/u);
  assert.deepEqual({ ...store.counts() }, { fragments: 1, products: 0, ingredients: 0 });
  assert.equal(shop.db.prepare("SELECT id FROM rule_search_entries").get()?.id, "demo-payment");
});
