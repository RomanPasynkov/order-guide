import { useEffect, useRef, useState } from "react";
import Markdown from "react-markdown";
import {
  CHAT_HISTORY_TURNS,
  CHAT_INPUT_LIMIT,
  CHAT_REPLY_CONTEXT_LIMIT,
} from "../../../backend/src/contracts";
import type { ChatMessage } from "../../../backend/src/contracts";
import { errorMessage, sendChat } from "../api";

interface Turn {
  question: string;
  answer: string;
}

const historyKey = "order-guide:chat-history";
const visibleTurns = 24;

function savedHistory(): Turn[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(historyKey) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((turn): turn is Turn => turn && typeof turn.question === "string"
      && turn.question.trim().length > 0 && turn.question.length <= CHAT_INPUT_LIMIT
      && typeof turn.answer === "string" && turn.answer.trim().length > 0).slice(-visibleTurns);
  } catch {
    return [];
  }
}

export function ChatPage() {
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
      { role: "assistant", content: turn.answer.slice(0, CHAT_REPLY_CONTEXT_LIMIT) },
    ]);
    messages.push({ role: "user", content: question });

    try {
      const { answer } = await sendChat(messages, controller.signal);
      if (!controller.signal.aborted) {
        setTurns((history) => [...history, { question, answer }].slice(-visibleTurns));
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
              <div className="chat-message chat-assistant">
                <span className="sr-only">Консультант: </span>
                <div className="chat-markdown">
                  <Markdown skipHtml disallowedElements={["img"]}>{turn.answer}</Markdown>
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
