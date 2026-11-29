import type { FastifyInstance } from "fastify";
import {
  CHAT_HISTORY_TURNS,
  CHAT_INPUT_LIMIT,
  CHAT_REPLY_CONTEXT_LIMIT,
} from "../contracts.ts";
import type { ChatMessage, ChatReply } from "../contracts.ts";
import { ModelSelectionError } from "./chat-completions.ts";
import { createLanguageModel } from "./config.ts";

const systemPrompt = "Ты консультант учебного сервиса OrderGuide. Отвечай на языке пользователя. "
  + "Если вопрос требует точных сведений о заказе, меню или правилах сервиса, используй только предоставленные сведения. "
  + "Если сведений недостаточно, скажи, что именно нужно уточнить.";

export function registerChatRoute(app: FastifyInstance) {
  let model: ReturnType<typeof createLanguageModel> | undefined;

  app.post<{ Body: { messages: ChatMessage[] } }>("/api/chat", {
    schema: {
      body: {
        type: "object",
        required: ["messages"],
        properties: {
          messages: {
            type: "array",
            minItems: 1,
            maxItems: CHAT_HISTORY_TURNS * 2 + 1,
            items: {
              type: "object",
              required: ["role", "content"],
              properties: {
                role: { type: "string", enum: ["user", "assistant"] },
                content: { type: "string", minLength: 1, maxLength: CHAT_REPLY_CONTEXT_LIMIT },
              },
            },
          },
        },
      },
    },
  }, async (request, reply) => {
    const messages = request.body.messages.map(({ role, content }) => ({ role, content: content.trim() }));
    if (messages.length % 2 === 0 || messages.some((message, index) =>
      message.role !== (index % 2 === 0 ? "user" : "assistant")
      || message.content.length === 0
      || (message.role === "user" && message.content.length > CHAT_INPUT_LIMIT),
    )) {
      return reply.code(400).send({ code: "invalid_chat", message: "Проверьте текст и историю сообщений." });
    }

    const controller = new AbortController();
    const cancel = () => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.once("close", cancel);
    try {
      model ??= createLanguageModel();
      const result = await model.generate([{ role: "system", content: systemPrompt }, ...messages], controller.signal);
      return { answer: result.text.trim() } satisfies ChatReply;
    } catch (error) {
      if (controller.signal.aborted) return reply;
      if (error instanceof Error && error.name === "TimeoutError") {
        return reply.code(504).send({ code: "llm_timeout", message: "Модель долго отвечает. Попробуйте отправить сообщение ещё раз." });
      }
      if (error instanceof ModelSelectionError) {
        return reply.code(503).send({ code: "llm_model_selection", message: error.message });
      }
      request.log.warn({ err: error }, "LLM chat request failed");
      return reply.code(503).send({ code: "llm_unavailable", message: "Модель сейчас недоступна. Проверьте подключение к LLM." });
    } finally {
      reply.raw.off("close", cancel);
    }
  });
}
