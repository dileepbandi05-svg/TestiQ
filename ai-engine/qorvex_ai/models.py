"""The verified models, and their installation: `python -m qorvex_ai.models install [id ...]`.

Weights come from Docker Hub as published there, are checked against the SHA-256 in models.json and handed to Ollama.
Only this command needs the internet, once per model.
"""
import hashlib
import json
import os
import sys
import tempfile
import time
from pathlib import Path

import httpx

CATALOG: list[dict] = json.loads(Path(__file__).with_name("models.json").read_text())
BY_ID = {m["id"]: m for m in CATALOG}
EMBEDDING = next(m["id"] for m in CATALOG if m["kind"] == "embedding")
OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://ollama:11434")


def tag(model_id: str) -> str:
    return f"qorvex/{model_id}:latest"


def installed(ollama: httpx.Client) -> set[str]:
    return {m["name"] for m in ollama.get("/api/tags").raise_for_status().json()["models"]}


def download(model: dict, to: Path) -> None:
    repository = model["repository"]
    with httpx.Client(follow_redirects=True, timeout=60) as web:
        token = web.get("https://auth.docker.io/token", params={
            "service": "registry.docker.io", "scope": f"repository:{repository}:pull"}).raise_for_status().json()["token"]
        digest, shown = hashlib.sha256(), 0.0
        # httpx drops the Authorization header when the registry redirects to its storage host.
        with web.stream("GET", f"https://registry-1.docker.io/v2/{repository}/blobs/sha256:{model['sha256']}",
                        headers={"Authorization": f"Bearer {token}"}) as answer, to.open("wb") as file:
            answer.raise_for_status()
            for part in answer.iter_bytes(1 << 20):
                file.write(part)
                digest.update(part)
                if time.monotonic() - shown > 10:
                    shown = time.monotonic()
                    print(f"  {file.tell() / model['bytes']:.0%}", flush=True)
    if digest.hexdigest() != model["sha256"]:
        raise SystemExit(f"{model['label']}: the checksum does not match, so the file was not installed.")


def install(model: dict, ollama: httpx.Client) -> None:
    blob = f"/api/blobs/sha256:{model['sha256']}"
    if ollama.head(blob).status_code != 200:
        print(f"{model['label']}: downloading {model['bytes'] / 1e9:.1f} GB ({model['license']})", flush=True)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "model.gguf"
            download(model, path)
            with path.open("rb") as file:
                ollama.post(blob, content=iter(lambda: file.read(1 << 20), b""), timeout=600).raise_for_status()
    ollama.post("/api/create", timeout=600, json={
        "model": tag(model["id"]), "stream": False, "files": {model["file"]: f"sha256:{model['sha256']}"},
        "license": f"{model['license']}, {model['source']}"}).raise_for_status()
    print(f"{model['label']}: installed", flush=True)


def main(args: list[str]) -> None:
    if args[:1] != ["install"]:
        raise SystemExit("Usage: python -m qorvex_ai.models install [model id ...]")
    wanted = args[1:] or os.environ.get("QORVEX_AI_MODELS", "").replace(",", " ").split() or ["qwen3.5-4b"]
    if unknown := [i for i in wanted if i not in BY_ID]:
        raise SystemExit(f"Unknown model: {', '.join(unknown)}. Choose from {', '.join(BY_ID)}.")
    with httpx.Client(base_url=OLLAMA_URL, timeout=30) as ollama:
        have = installed(ollama)
        for model_id in dict.fromkeys([*wanted, EMBEDDING]):
            if tag(model_id) in have:
                print(f"{BY_ID[model_id]['label']}: already installed", flush=True)
            else:
                install(BY_ID[model_id], ollama)


if __name__ == "__main__":
    main(sys.argv[1:])
