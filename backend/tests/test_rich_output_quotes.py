"""Best Quotes and Action Steps must be produced, and only verbatim.

Regression: "Best Quotes" and "Action Steps" were never produced: commit b15563a
replaced the Ollama enrichment with deterministic enrich_summary(), which
never filled them, so every job had 0 quotes and 0 steps and the result
page silently hid both sections. Both must be verbatim from the source.
"""


_TED_CLIPS = [  # real selected highlight text from a two-TED-talk merge
    {"order": 0, "video_id": "iCvmsMzlF7o", "start_time": 509.8, "end_time": 551.2, "text":
     "What's the theme? What's the pattern? And so here's what I found. What they had in common "
     "was a sense of courage. And I want to separate courage and bravery for you for a minute. "
     "And so these folks had, very simply, the courage to be imperfect."},
    {"order": 1, "video_id": "iCvmsMzlF7o", "start_time": 553.6, "end_time": 622.6, "text":
     "The other thing that they had in common was this: They fully embraced vulnerability. They "
     "believed that what made them vulnerable made them beautiful. They just talked about it being "
     "necessary. They talked about the willingness to say, \"I love you\" first..."},
    {"order": 2, "video_id": "iCvmsMzlF7o", "start_time": 624.4, "end_time": 728.4, "text":
     "This led to a little breakdown -- (Laughter) -- which actually looked more like this. "
     "I call it a breakdown; my therapist calls it a spiritual awakening. (Laughter) A spiritual "
     "awakening sounds better than breakdown, but I assure you, it was a breakdown. Let me tell you "
     "something: you know who you are when you call your friends. Don't bring your measuring "
     "stick.\" (Laughter) I was like, \"Okay.\" So I found a therapist."},
    {"order": 3, "video_id": "arj7oStGLkU", "start_time": 602.1, "end_time": 670.2, "text":
     "It's not pretty, but in the end, it works. These people were writing with intense frustration "
     "about what procrastination had done to their lives, about what this Monkey had done to them. "
     "Why are all of these people in such a dark place? Well, it turns out that there's two kinds "
     "of procrastination."},
]
_TED_SUMMARY = ("They fully embraced vulnerability and believed it made them beautiful. "
                "The speaker found that these people had the courage to be imperfect. "
                "People wrote with intense frustration about what procrastination had done to their lives.")


def _enrich(clips, content_type, summary):
    from backend.services.content_intelligence import build_content_plan, enrich_summary
    plan = build_content_plan(clips, content_type)
    rich, _topics = enrich_summary(summary, plan, "educational", embedder=None)
    return rich, " ".join(clip["text"] for clip in clips)


def _norm(text):
    import re
    return " ".join(re.findall(r"[\w']+", text.casefold()))


def test_best_quotes_are_verbatim_clean_sentences_from_the_source():
    rich, source = _enrich(_TED_CLIPS, "narrative", _TED_SUMMARY)
    quotes = [q.text for q in rich.best_quotes]
    assert 2 <= len(quotes) <= 4, quotes
    for quote in quotes:
        assert _norm(quote) in _norm(source), quote  # never invented
        assert "(Laughter)" not in quote and '"' not in quote and "?" not in quote
        assert 8 <= len(quote.split()) <= 30
    assert len({_norm(q) for q in quotes}) == len(quotes)
    assert all(q.speaker == "" for q in rich.best_quotes)  # speaker is never guessed


def test_storytelling_clips_get_no_invented_action_steps():
    rich, _ = _enrich(_TED_CLIPS, "narrative", _TED_SUMMARY)
    # "Let me tell you something" is not advice, and "Don't bring your measuring
    # stick." is quoted dialogue, so the honest answer is no steps.
    assert rich.action_steps == []


def test_real_advice_becomes_action_steps_in_source_order():
    clips = [
        {"order": 0, "video_id": "howto1", "start_time": 10.0, "end_time": 60.0, "text":
         "Most people fail at habits because they rely on motivation. Start with a habit so small "
         "that it takes less than two minutes. You should attach the new habit to something you "
         "already do every day."},
        {"order": 1, "video_id": "howto1", "start_time": 70.0, "end_time": 120.0, "text":
         "I tried this for a year. Track every day you complete the habit on a simple calendar. "
         "Never miss twice in a row, because one missed day is an accident but two is a pattern."},
    ]
    summary = ("Habits fail when people rely on motivation. Small habits attached to existing "
               "routines are easier to keep. Tracking progress helps people stay consistent.")
    rich, source = _enrich(clips, "explanatory", summary)
    assert rich.action_steps == [
        "Start with a habit so small that it takes less than two minutes.",
        "You should attach the new habit to something you already do every day.",
        "Track every day you complete the habit on a simple calendar.",
        "Never miss twice in a row, because one missed day is an accident but two is a pattern.",
    ]
