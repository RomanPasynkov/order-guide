import type { FastifyInstance } from "fastify";
import {
  CHAT_HISTORY_TURNS,
  CHAT_INPUT_LIMIT,
  CHAT_REPLY_CONTEXT_LIMIT,
  MAX_CHAT_HISTORY_PRODUCTS,
} from "../contracts.ts";
import type { ChatEvent, ChatMessage } from "../contracts.ts";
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
                  maxItems: MAX_CHAT_HISTORY_PRODUCTS,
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
    const streaming = request.headers.accept?.includes("application/x-ndjson");
    let streamStarted = false;
    function event(data: ChatEvent) {
      if (controller.signal.aborted || reply.raw.destroyed) return;
      if (!streamStarted) {
        reply.hijack();
        reply.raw.writeHead(200, {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-store",
          "x-accel-buffering": "no",
        });
        streamStarted = true;
      }
      reply.raw.write(`${JSON.stringify(data)}\n`);
    }
    function problem(status: number, code: string, message: string) {
      if (streamStarted) {
        event({ type: "error", code, message });
        return;
      }
      return reply.code(status).send({ code, message });
    }
    const cancel = () => {
      if (!reply.raw.writableEnded) controller.abort();
    };
    reply.raw.once("close", cancel);
    try {
      model ??= createModel();
      const { reply: answer } = await consult(model, messages, context, controller.signal,
        streaming ? (products) => event({ type: "products", products }) : undefined,
        streaming ? (delta) => event({ type: "text_delta", delta }) : undefined);
      if (!answer) return problem(502, "llm_invalid_reply", "Модель не смогла вернуть ответ в формате чата. Попробуйте отправить сообщение ещё раз.");
      if (!streaming) return answer;
      event({ type: "reply", reply: answer });
    } catch (error) {
      if (controller.signal.aborted) return reply;
      if (error instanceof Error && error.name === "TimeoutError") {
        return problem(504, "llm_timeout", "Модель долго отвечает. Попробуйте отправить сообщение ещё раз.");
      }
      if (error instanceof ModelSelectionError) {
        return problem(503, "llm_model_selection", error.message);
      }
      request.log.warn({ err: error }, "LLM chat request failed");
      return problem(503, "llm_unavailable", "Модель сейчас недоступна. Проверьте подключение к LLM.");
    } finally {
      reply.raw.off("close", cancel);
      if (streamStarted && !reply.raw.destroyed) reply.raw.end();
    }
  });
}
