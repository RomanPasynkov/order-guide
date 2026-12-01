import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const modelName = "Xenova/multilingual-e5-small";
export const dimensions = 384;
const revision = "761b726dd34fb83930e26aab4e9ac3899aa1fa78";
const cacheDir = fileURLToPath(new URL("../../../data/embedding-cache/", import.meta.url));
const cachedModel = join(cacheDir, modelName, revision);
const requiredFiles = ["config.json", "tokenizer_config.json", "tokenizer.json", "onnx/model_quantized.onnx"];

export function dot(left: Float32Array, right: Float32Array): number {
  return left.reduce((sum, value, index) => sum + value * right[index], 0);
}

export async function loadEmbedder(offline = true) {
  const useCache = requiredFiles.every((name) => existsSync(join(cachedModel, name)));
  if (offline && !useCache) {
    throw new Error("Кэш модели неполный. Сначала выполните npm run embeddings:check с доступом к сети.");
  }
  const { pipeline } = await import("@huggingface/transformers");
  const embed = await pipeline("feature-extraction", useCache ? cachedModel : modelName, {
    revision,
    dtype: "q8",
    device: "cpu",
    cache_dir: cacheDir,
    local_files_only: useCache,
  });

  return {
    async encode(kind: "query" | "passage", texts: string[]): Promise<Float32Array[]> {
      if (!texts.length) return [];
      const output = await embed(texts.map((text) => `${kind}: ${text}`), { pooling: "mean", normalize: true });
      const data = output.data;
      if (output.dims.length !== 2 || output.dims[0] !== texts.length || output.dims[1] !== dimensions
          || !(data instanceof Float32Array) || data.length !== texts.length * dimensions) {
        throw new Error(`Ожидались векторы по ${dimensions} чисел, получено [${output.dims.join(", ")}].`);
      }
      return texts.map((_, index) => {
        const vector = data.subarray(index * dimensions, (index + 1) * dimensions);
        if (!vector.every(Number.isFinite) || Math.abs(dot(vector, vector) - 1) > 0.0001) {
          throw new Error("Ожидался нормированный вектор с конечными значениями.");
        }
        return vector;
      });
    },
    dispose: () => embed.dispose(),
  };
}
