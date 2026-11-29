import { readProjectEnvironment } from "../local-environment.ts";
import { ChatCompletionsClient } from "./chat-completions.ts";

export function createLanguageModel(env: NodeJS.ProcessEnv = readProjectEnvironment()) {
  const timeoutMs = Number(env.LLM_TIMEOUT_MS?.trim() || 60_000);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) {
    throw new Error("LLM_TIMEOUT_MS должен быть целым числом от 100 до 120000.");
  }

  const thinking = env.LLM_ENABLE_THINKING?.trim();
  if (thinking && thinking !== "true" && thinking !== "false") {
    throw new Error("LLM_ENABLE_THINKING принимает true или false.");
  }

  return new ChatCompletionsClient({
    baseUrl: env.LLM_BASE_URL?.trim() || "http://127.0.0.1:18081/v1",
    model: env.LLM_MODEL?.trim() || undefined,
    apiKey: env.LLM_API_KEY?.trim() || undefined,
    timeoutMs,
    enableThinking: thinking ? thinking === "true" : undefined,
  });
}
