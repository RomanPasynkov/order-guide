import type { FastifyInstance } from "fastify";
import {
  CHAT_HISTORY_TURNS,
  CHAT_INPUT_LIMIT,
  CHAT_REPLY_CONTEXT_LIMIT,
} from "../contracts.ts";
import type { ChatMessage } from "../contracts.ts";
import type { SearchContext } from "../knowledge/store.ts";
import { attachNamedProduct, chatAnswer, recoverProductList } from "./chat-answer.ts";
import { ModelSelectionError } from "./chat-completions.ts";
import { chatMessages } from "./chat-context.ts";
import { createLanguageModel } from "./config.ts";

export function registerChatRoute(
  app: FastifyInstance,
  searchKnowledge: (question: string) => Promise<SearchContext>,
  menuCategories: () => string[],
) {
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
      const question = messages.at(-1)!.content;
      const context = await searchKnowledge(question).catch((error: unknown) => {
        request.log.warn({ err: error }, "Knowledge retrieval failed");
        return undefined;
      });
      controller.signal.throwIfAborted();
      const categories = menuCategories();
      const result = await model.generate(chatMessages(messages, context, categories), controller.signal);
      const answer = chatAnswer(result.text, context, categories);
      const fallback = recoverProductList(answer, context);
      if (answer && !fallback) return attachNamedProduct(answer, question, context);

      controller.signal.throwIfAborted();
      const recovered = await model.generate(chatMessages(messages, context, categories, true), controller.signal)
        .then(({ text }) => chatAnswer(text, context, categories))
        .catch((error: unknown) => {
          if (fallback && !controller.signal.aborted) return fallback;
          throw error;
        });
      const recoveredList = recoverProductList(recovered, context);
      if (recoveredList) return recoveredList;
      if (fallback && !recovered?.blocks.some((block) => block.type === "products")) return fallback;
      if (recovered) return attachNamedProduct(recovered, question, context);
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
