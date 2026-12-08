"""
VidFusion Reel Studio Service.
Generates 9:16 vertical shorts with a blurred canvas and license verification.
A short always carries the source video's own audio.
"""
import asyncio
import os
import shutil
import subprocess
from pathlib import Path
from typing import Dict, List, Any, Optional, Tuple

# The only audio a short can have. Kept in the reel id ("moment_0_original") so
# files and gallery records made before the narrator was removed keep their names.
AUDIO_MODE = "original"


# Split-blur 9:16 canvas. scale rewrites SAR to preserve the source DAR; without
# setsar=1 the 720x1280 output is flagged 16:9 and players stretch it.
REEL_FILTER_COMPLEX = (
    "[0:v]scale=72:128,scale=720:1280:flags=bicubic,setsar=1[bg];"
    "[0:v]scale=720:-1,setsar=1[fg];"
    "[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v]"
)


# Filling the screen crops a 16:9 picture to its middle third and enlarges it, so a
# picked moment is fetched at up to 1080p (summaries use 360p, too soft for this).
# Same audio rule as source_media_policy: the original track before any dub.
SHORT_VIDEO_FORMAT = (
    "bestvideo[height<=1080][ext=mp4]+bestaudio[language_preference>=10]/"
    "best[height<=1080][ext=mp4][language_preference>=10]/"
    "bestvideo[height<=1080][ext=mp4]+bestaudio/"
    "best[height<=1080][ext=mp4]/best[ext=mp4]/best"
)
MOMENT_DOWNLOAD_TIMEOUT = 180.0
RENDER_TIMEOUT = 180.0

FRAMINGS = ("fit", "fill")
# Where the kept part of the picture sits when filling the screen: 0 left, 50 centre, 100 right.
FOCUS_STEPS = (0, 25, 50, 75, 100)
CAPTION_WORDS = 4
CAPTION_CHARS = 24

_ASS_HEADER = """[Script Info]
ScriptType: v4.00+
PlayResX: 720
PlayResY: 1280
WrapStyle: 0
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,Arial,58,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,5,2,2,50,50,300,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""


def reel_id_for(candidate_id: str, framing: str = "fit", focus: int = 50, captions: bool = False) -> str:
    """One file per moment and look. The plain look keeps the name shorts had before the looks existed."""
    reel_id = f"{candidate_id}_{AUDIO_MODE}"
    if framing == "fill":
        reel_id += f"_fill{focus}"
    if captions:
        reel_id += "_cc"
    return reel_id


def video_filter(framing: str = "fit", focus: int = 50, captions_file: Optional[str] = None) -> str:
    """The ffmpeg filter graph ending in [v]: blurred bars or a full-screen crop, then captions."""
    if framing == "fill":
        graph = (
            "[0:v]scale=720:1280:force_original_aspect_ratio=increase,"
            f"crop=720:1280:(iw-720)*{focus / 100:.2f}:(ih-1280)/2,setsar=1[v]"
        )
    else:
        graph = REEL_FILTER_COMPLEX
    if captions_file:
        graph = graph[:-len("[v]")] + f"[plain];[plain]subtitles={captions_file}[v]"
    return graph


def _ass_time(seconds: float) -> str:
    cs = max(0, int(round(seconds * 100)))
    return f"{cs // 360000}:{cs // 6000 % 60:02d}:{cs // 100 % 60:02d}.{cs % 100:02d}"


def build_captions(captions: List[Dict[str, Any]], duration: float) -> str:
    """
    An ASS subtitle file for a short: each caption line shown a few words at a time,
    for the share of the line's time those words take.
    """
    events = []
    for line in captions:
        words = str(line.get("text") or "").split()
        start, end = float(line.get("start") or 0.0), min(float(line.get("end") or 0.0), duration)
        if not words or end <= start:
            continue
        groups, current = [], []
        for word in words:
            if current and (len(current) >= CAPTION_WORDS or len(" ".join(current + [word])) > CAPTION_CHARS):
                groups.append(current)
                current = []
            current.append(word)
        groups.append(current)
        at = start
        for group in groups:
            until = at + (end - start) * len(group) / len(words)
            # Braces and backslashes are ASS control characters; a caption is plain speech.
            text = " ".join(group).replace("\\", "").replace("{", "(").replace("}", ")")
            events.append(f"Dialogue: 0,{_ass_time(at)},{_ass_time(until)},Cap,,0,0,0,,{text}")
            at = until
    return _ASS_HEADER + "\n".join(events) + "\n"


class ReelService:
    def __init__(self, output_dir: Optional[str] = None):
        self.output_dir = Path(output_dir or "audio_cache/reels")
        self.output_dir.mkdir(parents=True, exist_ok=True)
        self.ffmpeg = shutil.which("ffmpeg") or "ffmpeg"

    def get_reel_candidates(self, job_data: Dict[str, Any]) -> List[Dict[str, Any]]:
        """
        Extract the top 3-4 viral moments from a completed job's chapters/takeaways.
        """
        # A set of moments picked straight from one video carries them ready-made.
        if job_data.get("short_moments") is not None:
            return list(job_data["short_moments"])

        candidates: List[Dict[str, Any]] = []
        rich_output = job_data.get("rich_output") or {}
        chapters = rich_output.get("chapters") or []
        segments = job_data.get("highlight_segments") or []
        rights_snap = job_data.get("rights_snapshot") or {}
        sources_rights = rights_snap.get("sources") or []

        # Map video rights
        rights_map: Dict[str, bool] = {}
        for s in sources_rights:
            vid = s.get("source_id") or s.get("video_id")
            plat = s.get("evidence", {}).get("platform", {})
            lic = plat.get("status_license") or s.get("license")
            if vid:
                rights_map[vid] = (lic == "creativeCommon")

        # Fallback to job-level publication status if individual source not mapped
        aggregate_eligible = (
            job_data.get("publication_gate_status") == "eligible_by_recorded_rights"
            or job_data.get("preview_allowed") is True and job_data.get("download_allowed") is True
        )

        # 1. First preference: Rich Chapters
        for i, ch in enumerate(chapters):
            title = ch.get("title") or f"Highlight Moment {i + 1}"
            text = ch.get("text") or ""
            start = ch.get("timestamp_seconds")
            vid = ch.get("video_id") or (job_data.get("video_ids") or [""])[0]

            is_cc = rights_map.get(vid, aggregate_eligible)

            # Estimate duration for the candidate: target ~30s-40s
            duration = 35.0
            if start is not None:
                candidates.append({
                    "id": f"moment_{i}",
                    "index": i,
                    "title": title,
                    "text": text,
                    "start_time": float(start),
                    "duration_seconds": duration,
                    "video_id": vid,
                    "is_cc_by": is_cc,
                    "license_label": "⚖️ CC BY (Safe to Publish)" if is_cc else "🔒 Standard License (Fair-Use Transformative)",
                    "safe_to_export": is_cc,
                })
            if len(candidates) >= 4:
                break

        # 2. Fallback to highlight_segments if chapters have no timestamps
        if not candidates and segments:
            for i, seg in enumerate(segments[:4]):
                start = float(seg.get("start_time", 0.0))
                end = float(seg.get("end_time", start + 30.0))
                dur = min(max(end - start, 15.0), 60.0)
                vid = seg.get("video_id") or ""
                text = seg.get("text") or ""
                is_cc = rights_map.get(vid, aggregate_eligible)

                candidates.append({
                    "id": f"moment_{i}",
                    "index": i,
                    "title": f"Key Clip {i + 1}",
                    "text": text or f"Highlight clip from video {vid[:6]}",
                    "start_time": start,
                    "duration_seconds": round(dur, 1),
                    "video_id": vid,
                    "is_cc_by": is_cc,
                    "license_label": "⚖️ CC BY (Safe to Publish)" if is_cc else "🔒 Standard License (Fair-Use Transformative)",
                    "safe_to_export": is_cc,
                })

        # 3. Ultimate fallback: Top 30s slice from the rendered highlight reel
        if not candidates and job_data.get("video_path") and os.path.exists(job_data["video_path"]):
            candidates.append({
                "id": "moment_0",
                "index": 0,
                "title": "Top Highlight Moment",
                "text": rich_output.get("tldr") or "Top key insight from the merged highlight video.",
                "start_time": 0.0,
                "timeline": "highlight",  # position in the merged video, not a source
                "duration_seconds": 30.0,
                "video_id": (job_data.get("video_ids") or [""])[0],
                "is_cc_by": aggregate_eligible,
                "license_label": "⚖️ CC BY (Safe to Publish)" if aggregate_eligible else "🔒 Standard License (Fair-Use Transformative)",
                "safe_to_export": aggregate_eligible,
            })

        return candidates

    @staticmethod
    def _resolve_source(job_id: str, job_data: Dict[str, Any], candidate: Dict[str, Any]):
        """
        Pick the file to cut and where the moment starts inside that file.

        Candidate start times from chapters and highlight_segments are positions
        in the ORIGINAL source video. They used to be applied to the merged
        highlight video and clamped to 15 s, so every reel showed the same
        footage. Prefer the downloaded source (exact moment); otherwise map the
        moment to its position in the merged video, which is highlight_segments
        joined back to back in "order".
        """
        merged = job_data.get("video_path")
        has_merged = bool(merged) and os.path.exists(merged)
        start = float(candidate["start_time"])

        if candidate.get("timeline") == "highlight":
            if has_merged:
                return merged, start
            raise RuntimeError("Source video file is not available on disk.")

        vid = candidate.get("video_id")
        if vid:
            try:
                from video_cache_manager import get_video_cache_manager
                cached = get_video_cache_manager().get_cached_video(vid)
            except Exception:
                cached = None
            dl_path = os.path.join("audio_cache", "video_downloads", job_id, f"{vid}.mp4")
            for path in (cached, dl_path):
                if path and os.path.exists(path):
                    return path, start

        if has_merged:
            position = 0.0
            ordered = sorted(job_data.get("highlight_segments") or [], key=lambda s: s.get("order", 0))
            for seg in ordered:
                seg_start = float(seg.get("start_time", 0.0))
                seg_end = float(seg.get("end_time", seg_start))
                if seg.get("video_id") == vid and seg_start - 0.5 <= start < seg_end:
                    return merged, position + max(0.0, start - seg_start)
                position += max(0.0, seg_end - seg_start)

        raise RuntimeError("Source video file is not available on disk.")

    def _download_moment(self, video_id: str, start: float, duration: float, out_path: Path) -> None:
        """Fetch only the moment's stretch of the video, cut exactly at its start and end."""
        from video_cache_manager import COOKIES_FILE, FFMPEG_BIN, NODE_BIN, YTDLP_CMD
        from .source_media_policy import SOURCE_AUDIO_OPTIONS

        cmd = [
            *YTDLP_CMD,
            "--ffmpeg-location", FFMPEG_BIN,
            "--js-runtimes", f"node:{NODE_BIN}",
            "--remote-components", "ejs:github",
            "--no-check-certificates",
            "--socket-timeout", "30",
            "--retries", "3",
            *SOURCE_AUDIO_OPTIONS,
            "-f", SHORT_VIDEO_FORMAT,
            "--download-sections", f"*{start:.2f}-{start + duration:.2f}",
            "--force-keyframes-at-cuts",
            "--merge-output-format", "mp4",
            "--force-overwrites",
            "-o", str(out_path),
            f"https://www.youtube.com/watch?v={video_id}",
        ]
        if os.path.exists(COOKIES_FILE):
            cmd.extend(["--cookies", COOKIES_FILE])
        proc = subprocess.run(
            cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, timeout=MOMENT_DOWNLOAD_TIMEOUT,
        )
        if proc.returncode != 0 or not out_path.exists() or out_path.stat().st_size == 0:
            err = proc.stderr.decode(errors="replace")[-400:]
            raise RuntimeError(f"Could not fetch the moment of {video_id}: {err}")

    async def _moment_source(self, candidate: Dict[str, Any]) -> Tuple[str, float, Optional[Path]]:
        """
        The file to cut a picked moment from, where the moment starts in it, and the
        temporary file to remove afterwards.
        """
        video_id = candidate["video_id"]
        start, duration = float(candidate["start_time"]), float(candidate["duration_seconds"])
        # The whole-video cache holds 360p copies made for summaries: too soft for a short.
        source_dir = self.output_dir / "src"
        source_dir.mkdir(parents=True, exist_ok=True)
        clip = source_dir / f"{video_id}_{candidate['id']}.mp4"
        try:
            await asyncio.to_thread(self._download_moment, video_id, start, duration, clip)
        except BaseException:
            clip.unlink(missing_ok=True)
            raise
        return str(clip), 0.0, clip

    async def render_reel(
        self,
        job_id: str,
        job_data: Dict[str, Any],
        candidate_idx: int = 0,
        framing: str = "fit",
        focus: int = 50,
        captions: bool = False,
        on_stage=None,
    ) -> Dict[str, Any]:
        """
        Render a 720x1280 vertical short with the source video's own audio: the whole
        picture on blurred bars ("fit") or cropped to fill the screen ("fill"), with
        the moment's captions burned in when asked. `on_stage` is awaited with
        "fetching" and "rendering" as the work moves on.
        """
        if framing not in FRAMINGS or focus not in FOCUS_STEPS:
            raise ValueError("Unknown framing for a short.")
        candidates = self.get_reel_candidates(job_data)
        if not candidates:
            raise RuntimeError("No candidate moments found for this job.")

        if candidate_idx < 0 or candidate_idx >= len(candidates):
            candidate = candidates[0]
        else:
            candidate = candidates[candidate_idx]

        duration = candidate["duration_seconds"]
        caption_lines = candidate.get("captions") or [] if captions else []
        captions = bool(caption_lines)
        reel_id = reel_id_for(candidate["id"], framing, focus, captions)
        output_path = str(self.output_dir / f"reel_{job_id}_{reel_id}.mp4")

        temporary: List[Path] = []
        if on_stage:
            await on_stage("fetching")
        if job_data.get("short_moments") is not None:
            source_video, start_time, clip = await self._moment_source(candidate)
            temporary.append(clip)
        else:
            source_video, start_time = self._resolve_source(job_id, job_data, candidate)

        captions_file = None
        run_in = None
        if captions:
            # ffmpeg reads a subtitle path as filter syntax, where a Windows drive colon breaks
            # it. Running in the file's folder lets the filter name it without any path.
            run_in = (self.output_dir / "src").resolve()
            run_in.mkdir(parents=True, exist_ok=True)
            captions_file = f"cap_{job_id}_{reel_id}.ass"
            (run_in / captions_file).write_text(build_captions(caption_lines, float(duration)), encoding="utf-8")
            temporary.append(run_in / captions_file)
            source_video, output_path = str(Path(source_video).resolve()), str(Path(output_path).resolve())
        if on_stage:
            await on_stage("rendering")

        cmd = [
            self.ffmpeg, "-y",
            "-ss", f"{start_time:.3f}",
            "-i", source_video,
            "-filter_complex", video_filter(framing, focus, captions_file),
            "-map", "[v]",
            "-map", "0:a:0?",
            "-c:a", "aac", "-b:a", "128k", "-ar", "48000",
            "-t", f"{duration:.3f}",
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "22",
            "-pix_fmt", "yuv420p",
            "-r", "30",
            "-movflags", "+faststart",
            output_path,
        ]

        try:
            proc = await asyncio.to_thread(
                subprocess.run, cmd,
                stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                timeout=RENDER_TIMEOUT, cwd=str(run_in) if run_in else None,
            )
        finally:
            for path in temporary:
                path.unlink(missing_ok=True)
        if proc.returncode != 0:
            err = proc.stderr.decode(errors="replace")[-400:]
            raise RuntimeError(f"Reel rendering failed: {err}")

        return {
            "reel_id": reel_id,
            "job_id": job_id,
            "video_url": f"/api/v1/reel/{job_id}/download/{reel_id}",
            "candidate": candidate,
            "audio_mode": AUDIO_MODE,
            "voice_language": "original",
            "framing": framing,
            "focus": focus,
            "captions": captions,
            "duration_seconds": duration,
            "aspect_ratio": "9:16",
            "safe_to_export": candidate["safe_to_export"],
        }


_REEL_SERVICE = ReelService()

def get_reel_service() -> ReelService:
    return _REEL_SERVICE
