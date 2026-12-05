"""Exported PDF: every chapter title starts at the left margin.

Reproduced: chapters 2 and 3 of a real export printed as "2. Ip" and "3. Ap"
against the right edge, because each paragraph left the cursor there."""
import fpdf

from backend.services.export_service import generate_pdf


def test_every_chapter_title_starts_at_the_left_margin(monkeypatch):
    starts = {}
    original = fpdf.FPDF.cell

    def spy(self, *args, **kwargs):
        text = kwargs.get("text", args[2] if len(args) > 2 else "")
        if isinstance(text, str) and text.strip()[:2] in ("1.", "2.", "3."):
            starts[text.strip()] = (self.x, self.l_margin)
        return original(self, *args, **kwargs)

    monkeypatch.setattr(fpdf.FPDF, "cell", spy)
    generate_pdf("A summary.", {"chapters": [
        {"title": "Access Networks", "text": "Chapter one text. " * 20},
        {"title": "Ip Address", "text": "Chapter two text. " * 20},
        {"title": "Application Layer", "text": "Chapter three text."},
    ]})
    assert set(starts) == {"1. Access Networks", "2. Ip Address", "3. Application Layer"}
    for title, (x, margin) in starts.items():
        assert x == margin, title


def test_typographic_punctuation_prints_as_plain_text_not_question_marks():
    from backend.services.export_service import _safe_text
    assert _safe_text("Chapter text … “quoted” — it’s 5–10 min, café") == \
        'Chapter text ... "quoted" - it\'s 5-10 min, café'
