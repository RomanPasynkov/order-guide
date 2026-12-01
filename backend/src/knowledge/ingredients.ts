import { readFileSync } from "node:fs";

export interface IngredientGroup {
  id: string;
  title: string;
  aliases: string[];
  terms: string[];
  likely: string[];
  text: string;
}

export interface IngredientNote {
  id: string;
  title: string;
  text: string;
}

export interface Glossary {
  groups: IngredientGroup[];
  ingredients: IngredientNote[];
}

export interface Contains {
  group: string;
  items: string[];
  likely: boolean;
}

export interface ProductFacts {
  details: string;
  contains: Contains[];
  complete: boolean;
  sources: string[];
}

export function loadGlossary(dataDir: URL): Glossary {
  return JSON.parse(readFileSync(new URL("ingredients.json", dataDir), "utf8")) as Glossary;
}

export function normalize(text: string): string {
  return text.normalize("NFC").toLowerCase().replaceAll("ё", "е");
}

function hasTerm(text: string, terms: string[]): boolean {
  return terms.some((term) => text.includes(term));
}

export function detectContains(text: string, groups: IngredientGroup[]): Contains[] {
  const items = [...new Set(normalize(text).split(/(?:[,.](?!\d)|[;:()])+|\s+\+\s+/u).map((item) => item.trim()).filter(Boolean))];
  return groups.flatMap((group) => {
    const certain = items.filter((item) => hasTerm(item, group.terms));
    const likely = items.filter((item) => !certain.includes(item) && hasTerm(item, group.likely));
    const found = certain.length ? certain : likely;
    return found.length ? [{ group: group.title, items: found.slice(0, 3), likely: !certain.length }] : [];
  });
}

export function describeContains(contains: Contains[]): { contains: string; possibly: string } {
  const text = (likely: boolean) => contains.filter((entry) => entry.likely === likely)
    .map(({ group, items }) => `${group.toLowerCase()} (${items.join(", ")})`).join("; ");
  return { contains: text(false), possibly: text(true) };
}
