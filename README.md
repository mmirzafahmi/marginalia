# Marginalia 📄💬

*Chat with your documents — and mark them up.*

A small full-stack AI app: upload a PDF or text file, ask questions about it, and
highlight/annotate it. Answers come from a **local LLM** (via Ollama) or a cloud
model of your choice, grounded in your document using **RAG** (Retrieval-Augmented
Generation).

Everything runs on your machine — **no API keys, no per-token costs**. This is a
learning project and a portfolio piece: the kind of thing a small business would
actually pay a freelancer to build.

```
┌──────────────┐      ┌──────────────────────────┐      ┌──────────────┐
│  React (UI)  │ ───▶ │  FastAPI backend         │ ───▶ │  Ollama      │
│  upload+chat │      │  chunk → embed → retrieve │      │  (local LLM) │
│              │ ◀─── │  (ChromaDB, local)        │ ◀─── │  writes ans. │
└──────────────┘      └──────────────────────────┘      └──────────────┘
```

## What you'll learn

- **RAG** — the core pattern behind almost every "chat with your data" product.
- Running and calling a **local LLM** (Ollama) from a backend.
- Wiring a **React frontend** to a **Python API**.
- Using a **vector database** (ChromaDB) for semantic search.

---

## Prerequisites

You already have Python 3, Node.js, and git. You also need **Ollama** to run the
local model:

1. Install it from <https://ollama.com/download> (there's a Windows installer).
2. Pull a small, fast model:

   ```bash
   ollama pull llama3.2
   ```

   Ollama then serves the model at `http://localhost:11434` in the background.
   (`llama3.2` is a 3B model — good on most laptops. Bigger models like
   `llama3.1:8b` are smarter but slower and need more RAM.)

---

## 1. Run the backend

```bash
cd backend

# Create and activate a virtual environment
python -m venv .venv
source .venv/Scripts/activate      # Git Bash on Windows
# .venv\Scripts\activate           # (PowerShell / cmd)
# source .venv/bin/activate        # (macOS / Linux)

# Install dependencies
pip install -r requirements.txt

# Start the server
uvicorn main:app --reload
```

The API is now running at <http://localhost:8000>.
Check it: <http://localhost:8000/health> should return `{"status":"ok"}`.

> No `.env` file is required. Create one from `.env.example` only if you want to
> use a different model than `llama3.2`.
>
> The **first** file upload downloads a small local embedding model (~90 MB),
> so it takes a few extra seconds. After that it's fast.

## 2. Run the frontend (in a second terminal)

```bash
cd frontend
npm install
npm run dev
```

Open the URL it prints (usually <http://localhost:5173>).

## 3. Use it

1. Click **Upload** and pick a PDF or `.txt`/`.md` file.
2. Ask a question in the box at the bottom.
3. You get an answer plus the source file it used.

---

## How it works (the 3 RAG steps)

All the interesting code is in [`backend/rag.py`](backend/rag.py):

1. **Ingest** — the document is split into overlapping ~1000-character chunks.
   ChromaDB converts each chunk into an *embedding* (numbers capturing meaning)
   and stores it.
2. **Retrieve** — your question is embedded too, and Chroma returns the few
   chunks closest in meaning.
3. **Generate** — those chunks are handed to the local LLM as context, with an
   instruction to answer *only* from them. That's what keeps answers grounded.

---

## Troubleshooting

- **"Could not reach the local model…"** — Ollama isn't running or the model
  isn't pulled. Run `ollama pull llama3.2`, and check `ollama list`.
- **Answers are slow** — normal for a local model on CPU. Try a smaller model,
  or one that fits in your GPU's memory.

---

## Ideas to extend it (great for your portfolio)

- ✅ **Streaming answers** — done. The `/chat/stream` endpoint streams the
  answer token-by-token (Ollama `stream=True` + FastAPI `StreamingResponse`);
  the React frontend reads the body with a stream reader and appends as it
  arrives. Sources travel in the `X-Sources` response header.
- ✅ **PDF viewer + annotations** — done. Uploaded PDFs render in a side pane
  (`react-pdf` / pdf.js). You can draw **highlight boxes with notes** and
  **freehand pen** marks on an SVG overlay; annotations are saved in the browser
  (localStorage) per file. See [`frontend/src/PdfViewer.jsx`](frontend/src/PdfViewer.jsx).
- ✅ **Annotation-aware chat** — done. The text under each highlight is
  extracted from the PDF (via pdf.js `getTextContent`) and, together with your
  notes, sent to the model with every question. So you can ask "what did I
  highlight?" or "summarize my notes" and the model answers from your markup.
- ✅ **Optional web search (tool calling)** — done. A **"Allow web search"**
  toggle in the chat (default OFF) offers the model a `web_search` tool. When
  on, the model decides on its own whether to search; if it does, the backend
  runs a DuckDuckGo search (`ddgs`, no API key), feeds the results back, and the
  model answers — a real agentic loop. **Privacy note:** with the toggle ON,
  your search queries leave your machine; OFF keeps everything local.
- ✅ **Provider settings (local or cloud)** — done. A **⚙️ Settings** page lets
  you switch the answering model between **Local (Ollama)**, **Anthropic**,
  **OpenAI**, and **OpenRouter**. Cloud API keys are stored only in the browser
  and sent per request. The backend hides all providers behind one
  `generate()` function in [`backend/providers.py`](backend/providers.py), so
  the rest of the app is model-agnostic. Local is the default; cloud providers
  need `pip install -r requirements.txt` (adds `anthropic` + `openai`).
- **Show which chunk** the answer came from, not just the filename.
- **Multiple documents** with a dropdown to pick which one to query.
- **Chat memory** — let follow-up questions reference earlier ones.
- **Model switcher** — let the UI pick between installed Ollama models.
