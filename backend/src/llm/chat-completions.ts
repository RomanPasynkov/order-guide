export interface ModelMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

export interface ModelResult {
  readonly text: string;
  readonly usage?: { readonly inputTokens: number; readonly outputTokens: number };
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

export class ModelSelectionError extends Error {}

export class ChatCompletionsClient {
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

  async generate(messages: readonly ModelMessage[], signal?: AbortSignal): Promise<ModelResult> {
    const timeout = AbortSignal.timeout(this.options.timeoutMs);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const model = this.model ?? await this.discoverModel(deadline);
    const enableThinking = this.options.enableThinking;
    const response = await this.json("/chat/completions", deadline, {
      model,
      messages,
      stream: false,
      max_tokens: 4096,
      ...(enableThinking === undefined ? {} : { chat_template_kwargs: { enable_thinking: enableThinking } }),
    });
    const choice = Array.isArray(response?.choices) ? object(response.choices[0]) : undefined;
    const text = object(choice?.message)?.content;
    if (typeof text !== "string" || !text.trim() || choice?.finish_reason === "length") {
      throw new Error("LLM вернула пустой или обрезанный ответ.");
    }

    const usage = object(response?.usage);
    const inputTokens = usage?.prompt_tokens;
    const outputTokens = usage?.completion_tokens;
    return isTokenCount(inputTokens) && isTokenCount(outputTokens)
      ? { text, usage: { inputTokens, outputTokens } }
      : { text };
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
    const headers = new Headers({ accept: "application/json" });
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
    return object(await response.json());
  }
}
