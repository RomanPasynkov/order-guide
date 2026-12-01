import type { FastifyInstance } from "fastify";
import {
  CHAT_HISTORY_TURNS,
  CHAT_INPUT_LIMIT,
  CHAT_PRODUCT_LIMIT,
  CHAT_REPLY_CONTEXT_LIMIT,
} from "../contracts.ts";
import type { ChatMessage } from "../contracts.ts";
import type { LanguageModel } from "./chat-completions.ts";
import { ModelSelectionError } from "./chat-completions.ts";
import { createLanguageModel } from "./config.ts";
import { consult } from "./consultant.ts";
import type { ConsultantContext } from "./consultant.ts";

export function registerChatRoute(
  app: FastifyInstance,
  context: ConsultantContext,
  createModel: () => LanguageModel = createLanguageModel,
) {
  let model: LanguageModel | undefined;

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
                productIds: {
                  type: "array",
                  maxItems: CHAT_PRODUCT_LIMIT * 2,
                  items: { type: "string", minLength: 1, maxLength: 100 },
                },
              },
            },
          },
        },
      },
    },
  }, async (request, reply) => {
    const messages = request.body.messages.map(({ role, content, productIds }) => ({
      role, content: content.trim(), ...(role === "assistant" && productIds?.length ? { productIds } : {}),
    }));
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
      model ??= createModel();
      const { reply: answer } = await consult(model, messages, context, controller.signal);
      if (answer) return answer;
      return reply.code(502).send({
        code: "llm_invalid_reply",
        message: "Модель не смогла вернуть ответ в формате чата. Попробуйте отправить сообщение ещё раз.",
      });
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
