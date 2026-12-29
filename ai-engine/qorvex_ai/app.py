"""HTTP interface for the API. Not published, and every call needs the shared token."""
import asyncio
import hmac
import json
import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Annotated, Any

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, ValidationError

from .agents import TASKS
from .models import BY_ID, CATALOG, EMBEDDING, tag
from .ollama import Chat, EngineError, Ollama
from .prompts import VERSION

log = logging.getLogger("uvicorn.error")


class RunRequest(BaseModel):
    task: str
    model: str
    input: dict[str, Any]


class EmbedRequest(BaseModel):
    texts: Annotated[list[Annotated[str, Field(max_length=20_000)]], Field(min_length=1, max_length=64)]
    query: bool = False


def create_app(ollama: Ollama, token: str) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        yield
        await ollama.http.aclose()

    def authorised(x_engine_token: Annotated[str, Header()] = "") -> None:
        if not hmac.compare_digest(x_engine_token.encode(), token.encode()):
            raise HTTPException(401)

    app = FastAPI(title="TEST IQ engine", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.get("/health")
    async def health() -> dict:
        return {"status": "ok"}

    @app.get("/models", dependencies=[Depends(authorised)])
    async def models() -> dict:
        try:
            have = await ollama.installed()
        except EngineError as e:
            raise HTTPException(503, str(e)) from e
        return {"promptVersion": VERSION, "models": [
            {k: m[k] for k in ("id", "kind", "label", "license", "source", "memoryGb", "sha256")} | {"installed": tag(m["id"]) in have} for m in CATALOG]}

    @app.post("/embed", dependencies=[Depends(authorised)])
    async def embed(body: EmbedRequest) -> dict:
        try:
            return {"model": EMBEDDING, "vectors": await ollama.embed(body.texts, body.query)}
        except EngineError as e:
            raise HTTPException(503, str(e)) from e

    @app.post("/run", dependencies=[Depends(authorised)])
    async def run(body: RunRequest) -> StreamingResponse:
        """One JSON object per line: step, tokens and call while it works, then result or error. Closing the connection stops the model."""
        if body.task not in TASKS or BY_ID.get(body.model, {}).get("kind") != "chat":
            raise HTTPException(400, "Unknown task or model.")
        shape, work = TASKS[body.task]
        try:
            task = shape.model_validate(body.input)
        except ValidationError as e:
            raise HTTPException(400, e.errors(include_url=False, include_input=False)) from e

        async def stream() -> AsyncIterator[str]:
            events: asyncio.Queue[dict | None] = asyncio.Queue()

            async def worker() -> None:
                try:
                    output = await work(task, Chat(ollama, body.model, events.put))
                    await events.put({"event": "result", "output": output, "promptVersion": VERSION})
                except EngineError as e:
                    await events.put({"event": "error", "message": str(e)})
                except Exception:
                    log.exception("Task %s failed", body.task)
                    await events.put({"event": "error", "message": "The AI engine failed. Its log has the details."})
                finally:
                    events.put_nowait(None)

            running = asyncio.create_task(worker())
            try:
                while (event := await events.get()) is not None:
                    yield json.dumps(event) + "\n"
            finally:
                running.cancel()

        return StreamingResponse(stream(), media_type="application/x-ndjson")

    return app


def main() -> FastAPI:
    token = os.environ.get("QORVEX_AI_TOKEN", "")
    if len(token) < 32:
        raise SystemExit("QORVEX_AI_TOKEN is missing.")
    return create_app(Ollama(), token)
