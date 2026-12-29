"""One LangGraph graph per task. Each drafts with the model, checks the draft with plain code, and repairs it at most a fixed number of times."""
import re
from collections.abc import Awaitable, Callable
from typing import Any, TypedDict

from langgraph.graph import END, START, StateGraph
from pydantic import BaseModel

from .checks import code_of, cosine, data, files_of, framework_problems, quoted, scenario_problem, script_problems
from .ollama import Chat, EngineError
from .prompts import PROMPTS
from .shapes import (
    ApiScenarios, ApiScenariosInput, AssistantInput, Cases, Command, CommandInput, Endpoint, DefectTriage, DefectTriageInput, FailureAnalysis, FailureAnalysisInput, Requirement,
    RequirementAnalysis, RequirementAnalysisInput, ScriptGenerationInput, SecurityFinding, SecurityFindingInput, TestGenerationInput,
)

SAME_CASE = 0.93


def _requirement(r: Requirement) -> dict[str, str | list[str]]:
    return {"requirement": f"{r.title}\n{r.description}".strip(), "acceptance_criteria": r.criteria}


async def analyse_requirement(task: RequirementAnalysisInput, chat: Chat) -> dict:
    prompt = data(**_requirement(task.requirement), other_requirements=task.related)
    answer = await chat.structured("Reading the requirement", PROMPTS["requirement_analysis"], prompt, RequirementAnalysis, limit=1400)
    text = "\n".join([task.requirement.title, task.requirement.description, *task.requirement.criteria])
    result = answer.model_dump()
    result["ambiguities"] = [{**a, "quote": q} for a in result["ambiguities"] if (q := quoted(a["quote"], text))]
    # Small models repeat themselves.
    for name in ("missing", "suggested_criteria"):
        result[name] = list(dict.fromkeys(result[name]))
    return result


class _CaseState(TypedDict):
    cases: list[dict]
    vectors: list[list[float]]
    uncovered: list[int]
    rounds: int


async def generate_test_cases(task: TestGenerationInput, chat: Chat) -> dict:
    criteria = task.requirement.criteria
    # Two more rounds than needed: some drafts are dropped as duplicates.
    most_rounds = -(-task.count // 3) + 2

    async def draft(state: _CaseState) -> dict:
        wanted = min(3, task.count - len(state["cases"]))
        techniques = task.techniques[state["rounds"] % len(task.techniques):] + task.techniques[:state["rounds"] % len(task.techniques)]
        ask = f"Write {wanted} test case{'s' if wanted > 1 else ''}. Techniques to use, most wanted first: {', '.join(techniques)}."
        if state["uncovered"]:
            ask += f" Begin with acceptance criteria {', '.join(map(str, state['uncovered']))}, which no case checks yet."
        prompt = data(**_requirement(task.requirement), cases_that_already_exist=task.existing + [c["title"] for c in state["cases"]], wishes_of_the_tester=task.instructions)
        answer = await chat.structured(f"Writing test cases ({len(state['cases'])} of {task.count} ready)", PROMPTS["test_generation"], f"{prompt}\n\n{ask}", Cases, limit=500 * wanted + 400)
        return {"cases": state["cases"] + [c.model_dump() for c in answer.cases], "rounds": state["rounds"] + 1}

    async def check(state: _CaseState) -> dict:
        vectors, cases = list(state["vectors"]), state["cases"][:len(state["vectors"])]
        fresh = state["cases"][len(vectors):]
        texts = [c["title"] + "\n" + "\n".join(s["action"] for s in c["steps"]) for c in fresh]
        titles = {t.lower() for t in task.existing} | {c["title"].lower() for c in cases}
        for case, vector in zip(fresh, await chat.ollama.embed(texts), strict=True):
            if len(cases) == task.count or case["title"].lower() in titles or any(cosine(vector, v) > SAME_CASE for v in vectors):
                continue
            titles.add(case["title"].lower())
            case["criteria"] = sorted({n for n in case["criteria"] if 1 <= n <= len(criteria)})
            cases.append(case)
            vectors.append(vector)
        covered = {n for c in cases for n in c["criteria"]}
        return {"cases": cases, "vectors": vectors, "uncovered": [n for n in range(1, len(criteria) + 1) if n not in covered]}

    def enough(state: _CaseState) -> str:
        return END if len(state["cases"]) >= task.count or state["rounds"] >= most_rounds else "draft"

    graph = StateGraph(_CaseState)
    graph.add_node("draft", draft)
    graph.add_node("check", check)
    graph.add_edge(START, "draft")
    graph.add_edge("draft", "check")
    graph.add_conditional_edges("check", enough, ["draft", END])
    end = await graph.compile().ainvoke({"cases": [], "vectors": [], "uncovered": [], "rounds": 0}, {"recursion_limit": 50})
    if not end["cases"]:
        raise EngineError("The model only repeated test cases that already exist.")
    return {"cases": end["cases"], "uncovered": end["uncovered"]}


def _endpoint(e: Endpoint) -> str:
    parts = [("path parameters", e.path), ("query", e.query), ("body", e.body), ("answers", list(map(str, e.statuses)))]
    return f"{e.label} {e.name}. {'Needs sign-in' if e.secured else 'Open to everyone'}." + "".join(f"\n   {name}: {'; '.join(values)}" for name, values in parts if values)


class _ScenarioState(TypedDict):
    scenarios: list[dict]
    problems: list[str]
    uncovered: list[int]
    rounds: int


async def write_api_scenarios(task: ApiScenariosInput, chat: Chat) -> dict:
    criteria = task.requirement.criteria
    endpoints = [e.model_dump() for e in task.endpoints]
    most_rounds = -(-task.count // 3) + 2
    base = {**_requirement(task.requirement), "endpoints": [_endpoint(e) for e in task.endpoints]}

    async def draft(state: _ScenarioState) -> dict:
        wanted = min(3, task.count - len(state["scenarios"]))
        ask = f"Write {wanted} scenario{'s' if wanted > 1 else ''}. Include positive and negative ones."
        if state["uncovered"]:
            ask += f" Begin with acceptance criteria {', '.join(map(str, state['uncovered']))}, which no scenario checks yet."
        if state["problems"]:
            ask += f" These were wrong, do not repeat the mistake: {' '.join(state['problems'][-4:])}"
        prompt = data(**base, scenarios_that_already_exist=[s["name"] for s in state["scenarios"]], wishes_of_the_tester=task.instructions)
        answer = await chat.structured(f"Writing scenarios ({len(state['scenarios'])} of {task.count} ready)", PROMPTS["api_scenarios"], f"{prompt}\n\n{ask}", ApiScenarios, limit=350 * wanted + 400)
        kept, problems = list(state["scenarios"]), list(state["problems"])
        for scenario in (s.model_dump() for s in answer.scenarios):
            if problem := scenario_problem(scenario, endpoints):
                problems.append(problem)
                continue
            same = {k: v for k, v in scenario.items() if k not in ("name", "criteria")}
            if len(kept) == task.count or any(s["name"].lower() == scenario["name"].lower() or {k: s[k] for k in same} == same for s in kept):
                continue
            scenario["criteria"] = sorted({n for n in scenario["criteria"] if 1 <= n <= len(criteria)})
            kept.append(scenario)
        covered = {n for s in kept for n in s["criteria"]}
        return {"scenarios": kept, "problems": problems, "uncovered": [n for n in range(1, len(criteria) + 1) if n not in covered], "rounds": state["rounds"] + 1}

    graph = StateGraph(_ScenarioState)
    graph.add_node("draft", draft)
    graph.add_edge(START, "draft")
    graph.add_conditional_edges("draft", lambda s: END if len(s["scenarios"]) >= task.count or s["rounds"] >= most_rounds else "draft", ["draft", END])
    end = await graph.compile().ainvoke({"scenarios": [], "problems": [], "uncovered": [], "rounds": 0}, {"recursion_limit": 50})
    if not end["scenarios"]:
        raise EngineError("The model wrote no scenario that fits the endpoints. Describe the requirement more exactly, or use a larger model.")
    left_out = [f"Left out: {p}" for p in dict.fromkeys(end["problems"])]
    return {"scenarios": end["scenarios"], "uncovered": end["uncovered"], "problems": left_out[:10]}


async def analyse_failure(task: FailureAnalysisInput, chat: Chat) -> dict:
    parts = {"test": f"{task.title}\nBrowser: {task.browser}", "error": task.error, "steps_before_the_failure": task.steps, "script": task.script,
             "log": "\n".join(task.logs), "earlier_results": task.history}
    answer = await chat.structured("Reading the failure", PROMPTS["failure_analysis"], data(**parts), FailureAnalysis, limit=900)
    result = answer.model_dump()
    # Only lines that really are in the data count as evidence. Without any, the answer is a guess and says so.
    sources = (task.error, task.script, *task.steps, *task.logs, task.history)
    result["evidence"] = list(dict.fromkeys(q for e in result["evidence"] if (q := quoted(e, *sources))))
    if not result["evidence"]:
        result["confidence"] = "low"
    return result


async def triage_defect(task: DefectTriageInput, chat: Chat) -> dict:
    prompt = data(new_defect=task.defect, candidates=task.candidates or "There are no candidates.")
    result = (await chat.structured("Comparing defects", PROMPTS["defect_triage"], prompt, DefectTriage, limit=900)).model_dump()
    seen: set[int] = set()
    result["comparisons"] = [c for c in result["comparisons"] if 1 <= c["candidate"] <= len(task.candidates) and not (c["candidate"] in seen or seen.add(c["candidate"]))]
    return result


async def explain_finding(task: SecurityFindingInput, chat: Chat) -> dict:
    parts = {"finding": f"{task.title}\nKind: {task.category}\nSeverity: {task.severity}\nPlace: {task.location}", "scanner_says": task.description, "scanner_advises": task.advice, "facts": task.facts}
    result = (await chat.structured("Reading the finding", PROMPTS["security_finding"], data(**parts), SecurityFinding, limit=1100)).model_dump()
    # Numbers of weaknesses and versions are what a model makes up most easily, and what people copy first.
    known = "\n".join([task.title, task.description, task.advice, task.location, *task.facts]).lower()
    written = " ".join([result["explanation"], result["impact"], *result["steps"], *result["checks"], result["false_positive_reason"]])
    named = re.findall(r"\b(?:CVE-\d{4}-\d+|CWE-\d+|GHSA(?:-[a-z0-9]{4}){3}|v?\d+\.\d+(?:\.\d+)+)\b", written, re.IGNORECASE)
    result["problems"] = [f"{n} is not part of the finding." for n in dict.fromkeys(named) if n.lower().removeprefix("v") not in known]
    return result


class _ScriptState(TypedDict):
    code: str
    files: list[dict[str, str]]
    problems: list[str]
    rounds: int


async def generate_script(task: ScriptGenerationInput, chat: Chat) -> dict:
    pages = "\n".join(f"{p.route} {p.title}\n" + "\n".join(f"  {e}" for e in p.elements) for p in task.pages)
    framework = bool(task.framework)
    base = data(goal=task.goal, framework_of_this_project=task.framework, test_case=task.test_case, pages_and_their_locators=pages, example_from_this_project=task.example)

    async def write(state: _ScriptState) -> dict:
        prompt = base
        if state["problems"]:
            last = "\n".join(f"```\n// file: {f['path']}\n{f['code']}```" for f in state["files"]) if framework else f"```ts\n{state['code']}```"
            prompt += f"\n\nYour last version:\n{last}\nWrite it again without these problems: {' '.join(state['problems'])}"
        step = "Correcting the script" if state["rounds"] else "Writing the script"
        answer = await chat.text(step, PROMPTS["framework_generation" if framework else "script_generation"], prompt, limit=3000 if framework else 1500)
        if framework:
            files = files_of(answer)
            problems = framework_problems(files, task.existing_files) if files else ["The answer had no code block that begins with // file: path."]
            if answer.count("```") % 2:
                problems.append("The answer was cut off.")
            return {"files": files, "problems": problems, "rounds": state["rounds"] + 1}
        code = code_of(answer)
        return {"code": code or "", "problems": script_problems(code) if code else ["The answer had no complete code block."], "rounds": state["rounds"] + 1}

    graph = StateGraph(_ScriptState)
    graph.add_node("write", write)
    graph.add_edge(START, "write")
    graph.add_conditional_edges("write", lambda s: "write" if s["problems"] and s["rounds"] < 2 else END, ["write", END])
    end = await graph.compile().ainvoke({"code": "", "files": [], "problems": [], "rounds": 0})
    if framework:
        # The test comes first, then what it needs.
        files = sorted(end["files"], key=lambda f: not f["path"].endswith(".spec.ts"))
        if not files or not files[0]["path"].endswith(".spec.ts"):
            raise EngineError("The model did not write a complete test. Describe a smaller test, or use a larger model.")
        return {"code": files[0]["code"], "path": files[0]["path"], "files": files[1:], "problems": end["problems"]}
    if not end["code"]:
        raise EngineError("The model did not write a complete script. Describe a smaller test, or use a larger model.")
    return {"code": end["code"], "problems": end["problems"]}


async def assist(task: AssistantInput, chat: Chat) -> dict:
    prompt = data(file=f"{task.path}\n{task.code}" if task.code else "", project=task.context, framework_of_this_project=task.framework)
    answer = await chat.text("Answering", PROMPTS["assistant"], f"{prompt}\n\n<request>{task.instruction}</request>", limit=2500)
    code = code_of(answer)
    if "```" in answer and answer.count("```") % 2:
        raise EngineError("The answer was too long for this model. Ask about a smaller part of the file.")
    return {"answer": answer.strip(), "code": code if task.code else None, "problems": script_problems(code) if code and task.path.endswith(".spec.ts") and not task.framework else []}


async def read_command(task: CommandInput, chat: Chat) -> dict:
    prompt = data(tags_in_this_project=", ".join(task.tags), sentence=task.text)
    return (await chat.structured("Reading the request", PROMPTS["command"], prompt, Command, limit=200)).model_dump()


TASKS: dict[str, tuple[type[BaseModel], Callable[[Any, Chat], Awaitable[dict]]]] = {
    "requirement_analysis": (RequirementAnalysisInput, analyse_requirement),
    "test_generation": (TestGenerationInput, generate_test_cases),
    "failure_analysis": (FailureAnalysisInput, analyse_failure),
    "defect_triage": (DefectTriageInput, triage_defect),
    "security_finding": (SecurityFindingInput, explain_finding),
    "script_generation": (ScriptGenerationInput, generate_script),
    "assistant": (AssistantInput, assist),
    "command": (CommandInput, read_command),
    "api_scenarios": (ApiScenariosInput, write_api_scenarios),
}
