import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { pipeline } from "@huggingface/transformers";

const model = "Xenova/multilingual-e5-small";
const revision = "761b726dd34fb83930e26aab4e9ac3899aa1fa78";
const dimensions = 384;
const offline = process.argv.includes("--offline");
const cacheDir = fileURLToPath(new URL("../../../data/embedding-cache/", import.meta.url));
const cachedModel = join(cacheDir, model, revision);
const requiredFiles = ["config.json", "tokenizer_config.json", "tokenizer.json", "onnx/model_quantized.onnx"];

function dot(left: Float32Array, right: Float32Array): number {
  return left.reduce((sum, value, index) => sum + value * right[index], 0);
}

try {
  const useCache = requiredFiles.every((name) => existsSync(join(cachedModel, name)));
  if (offline && !useCache) {
    throw new Error("Кэш модели неполный. Сначала выполните npm run embeddings:check с доступом к сети.");
  }
  console.log(`Загрузка ${model} (CPU, q8${useCache ? ", локальный кэш" : ""})…`);
  const embed = await pipeline("feature-extraction", useCache ? cachedModel : model, {
    revision,
    dtype: "q8",
    device: "cpu",
    cache_dir: cacheDir,
    local_files_only: useCache,
  });

  try {
    const output = await embed([
      "query: Я указал старый адрес в заказе. Что делать?",
      "passage: Изменение адреса доставки после оформления заказа.",
      "passage: Пицца с томатами, сыром и грибами.",
    ], { pooling: "mean", normalize: true });

    if (output.dims.length !== 2 || output.dims[0] !== 3 || output.dims[1] !== dimensions
        || !(output.data instanceof Float32Array) || output.data.length !== 3 * dimensions) {
      throw new Error(`Ожидались три вектора по ${dimensions} чисел, получено [${output.dims.join(", ")}].`);
    }
    const query = output.data.subarray(0, dimensions);
    const relevant = output.data.subarray(dimensions, 2 * dimensions);
    const unrelated = output.data.subarray(2 * dimensions);

    for (const vector of [query, relevant, unrelated]) {
      if (!vector.every(Number.isFinite) || Math.abs(dot(vector, vector) - 1) > 0.0001) {
        throw new Error("Ожидался нормированный вектор с конечными значениями.");
      }
    }
    const relevantScore = dot(query, relevant);
    const unrelatedScore = dot(query, unrelated);
    if (relevantScore <= unrelatedScore) {
      throw new Error("Тестовый запрос должен быть ближе к тексту про смену адреса.");
    }
    console.log(`Готово: 3 нормированных вектора по ${dimensions} чисел.`);
    console.log(`Сходство со сменой адреса: ${relevantScore.toFixed(4)}, с описанием пиццы: ${unrelatedScore.toFixed(4)}.`);
  } finally {
    await embed.dispose();
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : "Не удалось проверить модель эмбеддингов.");
  process.exitCode = 1;
}
