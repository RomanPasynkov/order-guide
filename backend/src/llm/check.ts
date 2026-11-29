import { createLanguageModel } from "./config.ts";

try {
  const model = createLanguageModel();
  const result = await model.generate([{ role: "user", content: "Ответь одним словом: Готово." }]);
  console.log(result.text.trim());
  if (result.usage) {
    console.log(`Токены: вход ${result.usage.inputTokens}, выход ${result.usage.outputTokens}.`);
  }
} catch (error) {
  if (error instanceof Error && error.name === "TimeoutError") {
    console.error("Модель не ответила за время, указанное в LLM_TIMEOUT_MS.");
  } else {
    console.error(error instanceof Error ? error.message : "Не удалось проверить подключение к LLM.");
  }
  process.exitCode = 1;
}
