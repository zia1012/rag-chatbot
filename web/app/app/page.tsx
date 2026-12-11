'use client';

import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { Chat, type ChatHandle } from '@/components/chat';
import { ServerWarmup } from '@/components/server-warmup';
import { apiFetch, clearToken, getToken, goToLogin } from '@/lib/api';

interface Doc {
  id: string;
  name: string;
  fileType: string;
  version: number;
  createdAt: string;
  summary: string | null;
  suggestedQuestions: string[] | null;
}

interface UploadResult extends Doc {
  replaced: boolean;
  previousVersion: number | null;
}

const NETWORK_ERROR = 'Could not reach the server. Try again in a moment.';

async function listDocuments(): Promise<Doc[]> {
  const res = await apiFetch('/documents');
  if (!res.ok) throw new Error('Could not load your documents.');
  return (await res.json()) as Doc[];
}

// The summary of one document and its suggested questions. Clicking a question sends it to the chat.
function DocDetails({ doc, onAsk }: { doc: Doc; onAsk: (question: string) => void }) {
  if (doc.summary === null) {
    return <p className="mt-2 text-xs text-neutral-500">No summary for this document.</p>;
  }
  return (
    <div className="mt-2 flex flex-col gap-2">
      <p className="whitespace-pre-wrap text-sm text-neutral-700">{doc.summary}</p>
      {doc.suggestedQuestions && doc.suggestedQuestions.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-xs font-medium text-neutral-500">Ask about this document</p>
          {doc.suggestedQuestions.map((question, index) => (
            <button
              key={index}
              type="button"
              onClick={() => onAsk(question)}
              className="rounded border px-2 py-1 text-left text-xs hover:bg-neutral-50"
            >
              {question}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AppPage() {
  const [email, setEmail] = useState<string | null>(null);
  const [docs, setDocs] = useState<Doc[] | null>(null);
  const [openDocId, setOpenDocId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const chatRef = useRef<ChatHandle>(null);

  useEffect(() => {
    if (!getToken()) {
      goToLogin();
      return;
    }
    apiFetch('/auth/me')
      .then(async (res) => {
        if (res.ok) setEmail(((await res.json()) as { email: string }).email);
      })
      .catch(() => setError(NETWORK_ERROR));
    listDocuments()
      .then(setDocs)
      .catch(() => setError('Could not load your documents.'));
  }, []);

  async function onFileChosen(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = ''; // Lets the same file be chosen again after an error.
    if (!file) return;

    setError(null);
    setNotice(null);
    setUploading(true);
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await apiFetch('/documents', { method: 'POST', body: form });
      const body = (await res.json()) as Partial<UploadResult> & { error?: string };
      if (!res.ok) {
        setError(body.error ?? 'Upload failed. Try again.');
        return;
      }
      setNotice(
        body.replaced && body.previousVersion != null
          ? `Replaced ${body.name}: v${body.previousVersion} → v${body.version}.`
          : `Added ${body.name}.`,
      );
      setDocs(await listDocuments());
    } catch {
      setError(NETWORK_ERROR);
    } finally {
      setUploading(false);
    }
  }

  async function onDelete(doc: Doc) {
    if (!window.confirm(`Delete "${doc.name}" permanently? Answers will no longer use its text.`)) return;

    setError(null);
    setNotice(null);
    setDeletingId(doc.id);
    try {
      const res = await apiFetch(`/documents/${doc.id}`, { method: 'DELETE' });
      if (res.status === 404) {
        setError('That document no longer exists.');
      } else if (!res.ok) {
        setError('Could not delete the document. Try again.');
      } else {
        setNotice(`Deleted ${doc.name}.`);
      }
      setDocs(await listDocuments());
    } catch {
      setError(NETWORK_ERROR);
    } finally {
      setDeletingId(null);
    }
  }

  function logOut() {
    clearToken();
    goToLogin();
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="flex items-center justify-between gap-4 border-b px-6 py-3">
        <p className="text-sm text-neutral-600">{email ? `Signed in as ${email}` : 'Loading...'}</p>
        <button type="button" onClick={logOut} className="rounded border px-3 py-1 text-sm">
          Log out
        </button>
      </header>

      <div className="flex flex-1">
        <aside className="flex w-80 flex-col gap-4 border-r p-4">
          <label
            className={`rounded bg-black px-3 py-2 text-center text-sm text-white ${
              uploading ? 'cursor-wait opacity-60' : 'cursor-pointer'
            }`}
          >
            {uploading ? 'Uploading and indexing...' : 'Upload a document'}
            <input
              type="file"
              accept=".pdf,.docx,.txt,.md"
              disabled={uploading}
              onChange={onFileChosen}
              className="hidden"
            />
          </label>
          <p className="text-xs text-neutral-500">
            PDF, DOCX, TXT or MD, up to 10 MB. Uploading a file with the same name replaces the old version.
          </p>

          {error && (
            <p role="alert" className="text-sm text-red-600">
              {error}
            </p>
          )}
          {notice && <p className="text-sm text-green-700">{notice}</p>}

          {docs && docs.length === 0 && <p className="text-sm text-neutral-500">No documents yet.</p>}
          <ul className="flex flex-col gap-2">
            {docs?.map((doc) => (
              <li key={doc.id} className="rounded border p-3">
                <p className="truncate text-sm font-medium" title={doc.name}>
                  {doc.name}
                </p>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-neutral-500">
                    v{doc.version} · {doc.fileType.toUpperCase()} · {new Date(doc.createdAt).toLocaleDateString()}
                  </p>
                  <div className="flex gap-3">
                    <button
                      type="button"
                      onClick={() => setOpenDocId(openDocId === doc.id ? null : doc.id)}
                      className="text-xs underline"
                    >
                      {openDocId === doc.id ? 'Hide' : 'Details'}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDelete(doc)}
                      disabled={deletingId === doc.id}
                      className="text-xs text-red-600 underline disabled:opacity-50"
                    >
                      {deletingId === doc.id ? 'Deleting...' : 'Delete'}
                    </button>
                  </div>
                </div>
                {openDocId === doc.id && <DocDetails doc={doc} onAsk={(question) => chatRef.current?.ask(question)} />}
              </li>
            ))}
          </ul>
        </aside>

        <main className="flex flex-1 flex-col gap-4 p-6">
          <ServerWarmup />
          <Chat ref={chatRef} documentCount={docs === null ? null : docs.length} />
        </main>
      </div>
    </div>
  );
}
