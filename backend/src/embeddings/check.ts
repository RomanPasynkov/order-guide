import { dimensions, dot, loadEmbedder, modelName } from "./model.ts";

try {
  console.log(`Загрузка ${modelName} (CPU, q8)…`);
  const embedder = await loadEmbedder(process.argv.includes("--offline"));

  try {
    const [query] = await embedder.encode("query", ["Я указал старый адрес в заказе. Что делать?"]);
    const [relevant, unrelated] = await embedder.encode("passage", [
      "Изменение адреса доставки после оформления заказа.",
      "Пицца с томатами, сыром и грибами.",
    ]);
    const relevantScore = dot(query, relevant);
    const unrelatedScore = dot(query, unrelated);
    if (relevantScore <= unrelatedScore) {
      throw new Error("Тестовый запрос должен быть ближе к тексту про смену адреса.");
    }
    console.log(`Готово: 3 нормированных вектора по ${dimensions} чисел.`);
    console.log(`Сходство со сменой адреса: ${relevantScore.toFixed(4)}, с описанием пиццы: ${unrelatedScore.toFixed(4)}.`);
  } finally {
    await embedder.dispose();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Не удалось проверить модель эмбеддингов.");
  process.exitCode = 1;
}
