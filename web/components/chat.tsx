'use client';

import { type FormEvent, type Ref, useImperativeHandle, useState } from 'react';
import { apiFetch } from '@/lib/api';

export interface Source {
  n: number;
  docName: string;
  version: number;
  page: number | null;
  snippet: string;
}

interface Message {
  role: 'user' | 'assistant';
  content: string;
  sources?: Source[];
}

// Lets the page send a question into the chat, such as one of a document's suggested questions.
export interface ChatHandle {
  ask(question: string): void;
}

// The API receives at most this many earlier messages with each question.
const HISTORY_LIMIT = 6;

interface ChatProps {
  // Null while the document list is still loading.
  documentCount: number | null;
  ref?: Ref<ChatHandle>;
}

export function Chat({ documentCount, ref }: ChatProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canAsk = documentCount !== null && documentCount > 0;

  async function send(question: string) {
    if (!question || pending || !canAsk) return;

    const history = messages.slice(-HISTORY_LIMIT).map(({ role, content }) => ({ role, content }));
    setMessages((prev) => [...prev, { role: 'user', content: question }]);
    setError(null);
    setPending(true);
    try {
      const res = await apiFetch('/chat', { method: 'POST', body: { message: question, history } });
      const body = (await res.json()) as { answer?: string; sources?: Source[]; error?: string };
      if (!res.ok) {
        setError(body.error ?? 'Could not get an answer. Try again.');
        return;
      }
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: body.answer ?? '', sources: body.sources ?? [] },
      ]);
    } catch {
      setError('Could not reach the server. Try again in a moment.');
    } finally {
      setPending(false);
    }
  }

  // The page uses this to send a question, for example when a suggested question is clicked.
  useImperativeHandle(ref, () => ({
    ask: (question: string) => {
      void send(question.trim());
    },
  }));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    setDraft('');
    void send(question);
  }

  let hint: string | null = null;
  if (documentCount === 0) hint = 'Upload a document to start.';
  else if (documentCount !== null && messages.length === 0) hint = 'Ask a question about your documents.';

  return (
    <section className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-1 flex-col gap-4 overflow-y-auto pb-4">
        {hint && <p className="text-neutral-500">{hint}</p>}
        {messages.map((message, index) => (
          <MessageView key={index} message={message} />
        ))}
        {pending && <p className="text-sm text-neutral-500">Thinking...</p>}
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
      </div>

      <form onSubmit={submit} className="flex gap-2 border-t pt-4">
        <input
          type="text"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          disabled={!canAsk || pending}
          maxLength={1000}
          placeholder="Ask a question about your documents"
          className="flex-1 rounded border px-3 py-2"
        />
        <button
          type="submit"
          disabled={!canAsk || pending || draft.trim() === ''}
          className="rounded bg-black px-4 py-2 text-white disabled:opacity-50"
        >
          Ask
        </button>
      </form>
    </section>
  );
}

function MessageView({ message }: { message: Message }) {
  if (message.role === 'user') {
    return <p className="ml-auto max-w-xl whitespace-pre-wrap rounded bg-neutral-100 px-3 py-2">{message.content}</p>;
  }
  return <AnswerView content={message.content} sources={message.sources ?? []} />;
}

function AnswerView({ content, sources }: { content: string; sources: Source[] }) {
  const [openNumber, setOpenNumber] = useState<number | null>(null);
  const shown = sources.find((source) => source.n === openNumber);
  // A capture group in the split keeps each [n] marker as its own part.
  const parts = content.split(/(\[\d+\])/);

  return (
    <div className="max-w-2xl">
      <p className="whitespace-pre-wrap">
        {parts.map((part, index) => {
          const marker = /^\[(\d+)\]$/.exec(part);
          const source = marker ? sources.find((item) => item.n === Number(marker[1])) : undefined;
          if (!source) return <span key={index}>{part}</span>;
          return (
            <button
              key={index}
              type="button"
              aria-label={`Source ${source.n}`}
              onClick={() => setOpenNumber(openNumber === source.n ? null : source.n)}
              className="mx-0.5 rounded bg-neutral-200 px-1.5 text-xs font-medium hover:bg-neutral-300"
            >
              [{source.n}]
            </button>
          );
        })}
      </p>
      {shown && (
        <div className="mt-2 rounded border bg-neutral-50 p-3 text-sm">
          <p className="font-medium">
            [{shown.n}] {shown.docName} · v{shown.version}
            {shown.page !== null && ` · page ${shown.page}`}
          </p>
          <p className="mt-1 whitespace-pre-wrap text-neutral-700">{shown.snippet}</p>
        </div>
      )}
    </div>
  );
}
