"""
rag.py — the "brain" of the app (retrieval + prompt building).

RAG = Retrieval-Augmented Generation:

  1. INGEST  : split an uploaded document into chunks and store them in a vector
               database (ChromaDB), which embeds each chunk so we can search by
               meaning.
  2. RETRIEVE: find the chunks closest in meaning to the question.
  3. GENERATE: hand those chunks to an LLM to answer using only that context.

The GENERATE step is delegated to providers.py, so the model can be a local
Ollama model or a cloud model (Anthropic / OpenAI / OpenRouter) — chosen at
request time from the app's settings. Embeddings always run locally and free.
"""

import uuid

import chromadb
from pypdf import PdfReader
from dotenv import load_dotenv

import providers

load_dotenv()

# ---------------------------------------------------------------------------
# Vector store (ChromaDB) — local embeddings, downloaded once (~90 MB).
# ---------------------------------------------------------------------------
_chroma = chromadb.PersistentClient(path="./chroma_db")
_collection = _chroma.get_or_create_collection(name="documents")


# ---------------------------------------------------------------------------
# Step 1 — INGEST
# ---------------------------------------------------------------------------
def _extract_text(file_bytes: bytes, filename: str) -> str:
    if filename.lower().endswith(".pdf"):
        import io

        reader = PdfReader(io.BytesIO(file_bytes))
        return "\n".join((page.extract_text() or "") for page in reader.pages)
    return file_bytes.decode("utf-8", errors="ignore")


def _chunk_text(text: str, chunk_size: int = 1000, overlap: int = 150) -> list[str]:
    text = text.strip()
    chunks = []
    start = 0
    while start < len(text):
        chunks.append(text[start : start + chunk_size])
        start += chunk_size - overlap
    return [c for c in chunks if c.strip()]


def ingest_document(file_bytes: bytes, filename: str) -> int:
    text = _extract_text(file_bytes, filename)
    if not text.strip():
        raise ValueError("Could not extract any text from this file.")
    chunks = _chunk_text(text)
    _collection.add(
        documents=chunks,
        ids=[str(uuid.uuid4()) for _ in chunks],
        metadatas=[{"source": filename} for _ in chunks],
    )
    return len(chunks)


def list_documents() -> list[str]:
    """Distinct filenames currently in the vector store, for the document picker."""
    if _collection.count() == 0:
        return []
    metadatas = _collection.get(include=["metadatas"])["metadatas"]
    return sorted({m.get("source", "unknown") for m in metadatas})


# ---------------------------------------------------------------------------
# Step 2 — RETRIEVE
# ---------------------------------------------------------------------------
def retrieve(
    question: str, n_results: int = 4, document: str | None = None
) -> tuple[str | None, list[str]]:
    """Find chunks closest in meaning. Returns (context, sources); context is
    None when no documents exist yet (or none match `document`, if given).

    document, when set, restricts the search to chunks from that one file —
    otherwise the whole collection is searched.
    """
    if _collection.count() == 0:
        return None, []
    where = {"source": document} if document else None
    results = _collection.query(query_texts=[question], n_results=n_results, where=where)
    chunks = results["documents"][0]
    if not chunks:
        return None, []
    sources = list(dict.fromkeys(m.get("source", "unknown") for m in results["metadatas"][0]))
    return "\n\n---\n\n".join(chunks), sources


def _build_prompt(context, question, annotations="", allow_web=False) -> tuple[str, str]:
    """Build the (system, user) prompt pair used by every provider."""
    system = (
        "You answer questions using the document excerpts provided by the user. "
        "The user may also share their own highlights and notes from the "
        "document; treat those as important and answer questions about them "
        "directly (for example, 'what did I highlight?' or 'summarize my notes'). "
    )
    if allow_web:
        system += (
            "You also have a web_search tool. Decide for yourself when to use it "
            "— you do NOT need to be asked. Search whenever the question involves "
            "current or recent information, or when the document doesn't contain "
            "the answer, then combine the web results with the document in your "
            "reply. If the document already fully answers the question, just "
            "answer directly without searching. Be concise."
        )
    else:
        system += (
            "If the answer isn't in the provided material, say you don't know "
            "based on the document. Be concise."
        )

    parts = [f"Document excerpts:\n\n{context}"]
    if annotations and annotations.strip():
        parts.append(
            "The user's own highlights and notes on this document "
            f"(what they marked as important):\n\n{annotations}"
        )
    parts.append(f"Question: {question}")
    return system, "\n\n".join(parts)


# ---------------------------------------------------------------------------
# Web search — the tool the model may call (runs locally, free, no API key).
# ---------------------------------------------------------------------------
def web_search(query: str, max_results: int = 5) -> str:
    try:
        from ddgs import DDGS
    except ImportError:
        try:
            from duckduckgo_search import DDGS
        except ImportError:
            return "Web search is unavailable (the 'ddgs' package isn't installed)."
    try:
        with DDGS() as ddgs:
            results = list(ddgs.text(query, max_results=max_results))
    except Exception as e:
        return f"Web search failed: {e}"
    if not results:
        return "No web results found."
    return "\n\n".join(
        f"{r.get('title', '')}\n{r.get('body', '')}\nSource: {r.get('href', '')}"
        for r in results
    )


# ---------------------------------------------------------------------------
# Step 3 — GENERATE (delegated to the chosen provider)
# ---------------------------------------------------------------------------
# Prior turns sent with each request; older messages are dropped to keep the
# prompt from growing unbounded (especially for local models' small context).
_MAX_HISTORY_MESSAGES = 12


def stream_answer(
    question, context, annotations="", allow_web=False,
    provider="local", model=None, api_key="", history=None,
):
    """Generator yielding the answer as text chunks, from the chosen provider."""
    system, user = _build_prompt(context, question, annotations, allow_web)
    history = (history or [])[-_MAX_HISTORY_MESSAGES:]
    yield from providers.generate(provider, model, api_key, system, user, allow_web, web_search, history)


def answer_question(
    question, n_results=4, annotations="", provider="local", model=None,
    api_key="", allow_web=False, history=None, document=None,
) -> dict:
    """Non-streaming answer (used by the /chat endpoint)."""
    context, sources = retrieve(question, n_results, document=document)
    if context is None:
        return {"answer": "No documents have been uploaded yet. Upload a file first.", "sources": []}
    system, user = _build_prompt(context, question, annotations, allow_web)
    history = (history or [])[-_MAX_HISTORY_MESSAGES:]
    text = "".join(
        providers.generate(provider, model, api_key, system, user, allow_web, web_search, history)
    )
    return {"answer": text, "sources": sources}
