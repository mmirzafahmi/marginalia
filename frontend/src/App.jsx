import { useState, useEffect } from "react";
import PdfViewer from "./PdfViewer.jsx";
import Settings, { PROVIDERS, DEFAULT_MODELS } from "./Settings.jsx";

// Where the FastAPI backend is running.
const API = "http://localhost:8000";

const DEFAULT_CONFIG = { provider: "local", model: DEFAULT_MODELS.local, apiKey: "" };

function loadConfig() {
  try {
    return { ...DEFAULT_CONFIG, ...JSON.parse(localStorage.getItem("llm-config")) };
  } catch {
    return DEFAULT_CONFIG;
  }
}

// Rotating "the model is working" status shown before the first token arrives.
// This is a genuine loading indicator — not fake answer text.
const THINKING_PHRASES = [
  "Thinking",
  "Reading the document",
  "Finding relevant sections",
  "Composing an answer",
];

function Thinking() {
  const [i, setI] = useState(0);
  useEffect(() => {
    const id = setInterval(
      () => setI((n) => (n + 1) % THINKING_PHRASES.length),
      1800
    );
    return () => clearInterval(id);
  }, []);
  return (
    <span className="thinking">
      {THINKING_PHRASES[i]}
      <span className="dots">
        <span>.</span>
        <span>.</span>
        <span>.</span>
      </span>
    </span>
  );
}

export default function App() {
  const [uploadStatus, setUploadStatus] = useState("");
  const [pdf, setPdf] = useState(null); // { url, name } for the viewer
  const [pdfAnnotations, setPdfAnnotations] = useState({}); // { [page]: [ann] }
  const [question, setQuestion] = useState("");
  const [messages, setMessages] = useState([]); // {role, text, sources}
  const [loading, setLoading] = useState(false);
  const [webEnabled, setWebEnabled] = useState(false); // allow the web_search tool
  const [config, setConfig] = useState(loadConfig); // { provider, model, apiKey }
  const [showSettings, setShowSettings] = useState(false);
  const [documents, setDocuments] = useState([]); // filenames already uploaded
  const [selectedDocument, setSelectedDocument] = useState(""); // "" = search all

  function saveConfig(c) {
    setConfig(c);
    localStorage.setItem("llm-config", JSON.stringify(c));
  }

  async function refreshDocuments() {
    try {
      const res = await fetch(`${API}/documents`);
      const data = await res.json();
      setDocuments(data.documents || []);
    } catch {
      /* backend not reachable yet; leave the list as-is */
    }
  }

  useEffect(() => {
    refreshDocuments();
  }, []);

  const providerLabel =
    PROVIDERS.find((p) => p.id === config.provider)?.label || config.provider;

  // Turn the user's highlights + notes into plain text for the model.
  function buildAnnotationText() {
    return Object.values(pdfAnnotations)
      .flat()
      .filter((a) => a.type === "highlight" && (a.text || a.note))
      .map((a) => {
        const bits = [];
        if (a.text) bits.push(`Highlighted: "${a.text}"`);
        if (a.note) bits.push(`Note: "${a.note}"`);
        return "- " + bits.join("  ");
      })
      .join("\n");
  }

  async function handleUpload(e) {
    const file = e.target.files[0];
    if (!file) return;
    setUploadStatus(`Uploading "${file.name}"…`);

    const form = new FormData();
    form.append("file", file);
    try {
      const res = await fetch(`${API}/upload`, { method: "POST", body: form });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || "Upload failed");
      setUploadStatus(`Added "${data.filename}" (${data.chunks_added} chunks).`);
      setSelectedDocument(data.filename); // scope chat to the file just added
      refreshDocuments();

      // If it's a PDF, show it in the viewer. The file is already in the
      // browser, so we render it from a local object URL — no download needed.
      const isPdf =
        file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
      if (isPdf) {
        setPdf((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url); // free the old one
          return { url: URL.createObjectURL(file), name: file.name };
        });
      }
    } catch (err) {
      setUploadStatus(`Error: ${err.message}`);
    }
  }

  function updateLastMessage(fields) {
    setMessages((m) => {
      const copy = [...m];
      copy[copy.length - 1] = { ...copy[copy.length - 1], ...fields };
      return copy;
    });
  }

  async function handleAsk(e) {
    e.preventDefault();
    const q = question.trim();
    if (!q || loading) return;

    // Prior turns, sent so follow-up questions can reference earlier answers.
    // Built before appending this turn's placeholder messages.
    const history = messages
      .filter((m) => m.text)
      .map((m) => ({ role: m.role, content: m.text }));

    setMessages((m) => [
      ...m,
      { role: "user", text: q },
      { role: "assistant", text: "", sources: [] },
    ]);
    setQuestion("");
    setLoading(true);

    try {
      const res = await fetch(`${API}/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: q,
          annotations: buildAnnotationText(),
          web: webEnabled,
          provider: config.provider,
          model: config.model,
          api_key: config.apiKey,
          history,
          document: selectedDocument,
        }),
      });
      if (!res.ok) {
        const data = await res.json();
        throw new Error(data.detail || "Request failed");
      }

      let sources = [];
      const hdr = res.headers.get("X-Sources");
      if (hdr) {
        try {
          sources = JSON.parse(hdr);
        } catch {
          /* ignore malformed header */
        }
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
        updateLastMessage({ text, sources });
      }
    } catch (err) {
      updateLastMessage({ text: `Error: ${err.message}`, sources: [] });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img src="/logo.svg" alt="" className="logo" />
          <h1>Marginalia</h1>
        </div>
        <div className="topbar-right">
          {documents.length > 0 && (
            <select
              className="doc-picker"
              value={selectedDocument}
              onChange={(e) => setSelectedDocument(e.target.value)}
              title="Which document(s) to search when answering"
            >
              <option value="">All documents</option>
              {documents.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          )}
          <label className="upload">
            <input type="file" accept=".pdf,.txt,.md" onChange={handleUpload} />
            <span>Upload a PDF or text file</span>
          </label>
          <button className="settings-btn" onClick={() => setShowSettings(true)}>
            ⚙️ {providerLabel} · {config.model || DEFAULT_MODELS[config.provider]}
          </button>
        </div>
      </header>

      {showSettings && (
        <Settings
          config={config}
          onSave={saveConfig}
          onClose={() => setShowSettings(false)}
        />
      )}
      {uploadStatus && <p className="status">{uploadStatus}</p>}

      <div className="layout">
        {pdf && (
          <section className="viewer-pane">
            <PdfViewer
              fileUrl={pdf.url}
              fileName={pdf.name}
              onAnnotationsChange={setPdfAnnotations}
            />
          </section>
        )}

        <section className="chat-pane">
          <div className="chat">
            {messages.map((m, i) => {
              const streaming =
                loading && i === messages.length - 1 && m.role === "assistant";
              return (
                <div key={i} className={`msg ${m.role}`}>
                  <div className="bubble">
                    {m.text ? m.text : streaming ? <Thinking /> : ""}
                    {m.sources?.length > 0 && (
                      <div className="sources">Sources: {m.sources.join(", ")}</div>
                    )}
                  </div>
                </div>
              );
            })}
            {messages.length === 0 && (
              <p className="empty">Upload a document, then ask a question about it.</p>
            )}
          </div>

          <div className="controls">
            <label className="web-toggle" title="When on, the model may search the web. Queries leave your machine.">
              <input
                type="checkbox"
                checked={webEnabled}
                onChange={(e) => setWebEnabled(e.target.checked)}
              />
              🌐 Allow web search
            </label>
            {messages.length > 0 && (
              <button
                type="button"
                className="new-chat-btn"
                onClick={() => setMessages([])}
                disabled={loading}
              >
                New chat
              </button>
            )}
          </div>

          <form className="ask" onSubmit={handleAsk}>
            <input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask a question about your document…"
            />
            <button type="submit" disabled={loading}>
              Ask
            </button>
          </form>
        </section>
      </div>
    </div>
  );
}
