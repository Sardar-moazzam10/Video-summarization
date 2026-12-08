"""Progress lines are returned by the status API, so they never name a model."""
import ast
import re
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[1]
MODEL_NAMES = re.compile(
    r"\b(BART|bart-large|DistilBART|Whisper|Gemini|Ollama|NLLB|BGE|SBERT|FAISS|NLI|LLM)\b", re.I)


def _strings(node):
    for sub in ast.walk(node):
        if isinstance(sub, ast.Constant) and isinstance(sub.value, str):
            yield sub.value


def _progress_messages(path):
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for func in ast.walk(tree):
        if not isinstance(func, (ast.FunctionDef, ast.AsyncFunctionDef)):
            continue
        assigned = {}
        for node in ast.walk(func):
            if isinstance(node, ast.Assign):
                for target in node.targets:
                    if isinstance(target, ast.Name):
                        assigned.setdefault(target.id, []).append(node.value)
        for node in ast.walk(func):
            if not (isinstance(node, ast.Call) and getattr(node.func, "id", None) == "update_status"):
                continue
            args = list(node.args[2:3]) + [k.value for k in node.keywords if k.arg == "message"]
            for arg in args:
                values = assigned.get(arg.id, []) if isinstance(arg, ast.Name) else [arg]
                for value in values:
                    yield from _strings(value)


def test_no_progress_message_names_a_model():
    offenders = []
    for path in [*(BACKEND / "api").glob("*.py"), *(BACKEND / "workers").glob("*.py")]:
        for text in _progress_messages(path):
            if MODEL_NAMES.search(text):
                offenders.append(f"{path.name}: {text}")
    assert not offenders, offenders


def test_the_check_finds_progress_messages():
    messages = list(_progress_messages(BACKEND / "api" / "merge.py"))
    assert len(messages) > 10
