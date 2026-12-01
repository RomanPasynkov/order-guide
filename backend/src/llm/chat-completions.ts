export interface ToolCall {
  readonly id: string;
  readonly type: "function";
  readonly function: { readonly name: string; readonly arguments: string };
}

export type ModelMessage =
  | { readonly role: "system" | "user"; readonly content: string }
  | { readonly role: "assistant"; readonly content: string; readonly tool_calls?: readonly ToolCall[] }
  | { readonly role: "tool"; readonly tool_call_id: string; readonly content: string };

export interface ToolDefinition {
  readonly type: "function";
  readonly function: { readonly name: string; readonly description: string; readonly parameters: object };
}

export type ToolChoice = "auto" | "required" | { readonly type: "function"; readonly function: { readonly name: string } };

export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface ModelResult {
  readonly text: string;
  readonly usage?: Usage;
}

export interface Completion {
  readonly content: string;
  readonly toolCalls: ToolCall[];
  readonly usage?: Usage;
}

export interface GenerationOptions {
  readonly temperature?: number;
  readonly maxTokens?: number;
  readonly enableThinking?: boolean;
  readonly onTextDelta?: (delta: string) => void;
}

export interface LanguageModel {
  generate(messages: readonly ModelMessage[], signal?: AbortSignal, options?: GenerationOptions): Promise<ModelResult>;
  complete(
    messages: readonly ModelMessage[],
    options: { tools: readonly ToolDefinition[]; toolChoice: ToolChoice },
    signal?: AbortSignal,
  ): Promise<Completion>;
}

interface ChatCompletionsOptions {
  readonly baseUrl: string;
  readonly model?: string;
  readonly apiKey?: string;
  readonly timeoutMs: number;
  readonly enableThinking?: boolean;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function isTokenCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function readTextStream(response: Response, onDelta: (delta: string) => void): Promise<Completion> {
  if (!response.body) throw new Error("LLM не вернула поток ответа.");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let content = "";
  let finishReason: unknown;
  let finished = false;
  try {
    while (!finished) {
      const { done, value } = await reader.read();
      if (done && !buffer.trim()) break;
      buffer += done ? "\n" : value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data) continue;
        if (data === "[DONE]") {
          finished = true;
          break;
        }
        const payload = object(JSON.parse(data));
        if (payload?.error) throw new Error("LLM вернула ошибку в потоке ответа.");
        const choice = Array.isArray(payload?.choices) ? object(payload.choices[0]) : undefined;
        if (typeof choice?.finish_reason === "string") finishReason = choice.finish_reason;
        const delta = object(choice?.delta)?.content;
        if (typeof delta === "string" && delta) {
          content += delta;
          onDelta(delta);
        }
      }
      if (done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  if ((!finished && !finishReason) || finishReason === "length") throw new Error("LLM вернула обрезанный ответ.");
  return { content, toolCalls: [] };
}

export class ModelSelectionError extends Error {}

export class ChatCompletionsClient implements LanguageModel {
  private readonly baseUrl: string;
  private readonly options: ChatCompletionsOptions;
  private readonly request: typeof fetch;
  private model?: string;

  constructor(options: ChatCompletionsOptions, request: typeof fetch = fetch) {
    const url = URL.parse(options.baseUrl);
    if (!url || !["http:", "https:"].includes(url.protocol)
        || url.username || url.password || url.search || url.hash) {
      throw new Error("LLM_BASE_URL должен быть адресом HTTP или HTTPS, например http://127.0.0.1:18081/v1.");
    }
    this.baseUrl = url.href.replace(/\/+$/, "");
    this.options = options;
    this.request = request;
    this.model = options.model;
  }

  async generate(messages: readonly ModelMessage[], signal?: AbortSignal, options?: GenerationOptions): Promise<ModelResult> {
    const { content, usage } = await this.requestCompletion(messages, {}, signal, options);
    if (!content.trim()) throw new Error("LLM вернула пустой или обрезанный ответ.");
    return usage ? { text: content, usage } : { text: content };
  }

  async complete(
    messages: readonly ModelMessage[],
    options: { tools: readonly ToolDefinition[]; toolChoice: ToolChoice },
    signal?: AbortSignal,
  ): Promise<Completion> {
    const result = await this.requestCompletion(messages, { tools: options.tools, tool_choice: options.toolChoice }, signal);
    if (!result.content.trim() && !result.toolCalls.length) throw new Error("LLM вернула пустой ответ.");
    return result;
  }

  private async requestCompletion(
    messages: readonly ModelMessage[], extra: object, signal?: AbortSignal, generation?: GenerationOptions,
  ): Promise<Completion> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const model = this.model ?? await this.discoverModel(deadline);
    const enableThinking = generation?.enableThinking ?? this.options.enableThinking;
    const onTextDelta = generation?.onTextDelta;
    const raw = await this.fetchResponse("/chat/completions", deadline, {
      model,
      messages,
      stream: !!onTextDelta,
      max_tokens: generation?.maxTokens ?? 4096,
      ...(generation?.temperature === undefined ? {} : { temperature: generation.temperature }),
      ...extra,
      ...(enableThinking === undefined ? {} : { chat_template_kwargs: { enable_thinking: enableThinking } }),
    }, onTextDelta ? "text/event-stream" : "application/json");
    if (onTextDelta && raw.headers.get("content-type")?.includes("text/event-stream")) return readTextStream(raw, onTextDelta);
    const response = object(await raw.json());
    const choice = Array.isArray(response?.choices) ? object(response.choices[0]) : undefined;
    const message = object(choice?.message);
    if (!message || choice?.finish_reason === "length") throw new Error("LLM вернула пустой или обрезанный ответ.");
    const content = typeof message.content === "string" ? message.content : "";
    const toolCalls = (Array.isArray(message.tool_calls) ? message.tool_calls : []).flatMap((value): ToolCall[] => {
      const call = object(value);
      const fn = object(call?.function);
      return typeof call?.id === "string" && typeof fn?.name === "string" && typeof fn.arguments === "string"
        ? [{ id: call.id, type: "function", function: { name: fn.name, arguments: fn.arguments } }]
        : [];
    });

    const usage = object(response?.usage);
    const inputTokens = usage?.prompt_tokens;
    const outputTokens = usage?.completion_tokens;
    return isTokenCount(inputTokens) && isTokenCount(outputTokens)
      ? { content, toolCalls, usage: { inputTokens, outputTokens } }
      : { content, toolCalls };
  }

  private async discoverModel(signal: AbortSignal): Promise<string> {
    const response = await this.json("/models", signal);
    if (Array.isArray(response?.data) && response.data.length > 1) {
      throw new ModelSelectionError("На сервере несколько моделей. Укажите нужную в LLM_MODEL в файле .env.");
    }
    const id = Array.isArray(response?.data) && response.data.length === 1
      ? object(response.data[0])?.id
      : undefined;
    if (typeof id !== "string" || !id.trim()) {
      throw new ModelSelectionError("Сервер не вернул ID модели. Укажите точный ID в LLM_MODEL.");
    }
    this.model = id;
    return id;
  }

  private async json(path: string, signal: AbortSignal, body?: object) {
    return object(await (await this.fetchResponse(path, signal, body)).json());
  }

  private async fetchResponse(path: string, signal: AbortSignal, body?: object, accept = "application/json") {
    const headers = new Headers({ accept });
    if (this.options.apiKey) headers.set("authorization", `Bearer ${this.options.apiKey}`);
    if (body) headers.set("content-type", "application/json");
    let response: Response;
    try {
      response = await this.request(this.baseUrl + path, {
        method: body ? "POST" : "GET",
        headers,
        body: body ? JSON.stringify(body) : undefined,
        signal,
        redirect: "error",
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw new Error(`Не удалось подключиться к LLM по адресу ${this.baseUrl}. Проверьте туннель.`, { cause: error });
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`LLM вернула HTTP ${response.status} (${path}).`);
    }
    return response;
  }
}
