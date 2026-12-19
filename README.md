# VIKAS

A mobile-first PWA music player for public Spotify playlists. The server reads
playlist metadata; the browser plays matching tracks through the YouTube IFrame
Player API. No audio files pass through Flask.

## Features

- Public Spotify playlist loading by URL, with saved playlists in localStorage
- Strict playlist playback, plus shuffle, queue, previous/next and seeking
- Continuous related-song playback in Search mode
- Background YouTube video-ID resolution for the next track
- Automatic skip on unavailable or non-embeddable videos
- Splash screen with startup sound, installable PWA shell, and offline app shell
- `/health` endpoint and graceful upstream error handling

## Local development

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
python app.py
```

Open <http://localhost:5000>.

## Deploy to Vercel

1. Push this folder to a Git repository.
2. Import the repository in Vercel.
3. Keep the detected Flask settings and deploy. Vercel picks up the Flask app
   in `app.py` and the dependencies in `requirements.txt` automatically;
   `vercel.json` only sets a 60-second duration cap for the function.

Optional environment variables:

| Variable | Purpose |
| --- | --- |
| `SPOTIFY_CLIENT_ID` | Enables the official Spotify Web API for playlist metadata |
| `SPOTIFY_CLIENT_SECRET` | Paired with the client ID above |
| `YOUTUBE_API_KEY` | Uses the YouTube Data API for more reliable search results |

Without credentials, the app uses Spotify's public embed data and YouTube's
public search results. These fallbacks can be rate-limited by the upstream
services, especially from cloud IPs. Providing the optional keys is recommended
for production.

## Assets

`static/logo.jpg`, `static/startup.mp3`, and the PWA icons live in `static/`.
Replace the logo with your own square image and update the generated icons if
needed. Replace `startup.mp3` with your preferred short startup sound.

## Notes

- Spotify is used only for public playlist metadata.
- Playback depends on YouTube availability, embed permissions, and the listener's
  network. Some tracks may not be embeddable and are skipped automatically.
- Playlist matching is best-effort because Spotify and YouTube are separate
  catalogs.
