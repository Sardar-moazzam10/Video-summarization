"""A chapter's text is a short readable account of that chapter, not a wall of
raw captions. Reproduced on a real export: each chapter carried ~400 words of
unpunctuated transcript, ASR errors and an advert ("subscribe at blog")."""
from backend.services.content_intelligence import build_content_plan, enrich_summary

TRANSCRIPT = [
    "access networks connect homes to the internet using cable fiber or dsl and access networks",
    "are the first hop home access networks and institutional access networks differ in speed",
    "bgp routers exchange routing information between autonomous systems and bgp picks paths",
    "autonomous systems are large networks run by isps and bgp keeps routes up to date",
    "the application layer is closest to the user http smtp and ftp live in the application layer",
    "the transport layer gives reliable delivery with tcp while udp is faster and less reliable",
    "if you enjoy our videos join one million subscribers subscribe at our blog today",
]
SUMMARY = ("Access networks connect homes to the internet through cable, fiber or DSL. "
           "BGP routers exchange routing information between autonomous systems. "
           "The application layer holds protocols such as HTTP, SMTP and FTP. "
           "TCP gives reliable delivery while UDP is faster.")


def _chapters():
    evidence = [{"order": i, "video_id": "v", "start_time": i * 60.0, "end_time": i * 60.0 + 59.0, "text": t}
                for i, t in enumerate(TRANSCRIPT)]
    plan = build_content_plan(evidence, "explanatory", 0.5)
    output, _ = enrich_summary(SUMMARY, plan, "educational")
    return output.chapters


def test_chapter_text_is_summary_sentences_not_raw_captions():
    chapters = _chapters()
    assert chapters
    summary_sentences = [s.strip() for s in SUMMARY.split(". ")]
    for chapter in chapters:
        text = chapter.text
        assert len(text.split()) <= 60, text
        assert any(s.rstrip(".") in text for s in summary_sentences), text


def test_no_chapter_text_repeats_or_carries_an_advert():
    texts = [c.text for c in _chapters()]
    assert len(set(texts)) == len(texts)
    assert not any("subscribe" in t.lower() for t in texts)
