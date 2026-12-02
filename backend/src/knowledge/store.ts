import type { DatabaseSync } from "node:sqlite";
import type { Product } from "../contracts.ts";
import { dimensions } from "../embeddings/model.ts";
import { normalize } from "./ingredients.ts";
import type { ProductFacts } from "./ingredients.ts";

export type Variant = "article" | "fragment";
export type ProductField = "name" | "composition" | "semantic" | "full";
export interface SearchLimits {
  rules: number;
  products: number;
}

export interface MenuFilters {
  exactQuery?: string;
  categories?: string[];
  nameTerms?: string[];
  maxPriceKopecks?: number;
  belowPriceKopecks?: number;
  sortByPrice?: boolean;
  excludeProductIds?: string[];
  includeGroups?: string[];
  excludeGroups?: string[];
  includeIngredients?: string[];
  excludeIngredients?: string[];
}

export interface RuleDocument {
  id: string;
  articleId: string;
  variant: Variant;
  title: string;
  text: string;
}

export interface KnowledgeArticle {
  id: string;
  title: string;
  sections: Pick<RuleDocument, "id" | "title" | "text">[];
}

export type SearchDocument = {
  id: string;
  sourceId: string;
  title: string;
  text: string;
} & (
  | { sourceType: "rule"; variant: "fragment" }
  | { sourceType: "product"; variant: ProductField }
  | { sourceType: "ingredient"; variant: "entry" }
);

export interface SearchContext {
  rules: (RuleDocument & { score: number })[];
  products: (Product & { field: ProductField; score: number })[];
}

export type FactProduct = Product & { facts: ProductFacts };
export type RankedProduct = FactProduct & { field: ProductField; score: number };

interface FactColumns {
  details: string | null;
  contains: string | null;
  complete: number | null;
  sources: string | null;
}

function withFacts<T extends Product>({ details, contains, complete, sources, ...product }: T & FactColumns) {
  const facts: ProductFacts = details === null
    ? { details: "", contains: [], complete: false, sources: [] }
    : { details, contains: JSON.parse(contains ?? "[]"), complete: complete === 1, sources: JSON.parse(sources ?? "[]") };
  return { ...product, facts };
}

function vectorBlob(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

const embeddingColumn = `embedding BLOB NOT NULL CHECK (typeof(embedding) = 'blob' AND length(embedding) = ${dimensions * 4})`;

function transaction(db: DatabaseSync, work: () => void) {
  db.exec("BEGIN IMMEDIATE");
  try {
    work();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function tableExists(db: DatabaseSync, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
}

function prepareSearchInsert(db: DatabaseSync) {
  const rule = db.prepare("INSERT INTO rule_search_entries (id, article_id, title, text, embedding) VALUES (?, ?, ?, ?, ?)");
  const product = db.prepare("INSERT INTO product_search_entries (product_id, field, text, embedding) VALUES (?, ?, ?, ?)");
  const ingredient = db.prepare("INSERT INTO ingredient_search_entries (id, title, text, embedding) VALUES (?, ?, ?, ?)");

  return (entry: SearchDocument, embedding: Uint8Array) => {
    switch (entry.sourceType) {
      case "rule": return rule.run(entry.id, entry.sourceId, entry.title, entry.text, embedding);
      case "product": return product.run(entry.sourceId, entry.variant, entry.text, embedding);
      case "ingredient": return ingredient.run(entry.id, entry.title, entry.text, embedding);
    }
  };
}

function initializeSearchTables(db: DatabaseSync) {
  transaction(db, () => {
    if (!tableExists(db, "rule_search_entries") && tableExists(db, "product_search_entries")) {
      db.exec("ALTER TABLE product_search_entries RENAME TO legacy_product_search_entries");
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS rule_search_entries (
        id TEXT PRIMARY KEY NOT NULL,
        article_id TEXT NOT NULL,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        ${embeddingColumn}
      );
      CREATE TABLE IF NOT EXISTS product_search_entries (
        product_id TEXT NOT NULL REFERENCES products(id),
        field TEXT NOT NULL CHECK (field IN ('name', 'composition', 'semantic', 'full')),
        text TEXT NOT NULL,
        ${embeddingColumn},
        PRIMARY KEY (product_id, field)
      );
      CREATE TABLE IF NOT EXISTS ingredient_search_entries (
        id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL,
        text TEXT NOT NULL,
        ${embeddingColumn}
      );
      CREATE TABLE IF NOT EXISTS product_facts (
        product_id TEXT PRIMARY KEY NOT NULL,
        details TEXT NOT NULL,
        contains TEXT NOT NULL,
        complete INTEGER NOT NULL CHECK (complete IN (0, 1)),
        sources TEXT NOT NULL
      );
    `);
    if (!tableExists(db, "search_entries")) return;

    const hasBinary = tableExists(db, "search_vectors")
      && !!db.prepare("SELECT 1 FROM pragma_table_info('search_entries') WHERE name = 'vector_row'").get();
    const legacy = db.prepare(`
      SELECT e.id, e.source_type AS sourceType, e.source_id AS sourceId, e.variant, e.title, e.text,
             COALESCE(${hasBinary ? "v.embedding" : "NULL"}, e.embedding) AS previous
      FROM search_entries e ${hasBinary ? "LEFT JOIN search_vectors v USING (vector_row)" : ""}
      WHERE e.source_type <> 'rule' OR e.variant = 'fragment'
    `);
    const insert = prepareSearchInsert(db);
    for (const { previous, ...entry } of legacy.iterate()) {
      let embedding: unknown = previous;
      if (typeof previous === "string") {
        const values: unknown = JSON.parse(previous);
        if (!Array.isArray(values) || values.length !== dimensions || !values.every(Number.isFinite)) {
          throw new Error(`Невозможно перенести сохранённый вектор ${entry.id}.`);
        }
        embedding = vectorBlob(Float32Array.from(values));
      }
      if (!(embedding instanceof Uint8Array)) throw new Error(`Вектор ${entry.id} отсутствует.`);
      insert(entry as unknown as SearchDocument, embedding);
    }
    db.exec(`
      DROP TABLE IF EXISTS search_vectors;
      DROP TABLE IF EXISTS search_index;
      DROP TABLE search_entries;
    `);
  });
}

const nameMatch = `coalesce((SELECT max(order_guide_name_match(p.name, term.value))
  FROM json_each(o.filters, '$.nameTerms') term), 0)`;

const menuConditions = `
  (NOT EXISTS (SELECT 1 FROM json_each(o.filters, '$.categories'))
   OR p.category IN (SELECT value FROM json_each(o.filters, '$.categories')))
  AND (NOT EXISTS (SELECT 1 FROM json_each(o.filters, '$.nameTerms')) OR ${nameMatch} > 0)
  AND (json_extract(o.filters, '$.maxPriceKopecks') IS NULL
       OR p.price_kopecks <= json_extract(o.filters, '$.maxPriceKopecks'))
  AND (json_extract(o.filters, '$.belowPriceKopecks') IS NULL
       OR p.price_kopecks < json_extract(o.filters, '$.belowPriceKopecks'))
  AND p.id NOT IN (SELECT value FROM json_each(o.filters, '$.excludeProductIds'))
  AND NOT EXISTS (
    SELECT 1 FROM json_each(o.filters, '$.includeGroups') g
    WHERE NOT EXISTS (SELECT 1 FROM json_each(f.contains) c
                      WHERE json_extract(c.value, '$.group') = g.value AND json_extract(c.value, '$.likely') = 0)
  )
  AND NOT EXISTS (
    SELECT 1 FROM json_each(o.filters, '$.excludeGroups') g
    WHERE coalesce(f.details, '') = '' OR EXISTS (SELECT 1 FROM json_each(f.contains) c
                                                 WHERE json_extract(c.value, '$.group') = g.value)
  )
  AND NOT EXISTS (
    SELECT 1 FROM json_each(o.filters, '$.includeIngredients') t
    WHERE coalesce(f.details, '') = '' OR instr(order_guide_normalize(p.name || ' ' || f.details), t.value) = 0
  )
  AND NOT EXISTS (
    SELECT 1 FROM json_each(o.filters, '$.excludeIngredients') t
    WHERE coalesce(f.details, '') = '' OR instr(order_guide_normalize(p.name || ' ' || f.details), t.value) > 0
  )
`;

function registerSqlNormalization(db: DatabaseSync) {
  db.function("order_guide_normalize", { deterministic: true }, (value) => normalize(String(value ?? "")));
  const nameWords = (value: unknown) => normalize(String(value ?? "")).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  db.function("order_guide_name_match", { deterministic: true }, (value, term) => {
    const name = nameWords(value);
    const phrase = nameWords(term);
    if (!phrase) return 0;
    if (name === phrase) return 2;
    return Number(` ${name} `.includes(` ${phrase} `));
  });
}

export function prepareSqlSearch(db: DatabaseSync) {
  registerSqlNormalization(db);
  const findRules = db.prepare(`
    SELECT id, article_id AS articleId, 'fragment' AS variant, title, text, 1 - vec_distance_cosine(embedding, ?) AS score
    FROM rule_search_entries
    ORDER BY score DESC, id LIMIT ?
  `);
  const findIngredients = db.prepare(`
    SELECT id, title, text, 1 - vec_distance_cosine(embedding, ?) AS score
    FROM ingredient_search_entries
    ORDER BY score DESC, id LIMIT ?
  `);
  const rankedProducts = `
    WITH options AS (SELECT json(?) AS filters, ? AS query_embedding),
    exact AS MATERIALIZED (
      SELECT p.id FROM products p CROSS JOIN options o
      WHERE order_guide_normalize(p.name) = json_extract(o.filters, '$.exactQuery')
    ),
    scores AS MATERIALIZED (
      SELECT p.id AS product_id, coalesce(e.field, 'name') AS field,
             CASE WHEN o.query_embedding IS NULL THEN 0 ELSE 1 - vec_distance_cosine(e.embedding, o.query_embedding) END AS score
      FROM products p CROSS JOIN options o
      LEFT JOIN product_search_entries e ON e.product_id = p.id AND o.query_embedding IS NOT NULL
      LEFT JOIN product_facts f ON f.product_id = p.id
      WHERE ${menuConditions}
        AND (o.query_embedding IS NULL OR e.product_id IS NOT NULL)
        AND (NOT EXISTS (SELECT 1 FROM exact) OR p.id IN (SELECT id FROM exact))
    ),
    ranked AS (
      SELECT *, row_number() OVER (PARTITION BY product_id ORDER BY score DESC, field) AS rank
      FROM scores
    )
    SELECT p.id, p.name, p.category, p.description, p.price_kopecks AS priceKopecks,
           p.image_url AS imageUrl, r.field, r.score, f.details, f.contains, f.complete, f.sources
    FROM ranked r JOIN products p ON p.id = r.product_id
    LEFT JOIN product_facts f ON f.product_id = p.id CROSS JOIN options o
    WHERE r.rank = 1
    ORDER BY CASE WHEN json_extract(o.filters, '$.sortByPrice') THEN p.price_kopecks ELSE 0 END,
      CASE WHEN json_array_length(o.filters, '$.categories') > 1
      THEN row_number() OVER (PARTITION BY p.category ORDER BY r.score DESC, p.id) ELSE 0 END,
      r.score DESC, p.id
  `;
  const findProducts = db.prepare(`${rankedProducts} LIMIT ?`);

  function read<T>(work: () => T): T {
    db.exec("BEGIN");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  const ranked = (rows: unknown[]) => (rows as (RankedProduct & FactColumns)[]).map((row) => withFacts(row));

  return {
    search(vector: Float32Array, limits: SearchLimits = { rules: 3, products: 5 }): SearchContext {
      const parameter = vectorBlob(vector);
      return read(() => ({
        rules: findRules.all(parameter, limits.rules) as unknown as SearchContext["rules"],
        products: ranked(findProducts.all("{}", parameter, limits.products)).map(({ facts: _facts, ...product }) => product),
      }));
    },
    rules(vector: Float32Array, limit: number): SearchContext["rules"] {
      return findRules.all(vectorBlob(vector), limit) as unknown as SearchContext["rules"];
    },
    ingredients(vector: Float32Array, limit: number) {
      return findIngredients.all(vectorBlob(vector), limit) as unknown as { id: string; title: string; text: string; score: number }[];
    },
    menu(vector: Float32Array | null, limit: number, filters: MenuFilters = {}): RankedProduct[] {
      return ranked(findProducts.all(JSON.stringify(filters), vector ? vectorBlob(vector) : null, limit));
    },
  };
}

export function openKnowledgeStore(db: DatabaseSync) {
  initializeSearchTables(db);
  registerSqlNormalization(db);
  const listProducts = db.prepare(`
    WITH options AS (SELECT json(?) AS filters)
    SELECT p.id, p.name, p.category, p.description, p.price_kopecks AS priceKopecks,
           p.image_url AS imageUrl, f.details, f.contains, f.complete, f.sources,
           count(*) OVER () AS totalMatches
    FROM products p CROSS JOIN options o LEFT JOIN product_facts f ON f.product_id = p.id
    WHERE ${menuConditions}
    ORDER BY CASE WHEN json_extract(o.filters, '$.sortByPrice') THEN p.price_kopecks ELSE 0 END,
      ${nameMatch} DESC, p.id
    LIMIT ?
  `);
  const readProducts = db.prepare(`
    SELECT p.id, p.name, p.category, p.description, p.price_kopecks AS priceKopecks, p.image_url AS imageUrl,
           f.details, f.contains, f.complete, f.sources
    FROM products p LEFT JOIN product_facts f ON f.product_id = p.id
    WHERE p.id IN (SELECT value FROM json_each(?))
  `);
  const size = db.prepare(`
    SELECT (SELECT count(*) FROM rule_search_entries) AS fragments,
           (SELECT count(*) FROM product_search_entries) AS products,
           (SELECT count(*) FROM ingredient_search_entries) AS ingredients
  `);
  return {
    counts: () => size.get() as { fragments: number; products: number; ingredients: number },
    listMenu(filters: MenuFilters, limit: number): { items: FactProduct[]; totalMatches: number } {
      const rows = listProducts.all(JSON.stringify(filters), Math.max(1, limit)) as unknown as
        (Product & FactColumns & { totalMatches: number })[];
      return {
        items: rows.slice(0, limit).map(({ totalMatches: _total, ...product }) => withFacts(product)),
        totalMatches: rows[0]?.totalMatches ?? 0,
      };
    },
    products(ids: string[]): FactProduct[] {
      const rows = (readProducts.all(JSON.stringify(ids)) as unknown as (Product & FactColumns)[]).map((row) => withFacts(row));
      const byId = new Map(rows.map((row) => [row.id, row]));
      return ids.flatMap((id) => byId.get(id) ?? []);
    },
    replace(entries: SearchDocument[], embeddings: Float32Array[], facts: Map<string, ProductFacts>) {
      if (entries.length !== embeddings.length) throw new Error("Количество поисковых записей и векторов различается.");
      const insert = prepareSearchInsert(db);
      const insertFacts = db.prepare("INSERT INTO product_facts VALUES (?, ?, ?, ?, ?)");
      transaction(db, () => {
        db.exec("DELETE FROM rule_search_entries; DELETE FROM product_search_entries; DELETE FROM ingredient_search_entries; DELETE FROM product_facts;");
        for (const [position, entry] of entries.entries()) {
          insert(entry, vectorBlob(embeddings[position]));
        }
        for (const [id, fact] of facts) {
          insertFacts.run(id, fact.details, JSON.stringify(fact.contains), fact.complete ? 1 : 0, JSON.stringify(fact.sources));
        }
      });
    },
  };
}
