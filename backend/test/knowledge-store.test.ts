import assert from "node:assert/strict";
import { test } from "node:test";
import { dimensions } from "../src/embeddings/model.ts";
import { normalize } from "../src/knowledge/ingredients.ts";
import type { ProductFacts } from "../src/knowledge/ingredients.ts";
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

test("menu search applies the explicit conditions before choosing the first cards", (t) => {
  const shop = openProjectShop({ ORDER_GUIDE_DB: ":memory:" });
  t.after(() => shop.close());
  const store = openKnowledgeStore(shop.db);
  const dishes = ["Шницель", "Паста карбонара", "Пицца Мясная", "Сок 1л"].map((name) => {
    const product = shop.menu().find((item) => item.name === name);
    assert.ok(product, name);
    return product;
  });
  const facts = new Map<string, ProductFacts>(dishes.map(({ id, name, description }) => [id, {
    details: description, complete: true, sources: [],
    contains: [
      ...(name !== "Сок 1л" ? [{ group: "Мясо", items: [], likely: false }] : []),
      ...(["Шницель", "Пицца Мясная"].includes(name) ? [{ group: "Курица", items: [], likely: false }] : []),
    ],
  }]));
  store.replace(dishes.map(({ id, name }) => ({ id, sourceId: id, sourceType: "product", variant: "name", title: name, text: name })),
    dishes.map(() => vector), facts);
  shop.db.function("vec_distance_cosine", (_left, _right) => 0);
  const search = prepareSqlSearch(shop.db);
  assert.deepEqual(search.menu(vector, 1, { categories: ["Горячие блюда"], maxPriceKopecks: 50_000, includeGroups: ["Мясо"], excludeGroups: ["Курица"] })
    .map(({ name }) => name), ["Паста карбонара"]);
  assert.deepEqual(search.menu(vector, 5, { excludeIngredients: [normalize("КУРИНОЕ ФИЛЕ")], exactQuery: normalize("Шницель") }), []);
  assert.deepEqual(search.menu(vector, 5, { exactQuery: normalize("Шницель") }).map(({ name }) => name), ["Шницель"]);
  assert.deepEqual(new Set(search.menu(vector, 2, { categories: ["Горячие блюда", "Напитки"] }).map(({ category }) => category)),
    new Set(["Горячие блюда", "Напитки"]));
});

test("structured price search works without embeddings and excludes equal prices before limiting", (t) => {
  const shop = openProjectShop({ ORDER_GUIDE_DB: ":memory:" });
  t.after(() => shop.close());
  openKnowledgeStore(shop.db);
  shop.db.function("vec_distance_cosine", (_left, _right) => assert.fail("Price-only lookup must not compute distance"));
  const search = prepareSqlSearch(shop.db);
  const filters = { categories: ["Обеды"], sortByPrice: true };
  const reference = shop.menu().find(({ name }) => name === "Обед №4");
  assert.ok(reference);
  const below = search.menu(null, 2, { ...filters, belowPriceKopecks: 59_900 });
  assert.deepEqual(new Set(below.map(({ name }) => name)), new Set(["Обед №3", "Обед №4"]));
  assert.deepEqual(search.menu(null, 1, { ...filters, belowPriceKopecks: 59_900, excludeProductIds: [reference.id] })
    .map(({ name }) => name), ["Обед №3"]);
  assert.deepEqual(search.menu(null, 5, { ...filters, belowPriceKopecks: 49_900 }), []);
  assert.deepEqual(search.menu(null, 5, { ...filters, maxPriceKopecks: 49_900 })
    .map(({ priceKopecks }) => priceKopecks), [49_900, 49_900]);
  assert.deepEqual(search.menu(null, 4, filters).map(({ priceKopecks }) => priceKopecks), [49_900, 49_900, 59_900, 59_900]);
});

test("an exact list counts all eligible catalog positions before applying the page limit", (t) => {
  const shop = openProjectShop({ ORDER_GUIDE_DB: ":memory:" });
  t.after(() => shop.close());
  const store = openKnowledgeStore(shop.db);
  const filters = { categories: ["Напитки"], maxPriceKopecks: 20_000 };
  const expected = shop.menu().filter(({ category, priceKopecks }) => category === "Напитки" && priceKopecks <= 20_000);
  assert.equal(expected.length, 9);
  const first = store.listMenu(filters, 5);
  assert.equal(first.totalMatches, 9);
  assert.equal(first.items.length, 5);
  const second = store.listMenu({ ...filters, excludeProductIds: first.items.map(({ id }) => id) }, 5);
  assert.equal(second.totalMatches, 4);
  assert.equal(second.items.length, 4);
  assert.deepEqual(new Set([...first.items, ...second.items].map(({ id }) => id)), new Set(expected.map(({ id }) => id)));
  assert.deepEqual(store.listMenu(filters, 0), { items: [], totalMatches: 9 });
  assert.deepEqual(store.listMenu({ ...filters, maxPriceKopecks: 0 }, 5), { items: [], totalMatches: 0 });
});

test("named alternatives match whole words before the result is counted or limited", (t) => {
  const shop = openProjectShop({ ORDER_GUIDE_DB: ":memory:" });
  t.after(() => shop.close());
  const store = openKnowledgeStore(shop.db);
  const mors = store.listMenu({ nameTerms: ["компот", "морс"] }, 1);
  assert.equal(mors.totalMatches, 2);
  assert.equal(mors.items[0].category, "Напитки");
  const priced = store.listMenu({ nameTerms: ["кола", "морс"], maxPriceKopecks: 20_000, sortByPrice: true }, 4);
  assert.equal(priced.totalMatches, 4);
  assert.deepEqual(priced.items.map(({ priceKopecks }) => priceKopecks), [11_000, 11_000, 14_000, 19_000]);
  assert.deepEqual(store.listMenu({ nameTerms: ["Клюквенный морс", "морс"] }, 1).items.map(({ name }) => name), ["Клюквенный морс"]);
});
