"""The quality scorecard reaches end users, so a summary with no highlight video
is reported as a code the page can act on, not the command-line hint."""
import pytest

from evaluate_summary import check_b_video_summary_match


@pytest.mark.asyncio
async def test_no_clips_is_a_code_not_a_cli_hint():
    result = await check_b_video_summary_match("Packets travel across networks.", [], use_llm=False)
    assert result["score"] is None
    assert result["not_evaluated"] == "no_clips"
    assert "--clips-file" not in result["verdict"]
