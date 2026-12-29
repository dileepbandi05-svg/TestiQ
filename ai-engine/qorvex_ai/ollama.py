"""Calls to the local Ollama server. Every call is reported, so the API can keep an audit record of it."""
import hashlib
import json
import time
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
from pydantic import BaseModel, ValidationError

from .models import EMBEDDING, OLLAMA_URL, tag

Emit = Callable[[dict[str, Any]], Awaitable[None]]


class EngineError(Exception):
    """A message meant for the user."""


class Ollama:
    def __init__(self, base_url: str = OLLAMA_URL, transport: httpx.AsyncBaseTransport | None = None):
        # Loading a model from a slow disk can take minutes before the first word.
        self.http = httpx.AsyncClient(base_url=base_url, timeout=httpx.Timeout(300, connect=5), transport=transport)

    async def installed(self) -> dict[str, str]:
        """Name to digest."""
        try:
            answer = (await self.http.get("/api/tags", timeout=5)).raise_for_status()
        except httpx.HTTPError as e:
            raise EngineError("The model runtime does not answer.") from e
        return {m["name"]: m["digest"] for m in answer.json()["models"]}

    async def embed(self, texts: list[str], query: bool = False) -> list[list[float]]:
        # The model was trained with these prefixes. Without them similar texts score lower.
        prefix = "search_query: " if query else "search_document: "
        try:
            answer = await self.http.post("/api/embed", json={"model": tag(EMBEDDING), "input": [prefix + t for t in texts]})
        except httpx.HTTPError as e:
            raise EngineError("The model runtime does not answer.") from e
        return self._ok(answer).json()["embeddings"]

    @staticmethod
    def _ok(answer: httpx.Response) -> httpx.Response:
        if answer.status_code == 404:
            raise EngineError("The model is not installed.")
        if answer.is_error:
            raise EngineError(f"The model runtime reported an error: {answer.text[:300]}")
        return answer


class Chat:
    """One analysis: which model it uses, and where its progress and call records go."""

    def __init__(self, ollama: Ollama, model: str, emit: Emit, context: int = 8192):
        self.ollama, self.model, self.emit, self.context = ollama, model, emit, context

    async def text(self, step: str, system: str, user: str, *, limit: int, schema: dict | None = None, temperature: float = 0.2) -> str:
        await self.emit({"event": "step", "step": step})
        body: dict[str, Any] = {
            "model": tag(self.model), "stream": True, "think": False,
            "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
            "options": {"temperature": temperature, "num_ctx": self.context, "num_predict": limit},
        }
        if schema:
            body["format"] = schema
        started, parts, end, told = time.monotonic(), [], {}, 0.0
        outcome = "failed"
        try:
            async with self.ollama.http.stream("POST", "/api/chat", json=body) as answer:
                if answer.is_error:
                    await answer.aread()
                self.ollama._ok(answer)
                async for line in answer.aiter_lines():
                    part = json.loads(line)
                    if "error" in part:
                        raise EngineError(f"The model stopped: {part['error']}")
                    parts.append(part["message"]["content"])
                    if time.monotonic() - told > 1:
                        told = time.monotonic()
                        await self.emit({"event": "tokens", "count": len(parts)})
                    if part.get("done"):
                        end = part
            outcome = "cut_off" if end.get("done_reason") == "length" else "completed"
        except httpx.HTTPError as e:
            raise EngineError("The model runtime does not answer.") from e
        finally:
            text = "".join(parts)
            await self.emit({
                "event": "call", "step": step, "model": self.model, "system": system, "prompt": user, "response": text, "outcome": outcome,
                "promptTokens": end.get("prompt_eval_count", 0), "responseTokens": end.get("eval_count", len(parts)),
                "durationMs": round((time.monotonic() - started) * 1000),
                "promptSha256": hashlib.sha256((system + "\0" + user).encode()).hexdigest(),
            })
        return text

    async def structured[T: BaseModel](self, step: str, system: str, user: str, shape: type[T], *, limit: int) -> T:
        """An answer that fits `shape`. The runtime enforces the form, so what remains is a cut-off or out-of-range answer: one more try."""
        for temperature in (0.2, 0.6):
            text = await self.text(step, system, user, limit=limit, schema=shape.model_json_schema(), temperature=temperature)
            try:
                return shape.model_validate_json(text)
            except ValidationError:
                continue
        raise EngineError("The model did not give a usable answer. Try again, or use a larger model.")
