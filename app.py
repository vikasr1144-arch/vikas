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
MAX_TRACKS = 250
PLAYLIST_TTL = 15 * 60
SEARCH_TTL = 30 * 60
ART_TTL = 24 * 60 * 60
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
    offset = 0
    while len(tracks) < MAX_TRACKS and offset < 1000:
        try:
            page_response = requests.get(
                f"https://api.spotify.com/v1/playlists/{playlist_id}/tracks",
                params={
                    "limit": 100,
                    "offset": offset,
                    "fields": (
                        "items(track(id,name,artists(name),album(name,images),"
                        "duration_ms,explicit)),next"
                    ),
                },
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
        if not page.get("next") or not items:
            break
        offset += len(items)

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
        if len(tracks) >= MAX_TRACKS:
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


def _score_result(result: dict[str, Any], query: str, for_related: bool = False) -> float:
    title = (result.get("title") or "").lower()
    channel = (result.get("channel") or "").lower()
    query_tokens = _tokens(query)
    title_tokens = _tokens(title)
    channel_tokens = _tokens(channel)
    score = 0.0
    for token in query_tokens:
        if token in title_tokens:
            score += 4.0
        elif token in title:
            score += 2.0
        if token in channel_tokens or token in channel:
            score += 1.5
    score += 5.0 if "official audio" in title else 0.0
    score += 3.0 if "official video" in title else 0.0
    score += 2.5 if "topic" in channel else 0.0
    score += 1.0 if "lyrics" in title else 0.0
    for penalty in (
        "cover", "reaction", "karaoke", "instrumental", "tutorial",
        "slowed", "sped up", "nightcore", "8d", "bass boosted",
        "live at", "concert",
    ):
        if penalty in title:
            score -= 7.0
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
    duration = int(result.get("duration") or 0)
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


def _search_youtube(query: str, limit: int, resolve: bool = False, for_related: bool = False) -> list[dict[str, Any]]:
    cache_key = f"{query.lower().strip()}|{limit}|{int(resolve)}|{int(for_related)}"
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
        results = [result for result in results if int(result.get("duration") or 0) >= 45]
    results.sort(key=lambda result: _score_result(result, query, for_related=for_related), reverse=True)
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
    search_query = query
    if resolve and not re.search(r"\b(audio|video|lyrics|official)\b", query, re.I):
        search_query = f"{query} audio"
    results = _search_youtube(search_query, max(limit, 6) if resolve else limit, resolve=resolve)
    if not results:
        return _json_error("No matching videos were found. Try a different search.", 404)
    payload = {
        "ok": True,
        "query": search_query,
        "results": results[:limit],
        "bestVideoId": results[0]["videoId"] if resolve else None,
    }
    return jsonify(payload)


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

