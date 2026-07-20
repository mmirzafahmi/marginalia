"""
main.py — the web server (FastAPI).

Endpoints the React frontend talks to:

  GET  /health        -> quick check that the server is up
  POST /upload        -> accepts a file, stores it in the vector DB
  POST /chat          -> question in, full answer out (non-streaming)
  POST /chat/stream   -> question in, answer streamed back token-by-token

Run it with:  uvicorn main:app --reload
"""

import json
from typing import Literal

from fastapi import FastAPI, UploadFile, File, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

import rag

app = FastAPI(title="Marginalia")

# CORS lets the browser frontend (running on a different port) call this API.
# expose_headers is required so the browser is allowed to READ our custom
# X-Sources header on the streaming response.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Sources"],
)


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ChatRequest(BaseModel):
    question: str
    # The user's highlights + notes from the PDF viewer, pre-formatted as text
    # by the frontend. Optional — empty when there are no annotations.
    annotations: str = ""
    # When True, the model is offered a web_search tool it may choose to use.
    # Default False keeps the app fully local/private.
    web: bool = False
    # Which LLM answers, chosen in the app's Settings.
    provider: str = "local"  # local | anthropic | openai | openrouter
    model: str = ""  # empty -> the provider's default model
    api_key: str = ""  # required for cloud providers; unused for local
    # Prior turns in this conversation, oldest first, NOT including `question`.
    # Lets follow-up questions reference earlier answers.
    history: list[ChatMessage] = []
    # Filename to restrict retrieval to. Empty string searches every uploaded
    # document (the original behavior).
    document: str = ""


@app.get("/health")
def health():
    return {"status": "ok"}


@app.post("/upload")
async def upload(file: UploadFile = File(...)):
    file_bytes = await file.read()
    try:
        n_chunks = rag.ingest_document(file_bytes, file.filename)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    return {"filename": file.filename, "chunks_added": n_chunks}


@app.get("/documents")
def documents():
    return {"documents": rag.list_documents()}


@app.post("/chat")
def chat(req: ChatRequest):
    if not req.question.strip():
        raise HTTPException(status_code=400, detail="Question is empty.")
    return rag.answer_question(
        req.question,
        annotations=req.annotations,
        provider=req.provider,
        model=req.model,
        api_key=req.api_key,
        allow_web=req.web,
        history=[m.model_dump() for m in req.history],
        document=req.document or None,
    )


@app.post("/chat/stream")
def chat_stream(req: ChatRequest):
    if not req.question.strip():
        raise HTTPException(status_code=400, detail="Question is empty.")

    # Retrieve first so we know the sources before streaming the answer.
    context, sources = rag.retrieve(req.question, document=req.document or None)

    if context is None:
        # Nothing to answer from — either no documents at all, or none match
        # the selected document filter.
        msg = (
            f'No content found for "{req.document}".'
            if req.document
            else "No documents have been uploaded yet. Upload a file first."
        )

        def empty():
            yield msg

        return StreamingResponse(empty(), media_type="text/plain")

    # Sources travel in a header (they're known up front); the answer text is
    # the streamed body.
    headers = {"X-Sources": json.dumps(sources)}
    return StreamingResponse(
        rag.stream_answer(
            req.question,
            context,
            annotations=req.annotations,
            allow_web=req.web,
            provider=req.provider,
            model=req.model,
            api_key=req.api_key,
            history=[m.model_dump() for m in req.history],
        ),
        media_type="text/plain",
        headers=headers,
    )
