"""The result page sent every failed Discover job's "Try Again" to title
search: it guessed the page it came from because the status response
carried no origin, though the job stores one."""
from unittest.mock import patch

import pytest


@pytest.mark.asyncio
async def test_status_reports_the_page_the_job_was_started_from():
    from backend.api.merge import get_job_status

    stored_job = {"job_id": "j", "status": "error", "progress_percent": 10, "stage_message": "x",
                  "user_id": "u", "origin": "discover"}
    with patch("backend.api.merge._active_jobs", {}), \
            patch("backend.api.merge._get_owned_job", return_value=stored_job):
        response = await get_job_status("j", current_user={"sub": "u"})
    assert response.origin == "discover"
