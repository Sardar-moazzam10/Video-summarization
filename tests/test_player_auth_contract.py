from pathlib import Path


def test_player_uses_authenticated_transport_for_protected_job_routes():
    source = Path("src/MergedPodcastPlayer.js").read_text(encoding="utf-8")
    assert "import axios" not in source
    assert "axios.get(`${API_BASE_URL}/api/v1/merge" not in source
    assert "axios.post(`${API_BASE_URL}/api/v1/merge" not in source
    assert "authenticatedFetch(`${API_BASE_URL}/api/v1/merge/${mergeId}`, { signal })" in source
    assert "authenticatedFetch(`${API_BASE_URL}/api/v1/merge/${mergeId}/result`)" in source
