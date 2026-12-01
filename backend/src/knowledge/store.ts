import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { Product } from "../contracts.ts";
import { dimensions } from "../embeddings/model.ts";

export type Variant = "article" | "fragment";
export type ProductField = "name" | "composition" | "semantic" | "full";
export interface SearchLimits {
  rules: number;
  products: number;
}

export interface RuleDocument {
  id: string;
  articleId: string;
  variant: Variant;
  title: string;
  text: string;
}

export type SearchDocument = {
  id: string;
  sourceId: string;
  title: string;
  text: string;
} & ({ sourceType: "rule"; variant: Variant } | { sourceType: "product"; variant: ProductField });

export interface SearchContext {
  rules: (RuleDocument & { score: number })[];
  products: (Product & { field: ProductField; score: number })[];
}

function vectorBlob(vector: Float32Array): Buffer {
  return Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
}

const searchColumns = `
  id TEXT PRIMARY KEY NOT NULL,
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  variant TEXT NOT NULL,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  embedding BLOB NOT NULL CHECK (typeof(embedding) = 'blob' AND length(embedding) = ${dimensions * 4}),
  CHECK ((source_type = 'rule' AND variant IN ('article', 'fragment')) OR
         (source_type = 'product' AND variant IN ('name', 'composition', 'semantic', 'full')))
`;

function hasLegacyEmbedding(db: DatabaseSync): boolean {
  return db.prepare("SELECT type FROM pragma_table_info('search_entries') WHERE name = 'embedding'").get()?.type === "TEXT";
}

function migrateSearchEntries(db: DatabaseSync) {
  if (!hasLegacyEmbedding(db)) return;

  db.exec("BEGIN IMMEDIATE");
  try {
    if (hasLegacyEmbedding(db)) {
      db.exec(`CREATE TABLE search_entries_next (${searchColumns})`);
      const hasBinary = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'search_vectors'").get();
      const legacy = db.prepare(`
        SELECT e.id, e.source_type, e.source_id, e.variant, e.title, e.text, e.embedding AS previous,
               ${hasBinary ? "v.embedding" : "NULL"} AS binary
        FROM search_entries e ${hasBinary ? "LEFT JOIN search_vectors v USING (vector_row)" : ""}
      `);
      const insert = db.prepare("INSERT INTO search_entries_next VALUES (?, ?, ?, ?, ?, ?, ?)");
      for (const { id, source_type, source_id, variant, title, text, previous, binary } of legacy.iterate()) {
        let embedding: SQLInputValue = binary;
        if (embedding === null) {
          const values: unknown = JSON.parse(String(previous));
          if (!Array.isArray(values) || values.length !== dimensions || !values.every(Number.isFinite)) {
            throw new Error(`Невозможно перенести сохранённый вектор ${id}.`);
          }
          embedding = vectorBlob(Float32Array.from(values));
        }
        insert.run(id, source_type, source_id, variant, title, text, embedding);
      }
      db.exec(`
        DROP TABLE IF EXISTS search_vectors;
        DROP TABLE IF EXISTS search_index;
        DROP TABLE search_entries;
        ALTER TABLE search_entries_next RENAME TO search_entries;
      `);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function prepareSqlSearch(db: DatabaseSync) {
  const findRules = db.prepare(`
    SELECT id, source_id AS articleId, variant, title, text, 1 - vec_distance_cosine(embedding, ?) AS score
    FROM search_entries WHERE source_type = 'rule' AND variant = ?
    ORDER BY score DESC, id LIMIT ?
  `);
  const findProducts = db.prepare(`
    WITH scores AS MATERIALIZED (
      SELECT source_id AS product_id, variant AS field, 1 - vec_distance_cosine(embedding, ?) AS score
      FROM search_entries WHERE source_type = 'product'
    ),
    ranked AS (
      SELECT *, row_number() OVER (PARTITION BY product_id ORDER BY score DESC, field) AS rank
      FROM scores
    )
    SELECT p.id, p.name, p.category, p.description, p.price_kopecks AS priceKopecks,
           p.image_url AS imageUrl, r.field, r.score
    FROM ranked r JOIN products p ON p.id = r.product_id WHERE r.rank = 1
    ORDER BY r.score DESC, p.id LIMIT ?
  `);

  return (vector: Float32Array, variant: Variant = "fragment", limits: SearchLimits = { rules: 3, products: 5 }): SearchContext => {
    const parameter = vectorBlob(vector);
    db.exec("BEGIN");
    try {
      const rules = findRules.all(parameter, variant, limits.rules) as unknown as SearchContext["rules"];
      const products = findProducts.all(parameter, limits.products) as unknown as SearchContext["products"];
      db.exec("COMMIT");
      return { rules, products };
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
}

export function openKnowledgeStore(db: DatabaseSync) {
  migrateSearchEntries(db);
  db.exec(`
    CREATE TABLE IF NOT EXISTS search_entries (${searchColumns});
    CREATE INDEX IF NOT EXISTS search_entries_type_variant ON search_entries(source_type, variant);
  `);
  const size = db.prepare(`
    SELECT (SELECT count(*) FROM search_entries WHERE source_type = 'rule' AND variant = 'fragment') AS fragments,
           (SELECT count(*) FROM search_entries WHERE source_type = 'rule' AND variant = 'article') AS articles,
           (SELECT count(*) FROM search_entries WHERE source_type = 'product') AS products
  `);
  return {
    counts: () => size.get() as { fragments: number; articles: number; products: number },
    replace(entries: SearchDocument[], embeddings: Float32Array[]) {
      const insert = db.prepare(`
        INSERT INTO search_entries (id, source_type, source_id, variant, title, text, embedding)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `);
      db.exec("BEGIN IMMEDIATE");
      try {
        db.exec("DELETE FROM search_entries;");
        for (const [position, entry] of entries.entries()) {
          insert.run(entry.id, entry.sourceType, entry.sourceId, entry.variant, entry.title,
            entry.text, vectorBlob(embeddings[position]));
        }
        const missing = db.prepare(`
          SELECT e.id FROM search_entries e LEFT JOIN products p ON p.id = e.source_id
          WHERE e.source_type = 'product' AND p.id IS NULL LIMIT 1
        `).get();
        if (missing) throw new Error(`Поисковая запись ${missing.id} ссылается на отсутствующий товар.`);
        db.exec("DROP TABLE IF EXISTS knowledge_entries; DROP TABLE IF EXISTS product_search_entries;");
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
