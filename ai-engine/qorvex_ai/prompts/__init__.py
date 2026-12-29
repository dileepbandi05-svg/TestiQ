"""Prompts are files, so a change shows up in review. The version is stored with every call."""
import hashlib
from pathlib import Path

_FOLDER = Path(__file__).parent
_COMMON = (_FOLDER / "common.md").read_text()
PROMPTS = {p.stem: f"{_COMMON}\n{p.read_text()}".strip() for p in _FOLDER.glob("*.md") if p.stem != "common"}
VERSION = hashlib.sha256("\0".join(f"{k}\0{v}" for k, v in sorted(PROMPTS.items())).encode()).hexdigest()[:12]
