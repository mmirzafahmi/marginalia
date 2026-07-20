"""
providers.py — the "which LLM answers" layer.

This isolates every model provider behind ONE function, generate(), so the rest
of the app doesn't care whether the answer comes from a local model or the
cloud. Adding a provider means adding one branch here.

Supported providers:
  - "local"      -> Ollama (on your machine, free, private)
  - "anthropic"  -> Claude   (needs an API key)
  - "openai"     -> OpenAI   (needs an API key)
  - "openrouter" -> OpenRouter, an OpenAI-compatible gateway to many models

Each branch yields the answer as a stream of text chunks. When allow_web is on,
it runs an agentic tool loop: the model may call web_search, we run it, feed the
results back, and it answers.

Cloud SDKs (anthropic, openai) are imported lazily inside each branch so the app
still runs with only the local provider installed.
"""

import json
import os

# Tool schema in OpenAI/Ollama shape (these two share the same tool-call format).
_OPENAI_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": (
                "Search the public web for current or external information that "
                "is NOT in the document. Returns a few result snippets."
            ),
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string", "description": "The search query"}},
                "required": ["query"],
            },
        },
    }
]

# Same tool, in Anthropic's shape.
_ANTHROPIC_TOOLS = [
    {
        "name": "web_search",
        "description": (
            "Search the public web for current or external information that is "
            "NOT in the document. Returns a few result snippets."
        ),
        "input_schema": {
            "type": "object",
            "properties": {"query": {"type": "string", "description": "The search query"}},
            "required": ["query"],
        },
    }
]

_MAX_WEB_ROUNDS = 4


def _announce_search(query: str) -> str:
    """Text streamed to the chat while the model is using the web_search tool."""
    return f"_🔍 Searching the web: {query}_\n\n"


def _default_model(provider: str) -> str:
    return {
        "local": os.getenv("OLLAMA_MODEL", "qwen2.5:7b"),
        "anthropic": "claude-opus-4-8",
        "openai": "gpt-4o-mini",
        "openrouter": "openai/gpt-4o-mini",
    }.get(provider, "qwen2.5:7b")


def generate(provider, model, api_key, system, user, allow_web, web_search, history=None):
    """Route to the chosen provider. Yields the answer as text chunks.

    history is prior conversation turns as [{"role": "user"/"assistant",
    "content": str}, ...], oldest first, NOT including the current question
    (that's `user`).
    """
    history = history or []
    model = (model or "").strip() or _default_model(provider)
    try:
        if provider == "local":
            yield from _ollama(model, system, user, allow_web, web_search, history)
        elif provider == "anthropic":
            yield from _anthropic(model, api_key, system, user, allow_web, web_search, history)
        elif provider in ("openai", "openrouter"):
            base_url = "https://openrouter.ai/api/v1" if provider == "openrouter" else None
            yield from _openai(model, api_key, base_url, system, user, allow_web, web_search, history)
        else:
            yield f"[Unknown provider: {provider}]"
    except Exception as e:
        # The HTTP stream may have started, so surface errors as text.
        yield f"\n\n[Error from {provider} ({model}): {e}]"


# ---------------------------------------------------------------------------
# Local — Ollama
# ---------------------------------------------------------------------------
def _ollama(model, system, user, allow_web, web_search, history):
    import ollama

    options = {"temperature": 0.2, "num_ctx": 8192}
    messages = [{"role": "system", "content": system}, *history, {"role": "user", "content": user}]

    if not allow_web:
        for chunk in ollama.chat(model=model, messages=messages, options=options, stream=True):
            yield chunk["message"]["content"] or ""
        return

    # Agent loop: ask the model, and if it asks to call web_search, run it and
    # feed the result back in, then ask again — up to _MAX_WEB_ROUNDS times.
    for _ in range(_MAX_WEB_ROUNDS):
        resp = ollama.chat(model=model, messages=messages, tools=_OPENAI_TOOLS, options=options)
        msg = resp["message"]
        tool_calls = msg.get("tool_calls")
        if not tool_calls:
            yield msg.get("content") or ""
            return
        messages.append(msg)
        for call in tool_calls:
            args = call["function"]["arguments"] or {}
            query = args.get("query", "")
            yield _announce_search(query)
            messages.append(
                {"role": "tool", "content": web_search(query), "tool_name": "web_search"}
            )
    final = ollama.chat(model=model, messages=messages, options=options)
    yield final["message"].get("content") or ""


# ---------------------------------------------------------------------------
# OpenAI and OpenRouter (same API; OpenRouter just uses a different base_url)
# ---------------------------------------------------------------------------
def _openai(model, api_key, base_url, system, user, allow_web, web_search, history):
    from openai import OpenAI

    client = OpenAI(api_key=api_key, base_url=base_url)
    messages = [{"role": "system", "content": system}, *history, {"role": "user", "content": user}]

    if not allow_web:
        stream = client.chat.completions.create(
            model=model, messages=messages, temperature=0.2, stream=True
        )
        for chunk in stream:
            delta = chunk.choices[0].delta.content
            if delta:
                yield delta
        return

    # Agent loop: ask the model, and if it asks to call web_search, run it and
    # feed the result back in, then ask again — up to _MAX_WEB_ROUNDS times.
    for _ in range(_MAX_WEB_ROUNDS):
        resp = client.chat.completions.create(
            model=model, messages=messages, tools=_OPENAI_TOOLS, temperature=0.2
        )
        msg = resp.choices[0].message
        if not msg.tool_calls:
            yield msg.content or ""
            return
        messages.append(
            {
                "role": "assistant",
                "content": msg.content,
                "tool_calls": [
                    {
                        "id": tc.id,
                        "type": "function",
                        "function": {"name": tc.function.name, "arguments": tc.function.arguments},
                    }
                    for tc in msg.tool_calls
                ],
            }
        )
        for tc in msg.tool_calls:
            try:
                args = json.loads(tc.function.arguments or "{}")
            except json.JSONDecodeError:
                args = {}
            query = args.get("query", "")
            yield _announce_search(query)
            messages.append(
                {"role": "tool", "tool_call_id": tc.id, "content": web_search(query)}
            )
    final = client.chat.completions.create(model=model, messages=messages, temperature=0.2)
    yield final.choices[0].message.content or ""


# ---------------------------------------------------------------------------
# Anthropic (Claude)
# ---------------------------------------------------------------------------
def _anthropic(model, api_key, system, user, allow_web, web_search, history):
    import anthropic

    client = anthropic.Anthropic(api_key=api_key)

    if not allow_web:
        with client.messages.stream(
            model=model, max_tokens=2048, system=system,
            messages=[*history, {"role": "user", "content": user}],
        ) as stream:
            for text in stream.text_stream:
                yield text
        return

    messages = [*history, {"role": "user", "content": user}]
    # Agent loop: ask the model, and if it asks to call web_search, run it and
    # feed the result back in, then ask again — up to _MAX_WEB_ROUNDS times.
    for _ in range(_MAX_WEB_ROUNDS):
        resp = client.messages.create(
            model=model, max_tokens=2048, system=system,
            tools=_ANTHROPIC_TOOLS, messages=messages,
        )
        if resp.stop_reason == "tool_use":
            messages.append({"role": "assistant", "content": resp.content})
            results = []
            for block in resp.content:
                if block.type == "tool_use" and block.name == "web_search":
                    query = block.input.get("query", "")
                    yield _announce_search(query)
                    results.append(
                        {"type": "tool_result", "tool_use_id": block.id, "content": web_search(query)}
                    )
            messages.append({"role": "user", "content": results})
            continue
        for block in resp.content:
            if block.type == "text":
                yield block.text
        return
    final = client.messages.create(
        model=model, max_tokens=2048, system=system, messages=messages
    )
    for block in final.content:
        if block.type == "text":
            yield block.text
