import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import {
  CHAT_HISTORY_TURNS,
  CHAT_INPUT_LIMIT,
  CHAT_REPLY_CONTEXT_LIMIT,
} from "../../../backend/src/contracts";
import type { ChatBlock, ChatMessage, Product } from "../../../backend/src/contracts";
import { errorMessage, sendChat } from "../api";
import { ProductCard } from "../menu/Menu";

interface Turn {
  question: string;
  blocks: ChatBlock[];
}

interface ChatPageProps {
  products: Map<string, Product>;
  quantities: Map<string, number>;
  cartPending: boolean;
  cartError: string | null;
  onAdd: (productId: string) => void;
}

const historyKey = "order-guide:chat-history";
const visibleTurns = 24;

function isProduct(value: unknown): value is Product {
  const product = value as Partial<Product> | null;
  return !!product && typeof product.id === "string" && typeof product.name === "string"
    && typeof product.description === "string" && typeof product.category === "string"
    && typeof product.priceKopecks === "number"
    && (product.imageUrl === null || typeof product.imageUrl === "string");
}

function isChatBlock(value: unknown): value is ChatBlock {
  const block = value as Partial<ChatBlock> | null;
  return (block?.type === "text" && typeof block.text === "string" && !!block.text.trim())
    || (block?.type === "categories" && Array.isArray(block.categories)
      && block.categories.length > 0 && block.categories.every((category) => typeof category === "string"))
    || (block?.type === "products" && Array.isArray(block.products)
      && block.products.length > 0 && block.products.every(isProduct));
}

function historyMessage(blocks: ChatBlock[]): ChatMessage {
  const content = blocks.flatMap((block) => {
    switch (block.type) {
      case "text": return [block.text];
      case "categories": return [block.categories.join(", ")];
      case "products": return [];
    }
  }).join("\n\n").slice(0, CHAT_REPLY_CONTEXT_LIMIT);
  const productIds = blocks.flatMap((block) => block.type === "products" ? block.products.map(({ id }) => id) : []);
  return {
    role: "assistant",
    content: content || "Показаны карточки блюд.",
    ...(productIds.length ? { productIds } : {}),
  };
}

function savedHistory(): Turn[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(historyKey) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.slice(-visibleTurns).flatMap((turn): Turn[] => {
      if (!turn || typeof turn.question !== "string"
          || !turn.question.trim() || turn.question.length > CHAT_INPUT_LIMIT) return [];
      const blocks = Array.isArray(turn.blocks) ? (turn.blocks as unknown[]).filter(isChatBlock)
        : typeof turn.answer === "string" && turn.answer.trim()
          ? [{ type: "text" as const, text: turn.answer }]
          : [];
      return blocks.length ? [{ question: turn.question, blocks }] : [];
    });
  } catch {
    return [];
  }
}

export function ChatPage({ products, quantities, cartPending, cartError, onAdd }: ChatPageProps) {
  const [turns, setTurns] = useState(savedHistory);
  const [draft, setDraft] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => () => inFlight.current?.abort(), []);
  useEffect(() => {
    try {
      sessionStorage.setItem(historyKey, JSON.stringify(turns));
    } catch {
      // Keep the current chat usable when browser storage is unavailable.
    }
  }, [turns]);
  useEffect(() => {
    if (turns.length || pendingQuestion) end.current?.scrollIntoView({ block: "nearest" });
  }, [turns, pendingQuestion]);

  async function submit() {
    const question = draft.trim();
    if (inFlight.current || !question || question.length > CHAT_INPUT_LIMIT) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setPendingQuestion(question);
    setDraft("");
    setError(null);

    const messages = turns.slice(-CHAT_HISTORY_TURNS).flatMap<ChatMessage>((turn) => [
      { role: "user", content: turn.question },
      historyMessage(turn.blocks),
    ]);
    messages.push({ role: "user", content: question });

    try {
      const { blocks } = await sendChat(messages, controller.signal);
      if (!controller.signal.aborted) {
        setTurns((history) => [...history, { question, blocks }].slice(-visibleTurns));
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setDraft(question);
        setError(errorMessage(cause));
      }
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) {
        setPendingQuestion("");
        input.current?.focus({ preventScroll: true });
      }
    }
  }

  const pending = pendingQuestion.length > 0;
  return (
    <section className="chat-page" aria-labelledby="chat-title">
      <h1 id="chat-title" className="section-title">Консультант</h1>
      <div className="chat-surface">
        <div className="chat-log" role="log" aria-label="Сообщения чата">
          {turns.length === 0 && !pending && <p className="chat-start">Напишите сообщение, чтобы начать диалог.</p>}
          {turns.map((turn, index) => (
            <div className="chat-turn" key={index}>
              <p className="chat-message chat-user"><span className="sr-only">Вы: </span>{turn.question}</p>
              <div className={turn.blocks.some(({ type }) => type === "products")
                ? "chat-message chat-assistant chat-with-products" : "chat-message chat-assistant"}>
                <span className="sr-only">Консультант: </span>
                <div className="chat-blocks">
                  {turn.blocks.map((block, blockIndex) => block.type === "text" ? (
                    <div className="chat-markdown" key={blockIndex}>
                      <Markdown skipHtml disallowedElements={["img"]}>{block.text}</Markdown>
                    </div>
                  ) : block.type === "categories" ? (
                    <ul className="chat-categories" aria-label="Категории меню" key={blockIndex}>
                      {block.categories.map((category) => <li key={category}>{category}</li>)}
                    </ul>
                  ) : (
                    <div className="chat-product-grid" key={blockIndex}>
                      {block.products.map((product) => (
                        <ProductCard
                          key={product.id} product={product} compact lazy onAdd={onAdd}
                          disabled={cartPending || !products.has(product.id) || quantities.get(product.id) === 99}
                        />
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ))}
          {pending && (
            <div className="chat-turn">
              <p className="chat-message chat-user"><span className="sr-only">Вы: </span>{pendingQuestion}</p>
              <p className="chat-pending">Консультант отвечает…</p>
            </div>
          )}
          <div ref={end} />
        </div>
        <form className="chat-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          {error && <p className="chat-error" role="alert">{error}</p>}
          {cartError && <p className="chat-error" role="alert">{cartError}</p>}
          <div className="chat-composer">
            <label className="sr-only" htmlFor="chat-input">Сообщение</label>
            <textarea
              id="chat-input" ref={input} rows={2} value={draft} readOnly={pending} maxLength={CHAT_INPUT_LIMIT}
              placeholder="Напишите сообщение"
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void submit();
                }
              }}
            />
            <button className="primary-button" type="submit" disabled={pending || !draft.trim()}>Отправить</button>
          </div>
        </form>
      </div>
    </section>
  );
}
