"""What the API sends for each task, and the forms the models must answer in."""
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from pydantic.alias_generators import to_camel

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]
Level = Literal["low", "medium", "high", "critical"]


class Input(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


# --- Input -------------------------------------------------------------------------------------------------------------

class Requirement(Input):
    title: str
    description: str = ""
    criteria: list[str] = []


class RequirementAnalysisInput(Input):
    requirement: Requirement
    related: list[str] = []


class TestGenerationInput(Input):
    requirement: Requirement
    existing: list[str] = []
    count: int = Field(5, ge=1, le=15)
    techniques: list[str] = Field(["positive", "negative", "boundary", "validation"], min_length=1)
    instructions: str = ""


class FailureAnalysisInput(Input):
    title: str
    browser: str = ""
    error: str
    steps: list[str] = []
    script: str = ""
    logs: list[str] = []
    history: str = ""


class DefectTriageInput(Input):
    defect: str
    candidates: list[str] = []


class SecurityFindingInput(Input):
    title: str
    category: str
    severity: str
    tool: str = ""
    description: str = ""
    advice: str = ""
    location: str = ""
    facts: list[str] = []


class Page(Input):
    route: str
    title: str = ""
    elements: list[str] = []


class ScriptGenerationInput(Input):
    goal: str
    test_case: str = ""
    pages: list[Page] = []
    example: str = ""
    # What the project's framework already has, as text. Empty: the project has no framework.
    framework: str = ""
    existing_files: list[str] = []


class AssistantInput(Input):
    instruction: str
    code: str = ""
    path: str = ""
    context: list[str] = []
    framework: str = ""


class Endpoint(Input):
    label: str
    name: str = ""
    secured: bool = False
    path: list[str] = []
    query: list[str] = []
    body: list[str] = []
    statuses: list[int] = []


class ApiScenariosInput(Input):
    requirement: Requirement
    endpoints: list[Endpoint] = Field(min_length=1, max_length=12)
    count: int = Field(6, ge=1, le=15)
    instructions: str = ""


class CommandInput(Input):
    text: str
    tags: list[str] = []


# --- Answers of the model ----------------------------------------------------------------------------------------------

class Step(BaseModel):
    action: Text
    expected: Text


class Case(BaseModel):
    title: Annotated[Text, Field(max_length=300)]
    technique: Literal["positive", "negative", "boundary", "validation", "integration", "exploratory"]
    preconditions: str
    test_data: str
    priority: Level
    steps: Annotated[list[Step], Field(min_length=1, max_length=12)]
    criteria: Annotated[list[int], Field(max_length=12)]


class Cases(BaseModel):
    cases: Annotated[list[Case], Field(min_length=1, max_length=4)]


class Ambiguity(BaseModel):
    quote: Text
    question: Text


class Risk(BaseModel):
    level: Level
    risk: Text


class Pair(BaseModel):
    name: Text
    value: str


class ApiScenario(BaseModel):
    endpoint: int
    name: Annotated[Text, Field(max_length=120)]
    kind: Literal["positive", "negative"]
    signed_in: bool
    path: Annotated[list[Pair], Field(max_length=6)]
    query: Annotated[list[Pair], Field(max_length=8)]
    body: str
    status: int
    expect: Annotated[list[Pair], Field(max_length=5)]
    criteria: Annotated[list[int], Field(max_length=12)]


class ApiScenarios(BaseModel):
    scenarios: Annotated[list[ApiScenario], Field(min_length=1, max_length=4)]


class RequirementAnalysis(BaseModel):
    ambiguities: Annotated[list[Ambiguity], Field(max_length=5)]
    missing: Annotated[list[Text], Field(max_length=6)]
    risks: Annotated[list[Risk], Field(max_length=5)]
    suggested_criteria: Annotated[list[Text], Field(max_length=6)]
    summary: Text


class FailureAnalysis(BaseModel):
    evidence: Annotated[list[Text], Field(min_length=1, max_length=4)]
    cause: Text
    category: Literal["application_defect", "test_script", "test_data", "environment", "timing", "unknown"]
    confidence: Literal["low", "medium", "high"]
    next_steps: Annotated[list[Text], Field(min_length=1, max_length=4)]


class Comparison(BaseModel):
    candidate: int
    reason: Text
    same_problem: bool


class DefectTriage(BaseModel):
    comparisons: Annotated[list[Comparison], Field(max_length=5)]
    possible_cause: Text
    severity: Level
    severity_reason: Text


class SecurityFinding(BaseModel):
    explanation: Text
    impact: Text
    steps: Annotated[list[Text], Field(min_length=1, max_length=6)]
    checks: Annotated[list[Text], Field(min_length=1, max_length=4)]
    could_be_false_positive: bool
    false_positive_reason: Text


class Command(BaseModel):
    action: Literal["run_tests", "generate_test_cases", "write_script", "analyse_failure", "other"]
    kind: Literal["smoke", "sanity", "regression", "functional", "any"]
    platform: Literal["web", "android", "api", "unspecified"]
    topics: Annotated[list[Annotated[Text, Field(max_length=60)]], Field(max_length=6)]
