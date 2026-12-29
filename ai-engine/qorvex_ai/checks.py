"""Checks that do not depend on a model. They decide what of an answer may be shown as fact."""
import json
import re

_CODE = re.compile(r"```(?:ts|typescript|js|javascript)?[ \t]*\n(.*?)```", re.S)
_FORBIDDEN = {
    r"\brequire\s*\(": "It uses require().",
    r"\bimport\s*\(": "It loads code while running.",
    r"\bprocess\s*\.": "It reads the runner's process.",
    r"\beval\s*\(|\bnew\s+Function\b": "It runs text as code.",
    r"\bchild_process\b|\bnode:": "It uses system modules.",
    r"\bwaitForTimeout\s*\(": "It waits a fixed time.",
    r"\btest\.(?:skip|fixme|only)\s*\(": "It skips tests or runs only some.",
}


def numbered(lines: list[str]) -> str:
    return "\n".join(f"{i}. {line}" for i, line in enumerate(lines, 1))


def data(**parts: str | list[str]) -> str:
    """The data block of a prompt. Data cannot close the block itself."""
    blocks = [f"## {name.replace('_', ' ').capitalize()}\n{value if isinstance(value, str) else numbered(value)}" for name, value in parts.items() if value]
    return "<data>\n" + re.sub(r"</?(data|request)>", "", "\n\n".join(blocks)) + "\n</data>"


def code_of(answer: str) -> str | None:
    """The code block of an answer. An answer that starts a block and never ends it was cut off."""
    found = _CODE.search(answer)
    return found.group(1).strip() + "\n" if found else None


_FILE = re.compile(r"^\s*//\s*file:\s*(\S+)[ \t]*\n", re.I)
_LOCATOR = re.compile(r"\.\s*(?:getBy(?:Role|Text|Label|Placeholder|AltText|Title|TestId)|locator|frameLocator)\s*\(")


def files_of(answer: str) -> list[dict[str, str]]:
    """The files of an answer: every block that begins with "// file: path". JSON and CSV cannot hold a comment, but the line is only a label."""
    blocks = re.findall(r"```[\w-]*[ \t]*\n(.*?)```", answer, re.S)
    return [{"path": m.group(1).removeprefix("./"), "code": b[m.end():].strip() + "\n"} for b in blocks if (m := _FILE.match(b))]


def framework_problems(files: list[dict[str, str]], existing: list[str]) -> list[str]:
    """What breaks the conventions of the project's framework. The server checks the details again with the real project."""
    found = []
    taken = {p.lower() for p in existing}
    for path in (paths := [f["path"] for f in files]):
        if not re.fullmatch(r"(?:tests|pages|components|locators|data|keywords|steps|features)/[\w-][\w.-]*(?:/[\w-][\w.-]*)*\.(?:ts|json|csv|feature)", path):
            found.append(f"{path} is not in a folder of the framework.")
        elif path.lower() in taken:
            found.append(f"{path} exists already. Use what is in it, or add a new file.")
    if len({p.lower() for p in paths}) < len(paths):
        found.append("Two files have the same name.")
    if sum(p.endswith(".spec.ts") for p in paths) != 1:
        found.append("There must be exactly one test file, tests/<name>.spec.ts.")
    for file in files:
        path, code = file["path"], file["code"]
        if not path.endswith(".ts"):
            continue
        found += [f"{path}: {message}" for pattern, message in _FORBIDDEN.items() if re.search(pattern, code)]
        if _LOCATOR.search(code) and not path.startswith("locators/"):
            found.append(f"{path}: it has a locator. Locators belong into the folder locators.")
        if path.endswith(".spec.ts"):
            if "fixtures/test'" not in code.replace('"', "'"):
                found.append(f"{path}: it does not import test from ../fixtures/test.")
            if not re.search(r"\btest\s*\(|\b(?:keyword|feature)Tests\s*\(", code):
                found.append(f"{path}: it contains no test.")
    return found


def scenario_problem(s: dict, endpoints: list[dict]) -> str | None:
    """Why a scenario cannot be used, or nothing. It also turns the body from text into JSON."""
    if not 1 <= s["endpoint"] <= len(endpoints):
        return f'"{s["name"]}" uses an endpoint that is not in the list.'
    endpoint = endpoints[s["endpoint"] - 1]
    if {p["name"] for p in s["path"]} != set(endpoint["path"]) or any(not p["value"].strip() for p in s["path"]):
        return f'"{s["name"]}" does not fill in exactly the path parameters {", ".join(endpoint["path"]) or "(none)"}.'
    known = {q.split(":")[0].removesuffix(" (required)") for q in endpoint["query"]}
    if other := [q["name"] for q in s["query"] if q["name"] not in known]:
        return f'"{s["name"]}" uses unknown parameters: {", ".join(other)}.'
    body = s["body"].strip()
    if body and not endpoint["body"]:
        return f'"{s["name"]}" has a body, but {endpoint["label"]} takes none.'
    try:
        s["body"] = json.loads(body) if body else None
    except ValueError:
        return f'"{s["name"]}" has a body that is not valid JSON.'
    if (s["status"] < 400) != (s["kind"] == "positive") or not 200 <= s["status"] <= 499:
        return f'"{s["name"]}" is {s["kind"]} but expects {s["status"]}.'
    if endpoint["statuses"] and s["status"] not in endpoint["statuses"]:
        return f'"{s["name"]}" expects {s["status"]}, which {endpoint["label"]} does not document.'
    if not s["signed_in"] and not endpoint["secured"]:
        s["signed_in"] = True
    return None


def script_problems(code: str) -> list[str]:
    found = [message for pattern, message in _FORBIDDEN.items() if re.search(pattern, code)]
    imports = re.findall(r"""\bimport\b(?!\s*\()[^;'"]*['"]([^'"]+)['"]""", code)
    if "@playwright/test" not in imports:
        found.append("It does not import @playwright/test.")
    if other := sorted({i for i in imports if i != "@playwright/test"}):
        found.append(f"It imports {', '.join(other)}.")
    if not re.search(r"\btest\s*\(", code):
        found.append("It contains no test.")
    if "expect(" not in code:
        found.append("It checks nothing.")
    if re.search(r"""\.goto\(\s*['"`]https?:""", code):
        found.append("It opens a fixed address instead of a path.")
    return found


def quoted(quote: str, *sources: str) -> str | None:
    """The part of a quote that really occurs in the data, apart from spacing and list marks. Models like to put a label in front."""
    def flat(text: str) -> str:
        return " ".join(re.sub(r"(?m)^\s*[-*]\s+", "", text).split())
    text, whole = flat(quote), [flat(s).lower() for s in sources]
    if not any(text.lower() in s for s in whole):
        text = text.strip("\"'`")
    for _ in range(3):
        if len(text) > 3 and any(text.lower() in s for s in whole):
            return text
        shorter = re.sub(r"^[\w ]{1,20}:\s+", "", text)
        if shorter == text:
            return None
        text = shorter
    return None


def cosine(a: list[float], b: list[float]) -> float:
    # Ollama returns unit vectors.
    return sum(x * y for x, y in zip(a, b, strict=True))
