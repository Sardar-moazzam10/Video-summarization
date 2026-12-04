"""Concept names become chapter titles and Key Topics, so each must be words the
speaker actually said, in that order, about something the video returns to.

Text below is the real caption wording of a 9-minute explainer that produced
"Serve Specific Purpose", "Watch Live Sports", "Tech Industry Subscribe" and
"Worldwide Web Defining" as titles/topics.
"""
from backend.services.concept_extractor import Chunk, extract_concepts_tfidf

TEXTS = [
    "I wonder how a video travels from a server to your smartphone in seconds or how "
    "millions can watch a live sports event online simultaneously. Access networks connect "
    "homes to the internet and access networks are the first hop.",
    "Protocols include TCP UDP IP and HTTP each serve a specific purpose within the network. "
    "Packet switching breaks data into packets and packet switching lets packets take different routes.",
    "BGP is used to exchange routing information between different autonomous systems. "
    "Autonomous systems are large networks managed by ISPs and BGP connects autonomous systems.",
    "The birth of the worldwide web in 1989 changed how we access information. HTTP is the "
    "protocol that powers the worldwide web defining how messages are formatted.",
    "If you enjoy our videos you will love our system design newsletter, join 1 million "
    "subscribers from the tech industry subscribe at blog.",
]


def _names(texts=TEXTS):
    chunks = [Chunk(text=t, start=i * 60.0, end=i * 60.0 + 60.0, index=i, video_id="v")
              for i, t in enumerate(texts)]
    return [c.name for c in extract_concepts_tfidf(chunks, max_concepts=40, source_texts=texts)]


def test_no_phrase_is_stitched_together_across_a_dropped_word():
    names = _names()
    assert "serve specific purpose" not in names   # said: "serve a specific purpose"
    assert "watch live sports" not in names        # said: "watch a live sports event"
    assert not any("specific purpose" in n and "serve" in n for n in names)


def test_a_phrase_said_once_is_not_a_topic():
    names = _names()
    assert "tech industry subscribe" not in names  # one line of an advert
    assert "worldwide web defining" not in names   # runs into the next clause
    assert "worldwide web" in names                # said twice


def test_real_recurring_topics_are_kept():
    names = _names()
    for topic in ("access networks", "packet switching", "autonomous systems"):
        assert topic in names


def test_single_words_still_count_once_mentioned():
    names = _names()
    assert "bgp" in names or "protocols" in names


def test_title_never_joins_words_across_a_dropped_word():
    from backend.services.text_normalization import topic_keyphrase
    label = topic_keyphrase(["Each protocol can serve a specific purpose and serve a specific purpose well."])
    assert label != "serve specific purpose"
    assert label in ("specific purpose", "")


def test_a_tiny_fragment_does_not_outweigh_a_long_passage():
    # Real case: a 14-word block beside 150- and 90-word blocks named the chapter.
    from backend.services.text_normalization import topic_keyphrase
    varied = ". ".join(f"{a} {b}" for a, b in zip(
        "router switch modem cable fiber copper radio signal tower satellite antenna laptop "
        "phone tablet server client browser cache proxy firewall".split(),
        "speeds limits ranges costs layouts models brands sizes grades types colors vendors "
        "owners versions builds ports zones rules lists".split()))
    long_block = f"Every device has an IP address. {varied}. The IP address tells routers where to send it."
    fragment = "UDP IP and HTTP each serve a specific purpose within the network"
    assert topic_keyphrase([long_block, fragment]) == "ip address"


def test_ties_go_to_the_phrase_said_first_not_the_alphabet():
    from backend.services.text_normalization import topic_keyphrase
    assert topic_keyphrase(["Access networks matter. Worldwide reach matters."]) == "access networks"


def test_chapter_titles_never_repeat():
    from backend.services.content_intelligence import ContentBlock, _chapter_title
    def block(text):
        return ContentBlock(clean_text=text, video_id="v", start_time=0.0, end_time=1.0, manifest_positions=[0])
    first = _chapter_title([block("Machine learning is everywhere. Machine learning learns from data.")])
    second = _chapter_title(
        [block("Machine learning again. Machine learn models use training data and training data matters.")],
        used=[first],
    )
    assert first == "Machine Learning"
    assert second == "Training Data"


def test_an_advert_never_names_a_chapter():
    from backend.services.content_intelligence import ContentBlock, _chapter_title
    def block(text):
        return ContentBlock(clean_text=text, video_id="v", start_time=0.0, end_time=1.0, manifest_positions=[0])
    title = _chapter_title([
        block("The application layer defines how programs talk. The application layer sits on top."),
        block("Join one million readers from the tech industry, subscribe at our blog. Tech industry news tech industry."),
    ])
    assert title == "Application Layer"
