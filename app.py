"""VIKAS — a small, mobile-first music player for public Spotify playlists.

The server only reads public playlist metadata and resolves YouTube video IDs.
Audio is streamed by the YouTube IFrame Player in the browser, never by Flask.
"""

from __future__ import annotations

import html as html_lib
import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed, TimeoutError as FuturesTimeout
from datetime import datetime, timezone
from typing import Any
from urllib.parse import quote_plus

import requests
from flask import Flask, jsonify, render_template, request, send_from_directory

APP_NAME = "VIKAS"
APP_VERSION = "1.0.0"
# Safety cap for very large Spotify playlists (the Web API paginates 100 at a time).
MAX_TRACKS = 1000
# The public embed page only exposes the first 100 tracks.
EMBED_MAX_TRACKS = 100
PLAYLIST_TTL = 15 * 60
SEARCH_TTL = 30 * 60
ART_TTL = 24 * 60 * 60
RESOLVE_CANDIDATES = 8
RESOLVE_POOL_SIZE = 40
# A YouTube upload must be within this many seconds of the Spotify track length.
MATCH_DURATION_TOLERANCE = 15
SPOTIFY_ID_RE = re.compile(r"^[A-Za-z0-9]{22}$")
SPOTIFY_ID_IN_TEXT_RE = re.compile(r"(?:playlist[/:])([A-Za-z0-9]{22})")
YOUTUBE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{11}$")
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
)
SESSION_HEADERS = {
    "User-Agent": USER_AGENT,
    "Accept-Language": "en-US,en;q=0.9",
}

app = Flask(__name__, static_folder="static", template_folder="templates")
app.config["JSON_SORT_KEYS"] = False


def _load_dotenv() -> None:
    """Load KEY=VALUE pairs from a local .env file when present.

    Real environment variables (Vercel project settings, shell exports) always
    take precedence, and a missing/unreadable .env file is ignored.
    """
    path = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
    try:
        with open(path, "r", encoding="utf-8") as handle:
            lines = handle.read().splitlines()
    except OSError:
        return
    for raw_line in lines:
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        if line.startswith("export "):
            line = line[7:].strip()
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv()

_thread_local = threading.local()
_cache_lock = threading.Lock()
_token_lock = threading.Lock()
_spotify_token: dict[str, Any] = {"value": None, "expires": 0.0}


def _http() -> requests.Session:
    session = getattr(_thread_local, "session", None)
    if session is None:
        session = requests.Session()
        session.headers.update(SESSION_HEADERS)
        _thread_local.session = session
    return session


def _get(url: str, **kwargs: Any) -> requests.Response:
    kwargs.setdefault("timeout", (4, 12))
    return _http().get(url, **kwargs)


class TTLCache:
    def __init__(self, maxsize: int = 256) -> None:
        self.maxsize = maxsize
        self._data: dict[str, tuple[float, Any]] = {}
        self._lock = threading.Lock()

    def get(self, key: str) -> Any:
        now = time.time()
        with self._lock:
            entry = self._data.get(key)
            if not entry:
                return None
            expires, value = entry
            if expires < now:
                self._data.pop(key, None)
                return None
            return value

    def set(self, key: str, value: Any, ttl: int) -> None:
        now = time.time()
        with self._lock:
            if len(self._data) >= self.maxsize:
                expired = [k for k, (exp, _) in self._data.items() if exp < now]
                for k in expired[: max(1, self.maxsize // 4)]:
                    self._data.pop(k, None)
                if len(self._data) >= self.maxsize:
                    oldest = min(self._data, key=lambda k: self._data[k][0])
                    self._data.pop(oldest, None)
            self._data[key] = (now + ttl, value)


playlist_cache = TTLCache(128)
search_cache = TTLCache(512)
art_cache = TTLCache(2048)


class PlaylistError(Exception):
    def __init__(self, message: str, status: int = 502) -> None:
        super().__init__(message)
        self.status = status


def _json_error(message: str, status: int = 400) -> tuple[Any, int]:
    return jsonify({"ok": False, "error": message}), status


def _clean_text(value: Any) -> str:
    if not isinstance(value, str):
        return ""
    return re.sub(r"\s+", " ", html_lib.unescape(value)).strip()


def _pick_image(images: Any, target: int = 300) -> str | None:
    if not isinstance(images, list):
        return None
    usable = []
    for image in images:
        if not isinstance(image, dict):
            continue
        url = image.get("url")
        if isinstance(url, str) and url.startswith("http"):
            usable.append((int(image.get("width") or 0), url))
    if not usable:
        return None
    usable.sort(key=lambda item: item[0])
    for width, url in usable:
        if width >= target:
            return url
    return usable[-1][1]


def _normalise_spotify_id(raw: str) -> str:
    value = raw.strip()
    if not value:
        raise ValueError("Paste a Spotify playlist link first.")
    if SPOTIFY_ID_RE.fullmatch(value):
        return value

    if "spotify.link" in value or "spoti.fi" in value:
        try:
            response = _get(value, allow_redirects=True, timeout=(4, 10))
            value = response.url
        except requests.RequestException:
            raise ValueError("That Spotify short link could not be opened.") from None

    match = SPOTIFY_ID_IN_TEXT_RE.search(value)
    if match:
        return match.group(1)

    parsed = re.search(r"(?:spotify:playlist:|playlist/)([A-Za-z0-9]{22})", value)
    if parsed:
        return parsed.group(1)

    raise ValueError("That does not look like a public Spotify playlist link.")


def _spotify_credentials() -> tuple[str, str] | None:
    client_id = os.environ.get("SPOTIFY_CLIENT_ID", "").strip()
    client_secret = os.environ.get("SPOTIFY_CLIENT_SECRET", "").strip()
    if client_id and client_secret:
        return client_id, client_secret
    return None


def _get_spotify_token() -> str | None:
    credentials = _spotify_credentials()
    if not credentials:
        return None
    with _token_lock:
        if _spotify_token["value"] and _spotify_token["expires"] > time.time() + 30:
            return str(_spotify_token["value"])
        try:
            response = requests.post(
                "https://accounts.spotify.com/api/token",
                data={"grant_type": "client_credentials"},
                auth=credentials,
                timeout=10,
            )
            response.raise_for_status()
            payload = response.json()
            token = payload.get("access_token")
            if not token:
                return None
            _spotify_token["value"] = token
            _spotify_token["expires"] = time.time() + int(payload.get("expires_in", 3600))
            return str(token)
        except (requests.RequestException, ValueError):
            return None


def _spotify_track(item: Any, index: int) -> dict[str, Any] | None:
    if not isinstance(item, dict):
        return None
    track = item.get("track")
    if not isinstance(track, dict):
        return None
    title = _clean_text(track.get("name"))
    if not title:
        return None
    artists = track.get("artists") or []
    artist = ", ".join(
        _clean_text(entry.get("name"))
        for entry in artists
        if isinstance(entry, dict) and entry.get("name")
    ) or "Unknown artist"
    album = track.get("album") if isinstance(track.get("album"), dict) else {}
    artwork = _pick_image(album.get("images"))
    track_id = _clean_text(track.get("id")) or f"unknown-{index}"
    return {
        "key": f"sp-{track_id}-{index}",
        "spotifyId": track_id,
        "title": title,
        "artist": artist,
        "album": _clean_text(album.get("name")),
        "artwork": artwork,
        "duration": int(track.get("duration_ms") or 0),
        "explicit": bool(track.get("explicit")),
        "source": "spotify",
    }


def _fetch_spotify_api(playlist_id: str) -> dict[str, Any] | None:
    token = _get_spotify_token()
    if not token:
        return None
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/json"}
    try:
        meta_response = requests.get(
            f"https://api.spotify.com/v1/playlists/{playlist_id}",
            params={"fields": "name,description,images,external_urls,owner(display_name)"},
            headers=headers,
            timeout=10,
        )
        meta_response.raise_for_status()
        meta = meta_response.json()
    except (requests.RequestException, ValueError):
        return None

    tracks: list[dict[str, Any]] = []
    tracks_url = f"https://api.spotify.com/v1/playlists/{playlist_id}/tracks"
    params: dict[str, Any] | None = {
        "limit": 100,
        "offset": 0,
        "fields": (
            "items(track(id,name,artists(name),album(name,images),"
            "duration_ms,explicit)),next,total"
        ),
    }
    deadline = time.monotonic() + 45
    while tracks_url and len(tracks) < MAX_TRACKS and time.monotonic() < deadline:
        try:
            page_response = requests.get(
                tracks_url,
                params=params,
                headers=headers,
                timeout=10,
            )
            page_response.raise_for_status()
            page = page_response.json()
        except (requests.RequestException, ValueError):
            break
        items = page.get("items") or []
        for item in items:
            track = _spotify_track(item, len(tracks))
            if track:
                tracks.append(track)
            if len(tracks) >= MAX_TRACKS:
                break
        # Follow the `next` link until Spotify reports no more pages.
        next_url = page.get("next")
        if not next_url or not items:
            break
        tracks_url = str(next_url)
        params = None

    if not tracks:
        return None
    return {
        "id": playlist_id,
        "name": _clean_text(meta.get("name")) or "Spotify playlist",
        "description": _clean_text(meta.get("description")),
        "cover": _pick_image(meta.get("images"), 300),
        "owner": _clean_text((meta.get("owner") or {}).get("display_name")) or "Spotify",
        "url": f"https://open.spotify.com/playlist/{playlist_id}",
        "tracks": tracks,
        "source": "spotify-api",
    }


def _extract_next_data(page_html: str) -> dict[str, Any] | None:
    marker = re.search(r'<script[^>]+id="__NEXT_DATA__"[^>]*>', page_html)
    if not marker:
        return None
    start = marker.end()
    end = page_html.find("</script>", start)
    if end < 0:
        return None
    try:
        payload = json.loads(page_html[start:end])
        return payload if isinstance(payload, dict) else None
    except (ValueError, TypeError):
        return None


def _fetch_track_art(track_id: str) -> str | None:
    if not SPOTIFY_ID_RE.fullmatch(track_id):
        return None
    cached = art_cache.get(track_id)
    if cached is not None:
        return str(cached) if cached else None
    try:
        response = _get(
            "https://open.spotify.com/oembed",
            params={"url": f"https://open.spotify.com/track/{track_id}"},
            timeout=(2, 3),
        )
        if not response.ok:
            art_cache.set(track_id, "", ART_TTL)
            return None
        artwork = response.json().get("thumbnail_url")
        if isinstance(artwork, str) and artwork.startswith("http"):
            art_cache.set(track_id, artwork, ART_TTL)
            return artwork
    except (requests.RequestException, ValueError, TypeError):
        pass
    art_cache.set(track_id, "", 300)
    return None


def _enrich_artwork(tracks: list[dict[str, Any]], limit: int = 12) -> None:
    candidates = [
        track for track in tracks[:limit]
        if track.get("spotifyId") and not track.get("artwork")
    ]
    if not candidates:
        return
    deadline = time.monotonic() + 2.6
    executor = ThreadPoolExecutor(max_workers=min(8, len(candidates)))
    try:
        futures = {
            executor.submit(_fetch_track_art, track["spotifyId"]): track
            for track in candidates
        }
        for future in as_completed(futures, timeout=max(0.1, deadline - time.monotonic())):
            artwork = future.result()
            if artwork:
                futures[future]["artwork"] = artwork
    except (FuturesTimeout, Exception):
        pass
    finally:
        executor.shutdown(wait=False, cancel_futures=True)


def _fetch_spotify_embed(playlist_id: str) -> dict[str, Any] | None:
    response: requests.Response | None = None
    for attempt in range(2):
        try:
            response = _get(
                f"https://open.spotify.com/embed/playlist/{playlist_id}",
                headers={"Referer": "https://open.spotify.com/"},
                timeout=(4, 12),
            )
            if response.status_code == 404:
                raise PlaylistError("That playlist could not be found.", 404)
            response.raise_for_status()
            break
        except PlaylistError:
            raise
        except requests.RequestException:
            response = None
            if attempt == 0:
                time.sleep(0.35)
    if response is None:
        raise PlaylistError("Spotify did not respond. Try again in a moment.", 502)

    payload = _extract_next_data(response.text)
    if not payload:
        raise PlaylistError("Spotify returned an unexpected page. Try again.", 502)
    props = payload.get("props") or {}
    page_props = props.get("pageProps") or {}
    state = page_props.get("state") or {}
    data = state.get("data") or {}
    entity = data.get("entity")
    if not isinstance(entity, dict):
        raise PlaylistError("That playlist is private, empty, or unavailable.", 404)

    raw_tracks = entity.get("trackList")
    if not isinstance(raw_tracks, list) or not raw_tracks:
        raise PlaylistError("This playlist has no playable tracks.", 422)

    cover = _pick_image((entity.get("visualIdentity") or {}).get("image"), 300)
    if not cover:
        cover = _pick_image((entity.get("coverArt") or {}).get("sources"), 300)
    name = _clean_text(entity.get("name") or entity.get("title")) or "Spotify playlist"
    tracks: list[dict[str, Any]] = []
    for item in raw_tracks:
        if not isinstance(item, dict):
            continue
        if item.get("entityType") not in (None, "track"):
            continue
        title = _clean_text(item.get("title"))
        if not title:
            continue
        uri = _clean_text(item.get("uri"))
        track_id = uri.rsplit(":", 1)[-1] if uri.startswith("spotify:track:") else ""
        index = len(tracks)
        tracks.append({
            "key": f"sp-{track_id or index}-{index}",
            "spotifyId": track_id,
            "title": title,
            "artist": _clean_text(item.get("subtitle")) or "Unknown artist",
            "album": "",
            "artwork": None,
            "duration": int(item.get("duration") or 0),
            "explicit": bool(item.get("isExplicit")),
            "source": "spotify",
        })
        if len(tracks) >= EMBED_MAX_TRACKS:
            break
    if not tracks:
        raise PlaylistError("This playlist has no playable tracks.", 422)

    _enrich_artwork(tracks)
    return {
        "id": playlist_id,
        "name": name,
        "description": "",
        "cover": cover,
        "owner": _clean_text(entity.get("subtitle")) or "Spotify",
        "url": f"https://open.spotify.com/playlist/{playlist_id}",
        "tracks": tracks,
        "source": "spotify-embed",
    }


def _fetch_playlist(playlist_id: str) -> dict[str, Any]:
    cached = playlist_cache.get(playlist_id)
    if cached is not None:
        return cached
    playlist = _fetch_spotify_api(playlist_id)
    if not playlist:
        playlist = _fetch_spotify_embed(playlist_id)
    playlist_cache.set(playlist_id, playlist, PLAYLIST_TTL)
    return playlist


# ---------------------------------------------------------------------------
# YouTube search / resolution
# ---------------------------------------------------------------------------

_STOPWORDS = {
    "the", "a", "an", "and", "or", "of", "to", "in", "on", "for", "with",
    "official", "audio", "video", "lyrics", "music", "feat", "ft", "from",
}


def _tokens(value: str) -> set[str]:
    words = re.findall(r"[a-z0-9]+", value.lower())
    return {word for word in words if len(word) > 1 and word not in _STOPWORDS}


def _parse_duration_text(value: str) -> int:
    parts = value.strip().split(":")
    try:
        numbers = [int(part) for part in parts]
    except ValueError:
        return 0
    seconds = 0
    for number in numbers:
        seconds = seconds * 60 + number
    return seconds


def _parse_iso_duration(value: str) -> int:
    match = re.fullmatch(r"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", value or "")
    if not match:
        return 0
    hours, minutes, seconds = (int(part or 0) for part in match.groups())
    return hours * 3600 + minutes * 60 + seconds


def _is_official_music_video(result: dict[str, Any]) -> bool:
    """Official music videos (mostly VEVO) are the uploads most likely to
    refuse embedded playback with YouTube error 150."""
    title = (result.get("title") or "").lower()
    channel = (result.get("channel") or "").lower()
    if "vevo" in channel or "vevo" in title:
        return True
    if any(marker in title for marker in (
        "official music video", "official video", "official mv", "music video",
    )):
        return True
    return "official" in channel and "topic" not in channel


# Words that mark a YouTube upload as a derivative or alternate version of a
# song. They are rejected/sharply penalised unless the exact same word appears
# in the original Spotify track title (e.g. a song actually called "Live
# Forever", or "Acoustic Heart").
_BANNED_TITLE_WORDS = (
    "remix", "slowed", "reverb", "lofi", "lo-fi", "mashup", "cover",
    "karaoke", "instrumental", "8d", "nightcore", "sped up", "speed up",
    "dj", "extended", "live", "acoustic", "status", "ringtone", "shorts",
    "jukebox", "reaction", "edit", "reprise", "unplugged", "bass boosted",
)
# Extra non-song uploads (compilations, loops, etc.) rejected during matching.
_NON_SONG_TITLE_WORDS = (
    "playlist", "compilation", "greatest hits", "best songs", "top songs",
    "full album", "1 hour", "one hour", "10 hours", "medley", "tutorial",
    "live at", "concert", "loop", "mix",
)
# Official-label markers that should float genuine uploads to the top.
_OFFICIAL_TITLE_MARKERS = (
    "official music video", "official video", "official mv", "music video",
)


def _contains_phrase(text: str, phrase: str) -> bool:
    if not text or not phrase:
        return False
    pattern = r"\b" + r"\s+".join(re.escape(part) for part in phrase.split()) + r"\b"
    return re.search(pattern, text, re.I) is not None


def _title_has_banned_word(video_title: str, allow_text: str = "") -> bool:
    for word in (*_BANNED_TITLE_WORDS, *_NON_SONG_TITLE_WORDS):
        if not _contains_phrase(video_title, word):
            continue
        if allow_text and _contains_phrase(allow_text, word):
            continue
        return True
    return False


def _strict_filter_results(
    results: list[dict[str, Any]],
    target_duration: int = 0,
    allow_text: str = "",
) -> list[dict[str, Any]]:
    """Keep only uploads that look like the exact requested studio song."""
    filtered: list[dict[str, Any]] = []
    for result in results:
        title = result.get("title") or ""
        if _title_has_banned_word(title, allow_text):
            continue
        duration = int(result.get("duration") or 0)
        if duration > 1200:
            continue
        if target_duration > 0:
            # Unknown or off-length uploads are rejected when we know the
            # Spotify track duration.
            if duration <= 0 or abs(duration - target_duration) > MATCH_DURATION_TOLERANCE:
                continue
        filtered.append(result)
    return filtered


def _normalise_score_text(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (value or "").lower()).strip()


def _score_result(
    result: dict[str, Any],
    query: str,
    for_related: bool = False,
    target_duration: int = 0,
    source_title: str = "",
    source_artist: str = "",
) -> float:
    title = (result.get("title") or "").lower()
    channel = (result.get("channel") or "").lower()
    query_tokens = _tokens(query)
    title_tokens = _tokens(title)
    channel_tokens = _tokens(channel)
    score = 0.0
    for token in query_tokens:
        if token in title_tokens:
            score += 3.2
        elif token in title:
            score += 1.6
        if token in channel_tokens or token in channel:
            score += 1.0

    original_title = _normalise_score_text(source_title)
    original_artist = _normalise_score_text(source_artist)
    title_norm = _normalise_score_text(title)
    channel_norm = _normalise_score_text(channel)

    # Exact (and near-exact) title match with the original Spotify track.
    if original_title:
        if title_norm == original_title:
            score += 10.0
        elif _contains_phrase(title, original_title):
            score += 4.5

    # Strongly prefer uploads that name the original artist in the title or
    # come from the artist's own / official channel.
    if original_artist:
        if original_artist in title_norm or original_artist in channel_norm:
            score += 6.5
        else:
            artist_tokens = _tokens(original_artist)
            if artist_tokens:
                matched = sum(
                    1 for token in artist_tokens
                    if token in title_tokens or token in channel_tokens
                )
                score += 2.5 * (matched / len(artist_tokens))
        if "official" in channel and "topic" not in channel:
            score += 3.0

    # Official-label boosts: Topic / Official Audio are the most reliably
    # embeddable, followed by VEVO / Official Music Video and lyric uploads.
    if "topic" in channel:
        score += 8.5
    if "official audio" in title or "official audio" in channel:
        score += 8.0
    elif re.search(r"\b(audio|visualizer)\b", title):
        score += 3.5
    if re.search(r"\blyric", title):
        score += 4.5
    if "vevo" in channel or "vevo" in title:
        score += 6.0
    if _is_official_music_video(result):
        score += 5.0

    duration = int(result.get("duration") or 0)
    if target_duration > 0 and duration > 0:
        diff = abs(duration - target_duration)
        # Prefer uploads only a few seconds away from the Spotify track.
        score += max(0.0, 12.0 - diff * 0.85)

    # Remixes / covers / live versions / etc. are only acceptable when the
    # exact word is part of the original Spotify title.
    allow_text = source_title or ("" if for_related else query)
    for penalty in _BANNED_TITLE_WORDS:
        if not _contains_phrase(title, penalty):
            continue
        if allow_text and _contains_phrase(allow_text, penalty):
            continue
        score -= 14.0
    # Push hour-long compilations below real songs, unless the listener
    # explicitly asked for a playlist or mix. Related-track lookups always
    # prefer individual songs.
    lowered_query = query.lower()
    wants_long = not for_related and any(
        word in lowered_query
        for word in ("mix", "playlist", "hour", "compilation", "full album", "top hits", "greatest hits")
    )
    for penalty in (
        "playlist", "compilation", "greatest hits", "best songs",
        "top songs", "full album", "1 hour", "one hour", "mix",
    ):
        if penalty in title and (for_related or penalty not in lowered_query):
            score -= 8.0
    if 60 <= duration <= 900:
        score += 1.0
    elif duration > 1200:
        if not wants_long:
            score -= 10.0
    elif duration > 900:
        if not wants_long:
            score -= 4.0
    elif 0 < duration < 45:
        score -= 6.0
    return score


def _video_from_renderer(renderer: dict[str, Any]) -> dict[str, Any] | None:
    video_id = renderer.get("videoId")
    if not isinstance(video_id, str) or not YOUTUBE_ID_RE.fullmatch(video_id):
        return None
    title_obj = renderer.get("title") or {}
    title = ""
    if isinstance(title_obj, dict):
        runs = title_obj.get("runs") or []
        if runs and isinstance(runs[0], dict):
            title = _clean_text(runs[0].get("text"))
        title = title or _clean_text(title_obj.get("simpleText"))
    if not title:
        return None
    owner = renderer.get("ownerText") or renderer.get("longBylineText") or {}
    channel = ""
    if isinstance(owner, dict):
        runs = owner.get("runs") or []
        if runs and isinstance(runs[0], dict):
            channel = _clean_text(runs[0].get("text"))
    length_obj = renderer.get("lengthText") or {}
    length_text = ""
    if isinstance(length_obj, dict):
        length_text = _clean_text(length_obj.get("simpleText"))
        if not length_text:
            runs = length_obj.get("runs") or []
            if runs and isinstance(runs[0], dict):
                length_text = _clean_text(runs[0].get("text"))
    thumbnails = ((renderer.get("thumbnail") or {}).get("thumbnails") or [])
    thumbnail = thumbnails[-1].get("url") if thumbnails and isinstance(thumbnails[-1], dict) else None
    if not thumbnail:
        thumbnail = f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
    badges = renderer.get("badges") or []
    is_live = any(
        "live" in _clean_text((badge.get("metadataBadgeRenderer") or {}).get("label")).lower()
        for badge in badges if isinstance(badge, dict)
    )
    return {
        "videoId": video_id,
        "title": title,
        "channel": channel or "YouTube",
        "artwork": thumbnail,
        "duration": _parse_duration_text(length_text),
        "durationText": length_text,
        "isLive": is_live,
    }


def _scrape_youtube(query: str) -> list[dict[str, Any]]:
    response = _get(
        "https://www.youtube.com/results",
        params={"search_query": query, "hl": "en", "gl": "US"},
        headers={
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Referer": "https://www.youtube.com/",
        },
        timeout=(4, 15),
    )
    response.raise_for_status()
    page = response.text
    marker = page.find("ytInitialData")
    if marker < 0:
        raise LookupError("YouTube returned an unexpected page.")
    equals = page.find("=", marker)
    if equals < 0:
        raise LookupError("YouTube returned an unexpected page.")
    payload = page[equals + 1:].lstrip()
    try:
        data, _ = json.JSONDecoder().raw_decode(payload)
    except (ValueError, TypeError):
        raise LookupError("YouTube search data could not be read.") from None

    results: list[dict[str, Any]] = []
    seen: set[str] = set()
    stack: list[Any] = [data]
    while stack and len(results) < 40:
        item = stack.pop()
        if isinstance(item, dict):
            renderer = item.get("videoRenderer")
            if isinstance(renderer, dict):
                video = _video_from_renderer(renderer)
                if video and video["videoId"] not in seen and not video["isLive"]:
                    seen.add(video["videoId"])
                    results.append(video)
                continue
            stack.extend(item.values())
        elif isinstance(item, list):
            stack.extend(item)
    return results


def _youtube_api_search(query: str, limit: int) -> list[dict[str, Any]]:
    api_key = os.environ.get("YOUTUBE_API_KEY", "").strip()
    if not api_key:
        return []
    try:
        search_response = requests.get(
            "https://www.googleapis.com/youtube/v3/search",
            params={
                "part": "snippet",
                "type": "video",
                "maxResults": min(25, max(limit * 2, 10)),
                "q": query,
                "key": api_key,
                "safeSearch": "none",
            },
            timeout=12,
        )
        search_response.raise_for_status()
        search_payload = search_response.json()
        items = search_payload.get("items") or []
        ids = [
            (item.get("id") or {}).get("videoId")
            for item in items
            if isinstance(item, dict)
        ]
        ids = [video_id for video_id in ids if video_id]
        if not ids:
            return []
        detail_response = requests.get(
            "https://www.googleapis.com/youtube/v3/videos",
            params={
                "part": "snippet,contentDetails,status",
                "id": ",".join(ids[:50]),
                "key": api_key,
            },
            timeout=12,
        )
        detail_response.raise_for_status()
        details = {
            item.get("id"): item
            for item in detail_response.json().get("items") or []
            if isinstance(item, dict)
        }
        results = []
        for video_id in ids:
            detail = details.get(video_id)
            if not detail:
                continue
            status = detail.get("status") or {}
            if status.get("embeddable") is False or status.get("privacyStatus") not in (None, "public"):
                continue
            snippet = detail.get("snippet") or {}
            thumbnails = snippet.get("thumbnails") or {}
            artwork = (
                (thumbnails.get("high") or {}).get("url")
                or (thumbnails.get("medium") or {}).get("url")
                or f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"
            )
            duration = _parse_iso_duration((detail.get("contentDetails") or {}).get("duration", ""))
            results.append({
                "videoId": video_id,
                "title": _clean_text(snippet.get("title")),
                "channel": _clean_text(snippet.get("channelTitle")) or "YouTube",
                "artwork": artwork,
                "duration": duration,
                "durationText": "",
                "isLive": False,
            })
        return results
    except (requests.RequestException, ValueError, TypeError):
        return []


def _search_youtube(
    query: str,
    limit: int,
    resolve: bool = False,
    for_related: bool = False,
    target_duration: int = 0,
    allow_text: str = "",
    source_title: str = "",
    source_artist: str = "",
) -> list[dict[str, Any]]:
    cache_key = (
        f"{query.lower().strip()}|{limit}|{int(resolve)}|{int(for_related)}|"
        f"{target_duration}|{allow_text.lower().strip()}|"
        f"{source_title.lower().strip()}|{source_artist.lower().strip()}"
    )
    cached = search_cache.get(cache_key)
    if cached is not None:
        return list(cached)
    results = _youtube_api_search(query, limit)
    if not results:
        for attempt in range(2):
            try:
                results = _scrape_youtube(query)
                break
            except (requests.RequestException, LookupError):
                results = []
                if attempt == 0:
                    time.sleep(0.25)
    if resolve:
        if target_duration <= 0:
            results = [result for result in results if int(result.get("duration") or 0) >= 45]
        # Strict exact-song filter: reject remixes/covers/live/etc. and any
        # upload whose length is not within +/-15s of the Spotify track.
        results = _strict_filter_results(results, target_duration, allow_text)
    results.sort(
        key=lambda result: _score_result(
            result,
            query,
            for_related=for_related,
            target_duration=target_duration,
            source_title=source_title,
            source_artist=source_artist,
        ),
        reverse=True,
    )
    results = results[:limit]
    # Don't pin upstream hiccups for the full TTL; a short pause still prevents hammering.
    search_cache.set(cache_key, results, SEARCH_TTL if results else 20)
    return results


def _safe_query(value: Any, max_length: int = 180) -> str:
    if not isinstance(value, str):
        return ""
    return re.sub(r"\s+", " ", value).strip()[:max_length]


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/health")
def health():
    return jsonify({
        "status": "ok",
        "service": APP_NAME.lower(),
        "version": APP_VERSION,
        "time": datetime.now(timezone.utc).isoformat(),
    })


@app.route("/api/playlist", methods=["GET", "POST"])
def api_playlist():
    if request.method == "POST":
        body = request.get_json(silent=True) or {}
        raw_url = body.get("url") or request.form.get("url") or ""
    else:
        raw_url = request.args.get("url", "")
    try:
        playlist_id = _normalise_spotify_id(str(raw_url))
    except ValueError as exc:
        return _json_error(str(exc), 400)
    try:
        playlist = _fetch_playlist(playlist_id)
    except PlaylistError as exc:
        return _json_error(str(exc), exc.status)
    except Exception:
        app.logger.exception("Unexpected playlist error")
        return _json_error("That playlist could not be loaded. Try another link.", 502)
    return jsonify({"ok": True, "playlist": playlist})


@app.get("/search")
def search():
    query = _safe_query(request.args.get("q"))
    if not query:
        return _json_error("Enter a song or artist to search.", 400)
    try:
        limit = max(1, min(20, int(request.args.get("limit", 10))))
    except (TypeError, ValueError):
        limit = 10
    resolve = request.args.get("resolve", "").lower() in {"1", "true", "yes"}
    try:
        target_duration = max(0, int(float(request.args.get("duration", 0) or 0)))
    except (TypeError, ValueError):
        target_duration = 0
    source_title = _safe_query(request.args.get("title"), 160)
    artist = _safe_query(request.args.get("artist"), 120)
    # Derivative-version words (remix, live, cover, ...) are only acceptable
    # when the exact word is present in the original Spotify track's title.
    allow_text = source_title or query
    search_query = query
    if resolve and not re.search(r"\b(audio|video|lyrics|official)\b", query, re.I):
        search_query = f"{query} audio"
    if resolve:
        # Keep a deeper pool than the number of fallbacks we return so a song
        # still has alternatives if the first upload refuses embedding.
        pool_limit = max(limit, RESOLVE_POOL_SIZE)
        ranked = _search_youtube(
            search_query,
            pool_limit,
            resolve=True,
            target_duration=target_duration,
            allow_text=allow_text,
            source_title=source_title or query,
            source_artist=artist,
        )
        if not ranked and search_query != query:
            # The "audio" hint sometimes hides the only exact-length uploads.
            ranked = _search_youtube(
                query,
                pool_limit,
                resolve=True,
                target_duration=target_duration,
                allow_text=allow_text,
                source_title=source_title or query,
                source_artist=artist,
            )
        if not ranked:
            if target_duration > 0:
                return _json_error("No matching upload with the same length was found for this song.", 404)
            return _json_error("No matching videos were found. Try a different search.", 404)
        top = ranked[:RESOLVE_CANDIDATES]
        candidates = [result["videoId"] for result in top]
        results = [{**result, "videoIds": list(candidates)} for result in top]
        return jsonify({
            "ok": True,
            "query": search_query,
            "videoId": candidates[0],
            "bestVideoId": candidates[0],
            "videoIds": candidates,
            "results": results,
        })
    results = _search_youtube(
        search_query,
        limit,
        resolve=False,
        source_title=source_title or query,
        source_artist=artist,
    )
    if not results:
        return _json_error("No matching videos were found. Try a different search.", 404)
    payload_results = [
        {**result, "videoIds": [result["videoId"]]} for result in results[:limit]
    ]
    return jsonify({
        "ok": True,
        "query": search_query,
        "results": payload_results,
        "bestVideoId": None,
        "videoIds": [],
    })


@app.get("/related")
def related():
    artist = _safe_query(request.args.get("artist"), 100)
    title = _safe_query(request.args.get("title"), 120)
    if not artist and not title:
        return _json_error("A title or artist is required.", 400)
    excluded = {
        item.strip() for item in request.args.get("exclude", "").split(",")
        if YOUTUBE_ID_RE.fullmatch(item.strip())
    }
    queries = []
    if artist:
        queries.append(f"{artist} songs")
        queries.append(f"{artist} top tracks")
    if title:
        queries.append(f"songs like {title} {artist}".strip())
    results: list[dict[str, Any]] = []
    seen: set[str] = set(excluded)
    title_tokens = _tokens(title)
    for query in queries:
        for result in _search_youtube(query, 15, for_related=True):
            video_id = result.get("videoId")
            if not video_id or video_id in seen:
                continue
            result_tokens = _tokens(result.get("title") or "")
            if title_tokens:
                overlap = len(title_tokens & result_tokens)
                # Drop other uploads of the seed song, without hiding other songs
                # from the same artist when the title includes the artist name.
                duplicate = overlap >= len(title_tokens) if len(title_tokens) <= 2 else overlap >= max(3, len(title_tokens) - 1)
                if duplicate:
                    continue
            seen.add(video_id)
            results.append(result)
            if len(results) >= 12:
                break
        if len(results) >= 8:
            break
    if not results:
        return _json_error("No related tracks were found. Try another song.", 404)
    return jsonify({"ok": True, "results": results[:12]})


@app.get("/track-art")
def track_art():
    raw_ids = request.args.get("ids", "")
    ids = []
    for item in raw_ids.split(","):
        candidate = item.strip()
        if SPOTIFY_ID_RE.fullmatch(candidate) and candidate not in ids:
            ids.append(candidate)
    if not ids:
        return _json_error("No valid Spotify track IDs were provided.", 400)
    ids = ids[:16]
    artwork: dict[str, str] = {}
    with ThreadPoolExecutor(max_workers=min(8, len(ids))) as executor:
        futures = {executor.submit(_fetch_track_art, track_id): track_id for track_id in ids}
        for future in as_completed(futures):
            track_id = futures[future]
            try:
                url = future.result()
            except Exception:
                url = None
            if url:
                artwork[track_id] = url
    return jsonify({"ok": True, "artwork": artwork})


@app.get("/manifest.json")
def manifest():
    response = send_from_directory(app.static_folder, "manifest.json", mimetype="application/manifest+json")
    response.headers["Cache-Control"] = "public, max-age=3600"
    return response


@app.get("/sw.js")
def service_worker():
    response = send_from_directory(app.static_folder, "sw.js", mimetype="application/javascript")
    response.headers["Service-Worker-Allowed"] = "/"
    response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    return response


@app.after_request
def add_headers(response):
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    if request.path.startswith(("/api/", "/search", "/related", "/track-art", "/health")):
        response.headers["Cache-Control"] = "no-store"
    return response


if __name__ == "__main__":
    app.run(
        host="0.0.0.0",
        port=int(os.environ.get("PORT", "5000")),
        debug=os.environ.get("FLASK_DEBUG", "").lower() in {"1", "true"},
        threaded=True,
    )

