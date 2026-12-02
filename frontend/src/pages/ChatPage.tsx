import { useEffect, useId, useRef, useState } from "react";
import Markdown from "react-markdown";
import {
  CHAT_HISTORY_TURNS,
  CHAT_INPUT_LIMIT,
  CHAT_REPLY_CONTEXT_LIMIT,
} from "../../../backend/src/contracts";
import type { ChatBlock, ChatMessage, Product } from "../../../backend/src/contracts";
import { errorMessage, sendChat } from "../api";
import { Icon } from "../icons";
import { ProductRow } from "../menu/Menu";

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
  onQuantityChange: (productId: string, quantity: number) => void;
  variant?: "page" | "widget";
  onClose?: () => void;
}

const historyKey = "order-guide:chat-history";
const visibleTurns = 24;
const suggestions = [
  "Подбери роллы на двоих до 1500 ₽",
  "Что есть без рыбы?",
  "Хочу что-нибудь горячее и сытное",
  "Как работает демо-оплата?",
];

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

export function ChatPage({
  products, quantities, cartPending, cartError, onAdd, onQuantityChange, variant = "page", onClose,
}: ChatPageProps) {
  const [turns, setTurns] = useState(savedHistory);
  const [draft, setDraft] = useState("");
  const [pendingQuestion, setPendingQuestion] = useState("");
  const [pendingProducts, setPendingProducts] = useState<Product[]>([]);
  const [pendingText, setPendingText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const hasPendingText = !!pendingText.trim();

  useEffect(() => () => inFlight.current?.abort(), []);
  useEffect(() => {
    try {
      sessionStorage.setItem(historyKey, JSON.stringify(turns));
    } catch {
      // Keep the current chat usable when browser storage is unavailable.
    }
  }, [turns]);
  useEffect(() => {
    if (log.current && (turns.length || pendingQuestion)) log.current.scrollTop = log.current.scrollHeight;
  }, [turns, pendingQuestion, pendingProducts, hasPendingText]);

  async function submit(text = draft) {
    const question = text.trim();
    if (inFlight.current || !question || question.length > CHAT_INPUT_LIMIT) return;
    const controller = new AbortController();
    inFlight.current = controller;
    setPendingQuestion(question);
    setPendingProducts([]);
    setPendingText("");
    setDraft("");
    setError(null);

    const messages = turns.slice(-CHAT_HISTORY_TURNS).flatMap<ChatMessage>((turn) => [
      { role: "user", content: turn.question },
      historyMessage(turn.blocks),
    ]);
    messages.push({ role: "user", content: question });

    let receivedProducts: Product[] = [];
    try {
      const { blocks } = await sendChat(messages, controller.signal, {
        onProducts(found) {
          if (controller.signal.aborted) return;
          receivedProducts = found;
          setPendingProducts(found);
        },
        onTextDelta(delta) {
          if (!controller.signal.aborted) setPendingText((text) => text + delta);
        },
      });
      if (!controller.signal.aborted) {
        setTurns((history) => [...history, { question, blocks }].slice(-visibleTurns));
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (receivedProducts.length) {
          const turn: Turn = { question, blocks: [{ type: "products", products: receivedProducts }] };
          setTurns((history) => [...history, turn].slice(-visibleTurns));
        } else {
          setDraft(question);
        }
        setError(errorMessage(cause));
      }
    } finally {
      inFlight.current = null;
      if (!controller.signal.aborted) {
        setPendingQuestion("");
        setPendingProducts([]);
        setPendingText("");
        input.current?.focus({ preventScroll: true });
      }
    }
  }

  function startOver() {
    if (inFlight.current) return;
    setTurns([]);
    setError(null);
    input.current?.focus({ preventScroll: true });
  }

  const titleId = useId();
  const Heading = variant === "page" ? "h1" : "h2";
  const pending = pendingQuestion.length > 0;
  const displayTurns: Turn[] = pending ? [...turns, {
    question: pendingQuestion,
    blocks: [
      ...(hasPendingText ? [{ type: "text" as const, text: pendingText }] : []),
      ...(pendingProducts.length ? [{ type: "products" as const, products: pendingProducts }] : []),
    ],
  }] : turns;
  return (
    <section className={variant === "page" ? "chat chat-page" : "chat"} aria-labelledby={titleId}>
      <header className="chat-header">
        <span className="chat-avatar" aria-hidden="true"><Icon name="spark" /></span>
        <div className="chat-title">
          <Heading id={titleId}>Консультант</Heading>
          <p>Подбирает блюда и отвечает на вопросы о заказе</p>
        </div>
        <div className="chat-actions">
          {turns.length > 0 && (
            <button className="icon-button" type="button" title="Новый диалог" aria-label="Начать новый диалог" disabled={pending} onClick={startOver}>
              <Icon name="refresh" size={18} />
            </button>
          )}
          {onClose && (
            <button className="icon-button" type="button" aria-label="Закрыть консультанта" onClick={onClose}><Icon name="close" size={18} /></button>
          )}
        </div>
      </header>
      <div className="chat-log" ref={log} role="log" aria-label="Сообщения чата">
        {turns.length === 0 && !pending && (
          <div className="chat-start">
            <span className="chat-avatar" aria-hidden="true"><Icon name="spark" size={26} /></span>
            <h2>Чем помочь?</h2>
            <p>Спросите о блюдах, составе или оформлении заказа. Подходящие позиции появятся прямо в чате, их можно сразу добавить в корзину.</p>
            <div className="chat-suggestions">
              {suggestions.map((suggestion) => (
                <button type="button" key={suggestion} onClick={() => void submit(suggestion)}>{suggestion}</button>
              ))}
            </div>
          </div>
        )}
        {displayTurns.map((turn, index) => {
          const awaitingText = index === turns.length;
          return (
            <div className="chat-turn" key={index}>
              <p className="chat-message chat-user"><span className="sr-only">Вы: </span>{turn.question}</p>
              <div className="chat-reply">
                <span className="sr-only">Консультант: </span>
                {awaitingText && !hasPendingText && (
                  <p className="chat-message chat-pending">
                    <span className="typing" aria-hidden="true"><i /><i /><i /></span>Консультант отвечает…
                  </p>
                )}
                {turn.blocks.map((block, blockIndex) => block.type === "text" ? (
                  <div className="chat-message chat-assistant chat-markdown" key={blockIndex}>
                    <Markdown skipHtml disallowedElements={["img"]}>{block.text}</Markdown>
                  </div>
                ) : block.type === "categories" ? (
                  <ul className="chat-message chat-assistant chat-categories" aria-label="Категории меню" key={blockIndex}>
                    {block.categories.map((category) => <li key={category}>{category}</li>)}
                  </ul>
                ) : (
                  <div className="chat-products" key={`products:${block.products.map(({ id }) => id).join(",")}`}>
                    {block.products.map((product) => {
                      const current = products.get(product.id);
                      return (
                        <ProductRow
                          key={product.id} product={current ? { ...product, imageUrl: current.imageUrl } : product} lazy={!awaitingText}
                          quantity={quantities.get(product.id) ?? 0} disabled={cartPending || !current}
                          onAdd={onAdd} onQuantityChange={onQuantityChange}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      <form className="chat-form" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        {error && <p className="chat-error" role="alert">{error}</p>}
        {cartError && <p className="chat-error" role="alert">{cartError}</p>}
        <div className="chat-composer">
          <label className="sr-only" htmlFor={`${titleId}-input`}>Сообщение</label>
          <textarea
            id={`${titleId}-input`} ref={input} rows={1} value={draft} readOnly={pending} maxLength={CHAT_INPUT_LIMIT}
            placeholder="Спросите о меню, составе или заказе…"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void submit();
              }
            }}
          />
          <button className="send-button" type="submit" aria-label="Отправить" disabled={pending || !draft.trim()}>
            <Icon name="send" />
          </button>
        </div>
      </form>
    </section>
  );
}
