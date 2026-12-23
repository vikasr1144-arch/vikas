(() => {
  "use strict";

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const LOGO = "/static/logo.jpg";
  const STORAGE = {
    saved: "vikas.savedPlaylists.v1",
    last: "vikas.lastPlaylist.v1",
    prefs: "vikas.prefs.v1",
  };
  const MAX_SAVED = 30;
  const MAX_TRACK_CANDIDATES = 8;
  const MAX_LOADED_MATCHES = 12;
  const PREFETCH_AHEAD = 3;
  const MAX_SEARCH_CACHE = 120;
  // Bump when YouTube matching rules change so older cached matches are
  // resolved again with the stricter matcher.
  const TRACK_MATCH_VERSION = 2;
  // YouTube error 101/150 means the uploader blocked embedded playback.
  const FAILOVER_ERROR_CODES = new Set([101, 150]);
  const ERROR_BURST_MS = 100;
  const HOME_SWIPE_MIN_X = 56;
  const HOME_SWIPE_MAX_Y = 48;

  // Playlist-name driven background themes. The order sets priority when a
  // name contains emoji or keywords from more than one family.
  const HOME_THEME_RULES = [
    {
      id: "warm",
      emojis: ["🔥", "❤️", "❤", "♥️", "♥", "⚡", "🧡", "🟠", "🟥"],
      words: ["fire", "flame", "flames", "crimson", "red", "heart", "love", "hot", "burn", "electric", "energy", "thunder", "bolt"],
    },
    {
      id: "ocean",
      emojis: ["💙", "🌊", "🌧️", "🌧", "💧", "🩵", "🔵", "🐬", "🐳"],
      words: ["blue", "ocean", "sea", "wave", "waves", "rain", "storm", "water", "tide", "river", "deep", "aqua"],
    },
    {
      id: "midnight",
      emojis: ["💜", "🌙", "✨", "🌌", "🔮", "💫", "🌠", "🪐", "🟣"],
      words: ["purple", "violet", "midnight", "moon", "night", "dream", "magic", "galaxy", "star", "stars", "cosmic", "lunar", "sleep"],
    },
    {
      id: "emerald",
      emojis: ["💚", "🌿", "🎧", "🍀", "🌱", "🌲", "🌴", "🟢"],
      words: ["green", "emerald", "leaf", "forest", "jungle", "nature", "plant", "garden", "mint", "eco", "spotify", "chill"],
    },
    {
      id: "gold",
      emojis: ["💛", "☀️", "☀", "⭐", "🌟", "🌞", "🌻", "🟡", "🟨"],
      words: ["gold", "golden", "amber", "yellow", "sun", "sunny", "shine", "light", "summer", "honey", "glow"],
    },
  ];

  // In-memory ranked YouTube candidates, keyed by title|artist|duration.
  const searchCache = new Map();
  const searchCacheInflight = new Map();
  let screenWakeLock = null;

  const state = {
    view: "home",
    saved: [],
    activePlaylist: null,
    combinedSources: new Map(),
    combinedCovers: new Map(),
    queue: [],
    // Manual "Add to Queue" entries are FIFO and play before playback resumes
    // from state.queue at state.index. Kept separate from the main context.
    upNextQueue: [],
    index: -1,
    queuedCurrent: false,
    currentTrack: null,
    mode: null,
    shuffle: false,
    playing: false,
    buffering: false,
    ytReady: false,
    player: null,
    playerPromise: null,
    ytApiPromise: null,
    currentRequest: 0,
    loadedVideoId: null,
    resolvePromises: new Map(),
    relatedLoading: false,
    relatedPromise: null,
    relatedFor: null,
    endedPending: false,
    currentTime: 0,
    duration: 0,
    tickTimer: null,
    userSeeking: false,
    searchResults: [],
    searchLoading: false,
    loadedMatches: [],
    loadedMatchTotal: 0,
    playlistLoading: false,
    lastPlaylistId: null,
    installPrompt: null,
    startGuard: null,
    failures: 0,
    lastErrorAt: 0,
    loadAttempt: 0,
    errorHandledFor: -1,
    candidateAttempts: 0,
    failedVideoIds: new Set(),
    videoMeta: new Map(),
    artQueue: new Set(),
    artRequested: new Set(),
    artTimer: null,
    persistTimer: null,
    mediaSessionReady: false,
    mediaSessionKey: null,
    aodActive: false,
    relatedRequestId: 0,
    addSongResults: [],
    addSongLoading: false,
    addSongRequestId: 0,
    addSongTargetId: null,
    started: false,
    initialized: false,
  };

  const els = {
    splash: $("#splash"),
    startupAudio: $("#startup-audio"),
    app: $("#app"),
    brandHome: $("#brand-home"),
    installTop: $("#install-top"),
    topQueue: $("#top-queue"),
    homeView: $("#view-home"),
    searchView: $("#view-search"),
    libraryView: $("#view-library"),
    playlistForm: $("#playlist-form"),
    playlistUrl: $("#playlist-url"),
    clearPlaylistUrl: $("#clear-playlist-url"),
    loadPlaylistBtn: $("#load-playlist-btn"),
    playlistError: $("#playlist-error"),
    activePlaylist: $("#active-playlist"),
    playlistCollage: $("#playlist-collage"),
    playlistName: $("#playlist-name"),
    playlistMeta: $("#playlist-meta"),
    playlistPlay: $("#playlist-play"),
    playlistShuffle: $("#playlist-shuffle"),
    addSongBtn: $("#add-song-btn"),
    homePager: $("#home-pager"),
    playlistPrev: $("#playlist-prev"),
    playlistNext: $("#playlist-next"),
    playlistPosition: $("#playlist-position"),
    swipeHint: $("#swipe-hint"),
    trackList: $("#track-list"),
    homeEmpty: $("#home-empty"),
    browseSaved: $("#browse-saved"),
    searchForm: $("#search-form"),
    searchInput: $("#search-input"),
    searchSubmit: $("#search-submit"),
    searchStatus: $("#search-status"),
    loadedMatchesSection: $("#loaded-matches"),
    loadedMatchesCount: $("#loaded-matches-count"),
    loadedMatchList: $("#loaded-match-list"),
    searchResults: $("#search-results"),
    searchEmpty: $("#search-empty"),
    savedGrid: $("#saved-grid"),
    libraryEmpty: $("#library-empty"),
    libraryCount: $("#library-count"),
    clearSaved: $("#clear-saved"),
    shuffleAll: $("#shuffle-all"),
    shuffleAllCount: $("#shuffle-all-count"),
    libraryFocusLoader: $("#library-focus-loader"),
    installApp: $("#install-app"),
    tabs: $$(".tab"),
    miniPlayer: $("#mini-player"),
    miniSeek: $("#mini-seek"),
    openNowPlaying: $("#open-now-playing"),
    miniArt: $("#mini-art"),
    miniTitle: $("#mini-title"),
    miniArtist: $("#mini-artist"),
    miniPrev: $("#mini-prev"),
    miniPlay: $("#mini-play"),
    miniNext: $("#mini-next"),
    miniQueue: $("#mini-queue"),
    nowLayer: $("#now-layer"),
    nowArt: $("#now-art"),
    nowTitle: $("#now-title"),
    nowArtist: $("#now-artist"),
    nowSource: $("#now-source"),
    nowSeek: $("#now-seek"),
    nowCurrent: $("#now-current"),
    nowDuration: $("#now-duration"),
    nowShuffle: $("#now-shuffle"),
    nowPrev: $("#now-prev"),
    nowPlay: $("#now-play"),
    nowNext: $("#now-next"),
    nowQueue: $("#now-queue"),
    queueLayer: $("#queue-layer"),
    queueNow: $("#queue-now"),
    queueQueued: $("#queue-queued"),
    queueUpNextList: $("#queue-upnext-list"),
    queueClear: $("#queue-clear"),
    queueList: $("#queue-list"),
    queueCount: $("#queue-count"),
    queueEmpty: $("#queue-empty"),
    queueNote: $("#queue-note"),
    addSongLayer: $("#add-song-layer"),
    addSongTarget: $("#add-song-target"),
    addSongForm: $("#add-song-form"),
    addSongInput: $("#add-song-input"),
    addSongSubmit: $("#add-song-submit"),
    addSongStatus: $("#add-song-status"),
    addSongResults: $("#add-song-results"),
    addSongEmpty: $("#add-song-empty"),
    toastRegion: $("#toast-region"),
    aodToggle: $("#aod-toggle"),
    nowAod: $("#now-aod"),
    aodOverlay: $("#aod-overlay"),
    aodExit: $("#aod-exit"),
    aodArt: $("#aod-art"),
    aodTitle: $("#aod-title"),
    aodArtist: $("#aod-artist"),
    aodProgressFill: $("#aod-progress-fill"),
    aodCurrent: $("#aod-current"),
    aodRemaining: $("#aod-remaining"),
    aodPrev: $("#aod-prev"),
    aodPlay: $("#aod-play"),
    aodNext: $("#aod-next"),
  };

  const playIcons = [
    [els.miniPlay, els.miniPlay.querySelector(".icon-play"), els.miniPlay.querySelector(".icon-pause")],
    [els.nowPlay, els.nowPlay.querySelector(".icon-play"), els.nowPlay.querySelector(".icon-pause")],
  ];

  function escapeHTML(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function escapeAttr(value) {
    return escapeHTML(value).replaceAll("`", "&#96;");
  }

  function formatTime(seconds) {
    const total = Math.max(0, Math.round(Number(seconds) || 0));
    const mins = Math.floor(total / 60);
    const secs = total % 60;
    if (mins >= 60) {
      const hours = Math.floor(mins / 60);
      return `${hours}:${String(mins % 60).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
    }
    return `${mins}:${String(secs).padStart(2, "0")}`;
  }

  function formatTrackDuration(track) {
    if (!track) return "0:00";
    if (track.duration && track.duration < 10000) {
      return formatTime(track.duration);
    }
    return formatTime((track.duration || 0) / 1000);
  }

  // Spotify durations are stored in milliseconds; YouTube-sourced tracks use
  // seconds. Normalise to whole seconds for the /search exact-length filter.
  function trackDurationSeconds(track) {
    const raw = Number(track?.duration) || 0;
    if (raw <= 0) return 0;
    if (raw >= 10000) return Math.max(1, Math.round(raw / 1000));
    return Math.max(1, Math.round(raw));
  }

  function safeRead(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function safeWrite(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function persistPrefs() {
    safeWrite(STORAGE.prefs, { shuffle: state.shuffle });
  }

  function persistSaved() {
    const serialisable = state.saved.map((playlist) => ({
      id: playlist.id,
      url: playlist.url,
      name: playlist.name,
      cover: playlist.cover,
      owner: playlist.owner,
      description: playlist.description || "",
      source: playlist.source || "spotify",
      savedAt: playlist.savedAt || Date.now(),
      updatedAt: playlist.updatedAt || Date.now(),
      tracks: (playlist.tracks || []).map((track) => ({
        key: track.key,
        spotifyId: track.spotifyId || null,
        videoId: track.videoId || null,
        videoIds: Array.isArray(track.videoIds) ? track.videoIds.slice(0, MAX_TRACK_CANDIDATES) : [],
        matchVersion: TRACK_MATCH_VERSION,
        title: track.title,
        artist: track.artist,
        album: track.album || "",
        artwork: track.artwork || null,
        duration: track.duration || 0,
        explicit: Boolean(track.explicit),
        source: track.source || "spotify",
      })),
    }));
    safeWrite(STORAGE.saved, serialisable);
    if (state.activePlaylist) {
      state.lastPlaylistId = state.activePlaylist.id;
      safeWrite(STORAGE.last, state.activePlaylist.id);
    }
  }

  function schedulePersist() {
    window.clearTimeout(state.persistTimer);
    state.persistTimer = window.setTimeout(persistSaved, 450);
  }

  function toast(message, type = "info") {
    if (!message) return;
    const node = document.createElement("div");
    node.className = `toast${type === "error" ? " is-error" : ""}`;
    node.textContent = message;
    els.toastRegion.appendChild(node);
    window.setTimeout(() => {
      node.classList.add("is-leaving");
      window.setTimeout(() => node.remove(), 200);
    }, type === "error" ? 4600 : 3200);
  }

  function setPlaylistError(message = "") {
    els.playlistError.textContent = message;
    els.playlistError.hidden = !message;
  }

  function setLoading(button, loading) {
    if (!button) return;
    button.disabled = loading;
    button.classList.toggle("is-loading", loading);
    const spinner = button.querySelector(".spinner");
    if (spinner) spinner.hidden = !loading;
  }

  function normalizeTrack(raw, index = 0) {
    const title = String(raw?.title || "Unknown track").trim();
    const artist = String(raw?.artist || raw?.channel || "Unknown artist").trim();
    const spotifyId = raw?.spotifyId ? String(raw.spotifyId) : null;
    const isYouTubeTrack = raw?.source === "youtube" || (!spotifyId && Boolean(raw?.videoId));
    // Spotify tracks resolved by an older matcher are re-resolved on play with
    // the strict duration/title matching rules.
    const keepCachedMatch = isYouTubeTrack || Number(raw?.matchVersion) === TRACK_MATCH_VERSION;
    const videoIds = [];
    const addVideoId = (value) => {
      const id = typeof value === "string" ? value.trim() : "";
      if (id && !videoIds.includes(id) && videoIds.length < MAX_TRACK_CANDIDATES) videoIds.push(id);
    };
    if (keepCachedMatch) {
      if (Array.isArray(raw?.videoIds)) raw.videoIds.forEach(addVideoId);
      addVideoId(raw?.videoId);
    }
    const videoId = videoIds[0] || null;
    return {
      key: String(raw?.key || (videoId ? `yt-${videoId}` : `sp-${spotifyId || index}-${index}`)),
      spotifyId,
      videoId,
      videoIds,
      title,
      artist,
      album: String(raw?.album || ""),
      artwork: raw?.artwork ? String(raw.artwork) : null,
      duration: Number(raw?.duration) || 0,
      explicit: Boolean(raw?.explicit),
      source: raw?.source || (videoId ? "youtube" : "spotify"),
    };
  }

  function normalizePlaylist(raw) {
    const now = Date.now();
    const tracks = Array.isArray(raw?.tracks) ? raw.tracks.map(normalizeTrack) : [];
    return {
      id: String(raw?.id || ""),
      url: String(raw?.url || ""),
      name: String(raw?.name || "Spotify playlist"),
      cover: raw?.cover ? String(raw.cover) : null,
      owner: String(raw?.owner || "Spotify"),
      description: String(raw?.description || ""),
      source: raw?.source || "spotify",
      savedAt: Number(raw?.savedAt) || now,
      updatedAt: now,
      tracks,
    };
  }

  function readStoredPlaylists() {
    const stored = safeRead(STORAGE.saved, []);
    if (!Array.isArray(stored)) return [];
    return stored
      .filter((playlist) => playlist && playlist.id && Array.isArray(playlist.tracks) && playlist.tracks.length)
      .slice(0, MAX_SAVED)
      .map(normalizePlaylist);
  }

  function loadStoredState() {
    state.saved = readStoredPlaylists();
    const prefs = safeRead(STORAGE.prefs, {});
    state.shuffle = Boolean(prefs?.shuffle);
    state.lastPlaylistId = safeRead(STORAGE.last, null);
  }

  function imageMarkup(src, className, alt = "") {
    return `<span class="cover-frame ${className}">
      <span class="cover-fallback" aria-hidden="true">V</span>
      <img src="${escapeAttr(src || LOGO)}" alt="${escapeAttr(alt)}" loading="lazy" onerror="this.remove()">
    </span>`;
  }

  function trackImageMarkup(track, className = "track-art-frame") {
    const needsArt = Boolean(track.spotifyId && !track.artwork);
    const fallbackCover = state.mode === "combined"
      ? state.combinedCovers.get(track.key)
      : state.activePlaylist?.cover;
    const source = track.artwork || fallbackCover || LOGO;
    return `<span class="cover-frame ${className}">
      <span class="cover-fallback" aria-hidden="true">V</span>
      <img src="${escapeAttr(source)}" alt="" loading="lazy"
        ${needsArt ? `data-needs-art="true" data-spotify-id="${escapeAttr(track.spotifyId)}"` : ""}
        onerror="this.remove()">
    </span>`;
  }

  function eqMarkup() {
    return `<span class="eq" aria-label="Current track"><span></span><span></span><span></span></span>`;
  }

  function trackRowMarkup(track, number, scope, active, options = {}) {
    const isPaused = active && !state.playing;
    const removable = Boolean(options.removable);
    const addToQueue = options.addToQueue ?? (scope === "playlist");
    const interactive = options.interactive ?? !removable;
    const rowAttributes = interactive
      ? `tabindex="0" role="button" aria-label="Play ${escapeAttr(track.title)} by ${escapeAttr(track.artist)}"`
      : `role="listitem"`;
    let queueAction = "";
    if (removable) {
      queueAction = `<button class="queue-remove-btn" type="button" data-queue-remove="${Number(options.queueIndex) || 0}" aria-label="Remove ${escapeAttr(track.title)} from queue" title="Remove from queue"><svg><use href="#i-close"/></svg></button>`;
    } else if (addToQueue) {
      queueAction = `<button class="queue-add-btn" type="button" data-add-to-queue aria-label="Add to Queue: ${escapeAttr(track.title)}" title="Add to Queue"><svg><use href="#i-plus"/></svg></button>`;
    }
    return `<li class="track-row${active ? " is-active" : ""}${isPaused ? " is-paused" : ""}${removable ? " is-queued-row" : ""}"
        data-track-key="${escapeAttr(track.key)}" data-scope="${scope}" data-number="${number}"
        ${rowAttributes}>
      <span class="track-leading">${active ? eqMarkup() : `<span class="track-index">${number}</span>`}</span>
      ${trackImageMarkup(track)}
      <span class="track-copy">
        <span class="track-title"><span class="track-title-text">${escapeHTML(track.title)}</span>${track.explicit ? '<span class="explicit-badge" title="Explicit">E</span>' : ""}</span>
        <span class="track-artist">${escapeHTML(track.artist)}</span>
      </span>
      <span class="track-actions">
        <span class="track-duration">${formatTrackDuration(track)}</span>
        ${queueAction}
      </span>
    </li>`;
  }

  function isCurrentTrack(track) {
    return Boolean(state.currentTrack && track && state.currentTrack.key === track.key);
  }

  function themeForPlaylist(name) {
    const raw = String(name || "").trim();
    if (!raw) return "default";
    for (const rule of HOME_THEME_RULES) {
      if (rule.emojis.some((emoji) => raw.includes(emoji))) return rule.id;
    }
    const lower = raw.toLowerCase();
    for (const rule of HOME_THEME_RULES) {
      if (rule.words.some((word) => new RegExp(`\\b${word}\\b`).test(lower))) return rule.id;
    }
    return "default";
  }

  function syncHomeTheme() {
    if (!document.body) return;
    const playlist = state.activePlaylist;
    const theme = playlist ? themeForPlaylist(playlist.name) : "default";
    if (document.body.dataset.homeTheme !== theme) {
      document.body.dataset.homeTheme = theme;
    }
    document.body.classList.toggle("home-active", state.view === "home" && Boolean(playlist));
  }

  function collagePicks(playlist) {
    const tracks = playlist.tracks || [];
    const picks = [];
    const used = new Set();
    const add = (track) => {
      if (!track || picks.length >= 4) return false;
      const identity = track.key || `${track.title}|${track.artist}`;
      if (used.has(identity)) return false;
      used.add(identity);
      picks.push(track);
      return true;
    };
    // Prefer tracks with distinct artwork so the collage looks varied.
    const seenArt = new Set();
    for (const track of tracks) {
      if (picks.length >= 4) break;
      const src = track.artwork || "";
      if (!src || seenArt.has(src)) continue;
      seenArt.add(src);
      add(track);
    }
    if (picks.length && picks.length < 4) {
      for (const track of tracks) {
        if (picks.length >= 4) break;
        add(track);
      }
    }
    if (!picks.length) {
      for (const track of tracks.slice(0, 4)) add(track);
    }
    if (!picks.length) return [];
    if (picks.length === 1) return picks;
    const base = picks.slice();
    let index = 0;
    while (picks.length < 4) {
      picks.push(base[index % base.length]);
      index += 1;
    }
    return picks.slice(0, 4);
  }

  function renderCollage(playlist) {
    if (!els.playlistCollage) return;
    const picks = collagePicks(playlist);
    const items = picks.length ? picks : [null];
    els.playlistCollage.classList.toggle("is-single", items.length === 1);
    els.playlistCollage.innerHTML = items.map((track) => {
      const needsArt = Boolean(track?.spotifyId && !track.artwork);
      const src = track?.artwork || playlist.cover || LOGO;
      return `<span class="cover-frame collage-tile">
        <span class="cover-fallback" aria-hidden="true">V</span>
        <img src="${escapeAttr(src)}" alt="" draggable="false"
          ${needsArt ? `data-needs-art="true" data-spotify-id="${escapeAttr(track.spotifyId)}"` : ""}
          onerror="this.remove()">
      </span>`;
    }).join("");
  }

  function renderPlaylist() {
    const playlist = state.activePlaylist;
    syncHomeTheme();
    if (!playlist) {
      els.activePlaylist.hidden = true;
      els.homeEmpty.hidden = false;
      els.trackList.innerHTML = "";
      els.homePager.hidden = true;
      els.swipeHint.hidden = true;
      document.title = "VIKAS — Music";
      return;
    }
    els.activePlaylist.hidden = false;
    els.homeEmpty.hidden = true;
    els.playlistName.textContent = playlist.name;
    const total = playlist.tracks.length;
    els.playlistMeta.textContent = `${total} ${total === 1 ? "track" : "tracks"} · ${playlist.owner || "Spotify"}`;
    renderCollage(playlist);
    const savedCount = state.saved.length;
    const savedIndex = state.saved.findIndex((item) => item.id === playlist.id);
    els.homePager.hidden = savedCount < 2;
    els.swipeHint.hidden = savedCount < 2;
    els.playlistPosition.textContent = `${savedIndex >= 0 ? savedIndex + 1 : 1} / ${Math.max(savedCount, 1)}`;
    els.trackList.innerHTML = playlist.tracks
      .map((track, index) => trackRowMarkup(track, index + 1, "playlist", isCurrentTrack(track)))
      .join("");
    updateShuffleUI();
    observeArtwork();
    document.title = `${playlist.name} · VIKAS`;
  }

  function renderSaved() {
    const count = state.saved.length;
    els.libraryCount.textContent = `${count} ${count === 1 ? "playlist" : "playlists"}`;
    els.clearSaved.hidden = count === 0;
    els.savedGrid.innerHTML = state.saved.map((playlist) => {
      const active = state.activePlaylist?.id === playlist.id;
      return `
      <div class="saved-card${active ? " is-active" : ""}" data-playlist-id="${escapeAttr(playlist.id)}" role="button" tabindex="0"
        aria-label="Open ${escapeAttr(playlist.name)}">
        ${imageMarkup(playlist.cover, "saved-cover-frame", "")}
        <button class="saved-add" type="button" data-add-song-to="${escapeAttr(playlist.id)}"
          aria-label="Add song to ${escapeAttr(playlist.name)}" title="Add song">
          <svg><use href="#i-plus"/></svg>
        </button>
        <button class="saved-remove" type="button" data-remove-playlist="${escapeAttr(playlist.id)}"
          aria-label="Remove ${escapeAttr(playlist.name)} from saved playlists" title="Remove">
          <svg><use href="#i-close"/></svg>
        </button>
        <p class="saved-name">${escapeHTML(playlist.name)}</p>
        <p class="saved-meta">${playlist.tracks.length} ${playlist.tracks.length === 1 ? "track" : "tracks"}</p>
      </div>
    `;
    }).join("");
    els.libraryEmpty.hidden = count > 0;
    updateShuffleAllButton();
    updateLoadedMatches();
    observeArtwork();
  }

  function renderSearchResults() {
    const results = state.searchResults;
    const loadedEntries = results.length ? collectLoadedEntries() : [];
    els.searchResults.innerHTML = results.map((track, index) => {
      const loadedEntry = loadedEntries.length ? findLoadedEntry(track, loadedEntries) : null;
      const badge = loadedEntry
        ? `<span class="loaded-badge" title="Already loaded in ${escapeAttr(loadedEntry.playlists.join(", "))}">In Playlist</span>`
        : "";
      return `
      <div class="result-row${loadedEntry ? " is-loaded" : ""}" role="button" tabindex="0" data-search-index="${index}"
        aria-label="Play ${escapeAttr(track.title)}">
        ${trackImageMarkup(track, "result-art-frame")}
        <span class="result-copy">
          <span class="result-title-row">
            <span class="result-title">${escapeHTML(track.title)}</span>
            ${badge}
          </span>
          <span class="result-meta">${escapeHTML(track.artist)}</span>
        </span>
        <span class="result-actions">
          <span class="result-duration">${escapeHTML(track.durationText || formatTime(track.duration))}</span>
          <button class="queue-add-btn" type="button" data-add-search-to-queue="${index}" aria-label="Add to Queue: ${escapeAttr(track.title)}" title="Add to Queue"><svg><use href="#i-plus"/></svg></button>
        </span>
      </div>
    `;
    }).join("");
    observeArtwork();
    syncSearchEmpty();
  }

  function updateSearchStatus(message = "") {
    els.searchStatus.textContent = message;
    els.searchStatus.hidden = !message;
    syncSearchEmpty();
  }

  function syncSearchEmpty() {
    if (!els.searchEmpty) return;
    const hasResults = state.searchResults.length > 0;
    const hasLoadedMatches = state.loadedMatches.length > 0;
    const hasStatus = Boolean(els.searchStatus?.textContent.trim());
    els.searchEmpty.hidden = state.searchLoading || hasResults || hasLoadedMatches || hasStatus;
  }

  function normalizeLooseText(value) {
    return String(value || "")
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/&/g, " and ")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function coreTitle(value) {
    return normalizeLooseText(String(value || "")
      .replace(/\([^()]*\)/g, " ")
      .replace(/\[[^\[\]]*\]/g, " ")
      .replace(/\s+-\s+(?:official|lyrics?|audio|video|music video|visualizer|remaster\w*|live|hd|4k)\b.*$/i, " "));
  }

  function coreArtist(value) {
    return normalizeLooseText(String(value || "")
      .replace(/\s*-\s*topic\s*$/i, " ")
      .replace(/\s+vevo\s*$/i, " "));
  }

  function collectLoadedEntries() {
    // state.saved mirrors localStorage after init; fall back to localStorage
    // itself when memory is empty so the saved playlists are always checked.
    const playlists = state.saved.length ? state.saved : readStoredPlaylists();
    const entries = [];
    const byIdentity = new Map();
    for (const playlist of playlists) {
      const playlistName = playlist.name || "Playlist";
      for (const track of playlist.tracks || []) {
        const identity = trackIdentity(track)
          || `loose:${coreTitle(track.title)}|${coreArtist(track.artist)}`;
        if (!identity || identity === "loose:|") continue;
        let entry = byIdentity.get(identity);
        if (!entry) {
          entry = { identity, track, playlist, playlists: [playlistName] };
          byIdentity.set(identity, entry);
          entries.push(entry);
        } else if (!entry.playlists.includes(playlistName)) {
          entry.playlists.push(playlistName);
        }
      }
    }
    return entries;
  }

  function findLoadedEntry(track, entries) {
    if (!track || !entries?.length) return null;
    const identity = trackIdentity(track);
    if (identity) {
      const direct = entries.find((entry) => entry.identity === identity);
      if (direct) return direct;
    }
    const title = coreTitle(track.title);
    if (!title) return null;
    const rawTitle = normalizeLooseText(track.title);
    const artist = coreArtist(track.artist);
    let sameTitleFallback = null;
    for (const entry of entries) {
      const entryTitle = coreTitle(entry.track.title);
      if (!entryTitle) continue;
      const titleExact = title === entryTitle;
      const titleClose = titleExact
        || (entryTitle.length >= 4 && title.includes(entryTitle))
        || (title.length >= 4 && entryTitle.includes(title));
      if (!titleClose) continue;
      const entryArtist = coreArtist(entry.track.artist);
      const artistClose = Boolean(artist && entryArtist && (
        artist === entryArtist || artist.includes(entryArtist) || entryArtist.includes(artist)
      ));
      // "Artist - Title (Lyric Video)" uploads come from third-party channels,
      // but the title itself names both the loaded title and loaded artist.
      const resultNamesArtist = Boolean(
        entryArtist && entryArtist.length >= 3 && rawTitle.includes(entryArtist)
      );
      if (artistClose || resultNamesArtist) return entry;
      if (titleExact && !sameTitleFallback) sameTitleFallback = entry;
    }
    return sameTitleFallback;
  }

  function loadedMatchArtMarkup(entry) {
    const track = entry.track;
    const source = track.artwork || entry.playlist.cover || LOGO;
    const needsArt = Boolean(track.spotifyId && !track.artwork);
    return `<span class="cover-frame loaded-match-art">
      <span class="cover-fallback" aria-hidden="true">V</span>
      <img src="${escapeAttr(source)}" alt="" loading="lazy"
        ${needsArt ? `data-needs-art="true" data-spotify-id="${escapeAttr(track.spotifyId)}"` : ""}
        onerror="this.remove()">
    </span>`;
  }

  function loadedMatchMarkup(entry, index) {
    const track = entry.track;
    const playlistLabel = entry.playlists.join(" · ");
    return `
      <div class="loaded-match-row" role="button" tabindex="0" data-loaded-match-index="${index}"
        aria-label="Play ${escapeAttr(track.title)} by ${escapeAttr(track.artist)} from ${escapeAttr(playlistLabel)}">
        ${loadedMatchArtMarkup(entry)}
        <span class="loaded-match-copy">
          <span class="loaded-match-title-row">
            <span class="loaded-match-title">${escapeHTML(track.title)}</span>
            <span class="loaded-badge" title="Already loaded in ${escapeAttr(playlistLabel)}">In Playlist</span>
          </span>
          <span class="loaded-match-meta">${escapeHTML(track.artist)} · ${escapeHTML(playlistLabel)}</span>
        </span>
        <span class="result-actions">
          <span class="loaded-match-duration">${escapeHTML(formatTrackDuration(track))}</span>
          <button class="queue-add-btn" type="button" data-add-loaded-match-to-queue="${index}" aria-label="Add to Queue: ${escapeAttr(track.title)}" title="Add to Queue"><svg><use href="#i-plus"/></svg></button>
        </span>
      </div>`;
  }

  function renderLoadedMatches() {
    if (!els.loadedMatchesSection) return;
    const matches = state.loadedMatches;
    const total = state.loadedMatchTotal;
    els.loadedMatchesSection.hidden = matches.length === 0;
    if (!matches.length) {
      els.loadedMatchList.innerHTML = "";
      els.loadedMatchesCount.textContent = "";
      syncSearchEmpty();
      return;
    }
    els.loadedMatchesCount.textContent = total > matches.length
      ? `${matches.length} of ${total} matches`
      : `${total} ${total === 1 ? "match" : "matches"}`;
    els.loadedMatchList.innerHTML = matches.map(loadedMatchMarkup).join("");
    observeArtwork();
    syncSearchEmpty();
  }

  function updateLoadedMatches(rawQuery = els.searchInput?.value || "") {
    if (!els.loadedMatchesSection) return;
    const tokens = normalizeLooseText(rawQuery).split(" ").filter(Boolean);
    if (!tokens.length) {
      state.loadedMatches = [];
      state.loadedMatchTotal = 0;
      renderLoadedMatches();
      return;
    }
    const matches = collectLoadedEntries().filter((entry) => {
      const haystack = normalizeLooseText(`${entry.track.title} ${entry.track.artist}`);
      return tokens.every((token) => haystack.includes(token));
    });
    state.loadedMatchTotal = matches.length;
    state.loadedMatches = matches.slice(0, MAX_LOADED_MATCHES);
    renderLoadedMatches();
  }

  function playLoadedEntry(index) {
    const entry = state.loadedMatches[index];
    const playlist = entry?.playlist;
    if (!entry || !playlist?.tracks?.length) return;
    if (!playlist.tracks.some((track) => track.key === entry.track.key)) return;
    if (state.activePlaylist?.id !== playlist.id) {
      showPlaylist(playlist);
    }
    playPlaylistTrack(entry.track.key);
  }

  function currentCover() {
    const track = state.currentTrack;
    if (track?.artwork) return track.artwork;
    if (state.mode === "combined" && track) {
      return state.combinedCovers.get(track.key) || LOGO;
    }
    return state.activePlaylist?.cover || LOGO;
  }

  function setImage(image, source) {
    if (!image) return;
    const next = source || LOGO;
    if (image.getAttribute("src") !== next) {
      image.dataset.failed = "0";
      image.src = next;
    }
    image.style.display = image.dataset.failed === "1" ? "none" : "";
    image.hidden = false;
  }

  function renderPlayer() {
    const track = state.currentTrack;
    const hasTrack = Boolean(track);
    document.body.classList.toggle("has-player", hasTrack);
    els.miniPlayer.hidden = !hasTrack;
    els.topQueue.hidden = !hasTrack;
    if (!hasTrack) return;
    els.miniPlayer.classList.add("is-visible");
    setImage(els.miniArt, currentCover());
    setImage(els.nowArt, currentCover());
    els.miniTitle.textContent = track.title;
    els.miniArtist.textContent = track.artist;
    els.nowTitle.textContent = track.title;
    els.nowArtist.textContent = track.artist;
    if (state.mode === "search") {
      els.nowSource.textContent = "Related stream";
    } else if (state.mode === "combined") {
      const source = state.combinedSources.get(track.key);
      els.nowSource.textContent = source ? `All Playlists · ${source}` : "All Playlists";
    } else {
      els.nowSource.textContent = state.activePlaylist?.name || "Playlist";
    }
    const playing = state.playing && !state.buffering;
    playIcons.forEach(([button]) => {
      button.classList.toggle("is-playing", playing);
      button.classList.toggle("is-loading", state.buffering);
      button.setAttribute("aria-label", playing ? "Pause" : "Play");
    });
    if (!state.duration && track.duration) {
      state.duration = track.duration > 10000 ? track.duration / 1000 : track.duration;
    }
    updateTimeUI();
    updateShuffleUI();
    updateMediaSessionMetadata();
    renderAod();
  }

  function updateTimeUI() {
    const duration = Math.max(0, state.duration || 0);
    const current = Math.min(Math.max(0, state.currentTime || 0), duration || Infinity);
    const pct = duration > 0 ? (current / duration) * 100 : 0;
    for (const seek of [els.miniSeek, els.nowSeek]) {
      if (!seek) continue;
      seek.max = String(duration || 0);
      if (!state.userSeeking) seek.value = String(current || 0);
      seek.style.setProperty("--progress", `${pct}%`);
      seek.disabled = duration <= 0;
    }
    els.nowCurrent.textContent = formatTime(current);
    els.nowDuration.textContent = formatTime(duration);
    updateAodTimeUI();
  }

  function updateShuffleUI() {
    for (const button of [els.playlistShuffle, els.nowShuffle]) {
      if (!button) continue;
      button.classList.toggle("is-active", state.shuffle);
      button.setAttribute("aria-pressed", String(state.shuffle));
    }
  }

  function updateTrackRows() {
    $$(".track-row").forEach((row) => {
      const isQueuedRow = row.dataset.scope === "upnext";
      const active = !isQueuedRow && Boolean(state.currentTrack && row.dataset.trackKey === state.currentTrack.key);
      row.classList.toggle("is-active", active);
      row.classList.toggle("is-paused", active && !state.playing);
      const leading = row.querySelector(".track-leading");
      if (!leading) return;
      if (active) {
        leading.innerHTML = eqMarkup();
      } else {
        const number = row.dataset.number || "";
        leading.innerHTML = number ? `<span class="track-index">${escapeHTML(number)}</span>` : "";
      }
    });
  }

  function renderQueue() {
    const track = state.currentTrack;
    const queued = state.upNextQueue;
    // Manual queue entries are shown in their own "Queued" section, so hide
    // matching songs from the main "Up next" list to avoid duplicates.
    const queuedKeys = new Set();
    for (const item of queued) {
      if (item.key) queuedKeys.add(`k:${item.key}`);
      const identity = trackIdentity(item);
      if (identity) queuedKeys.add(`i:${identity}`);
    }
    const isQueuedDuplicate = (item) => (
      (item.key && queuedKeys.has(`k:${item.key}`))
      || queuedKeys.has(`i:${trackIdentity(item)}`)
    );
    const upcoming = (state.index >= 0 ? state.queue.slice(state.index + 1) : [])
      .map((item, offset) => ({ item, number: state.index + offset + 2 }))
      .filter(({ item }) => !isQueuedDuplicate(item));
    if (track) {
      els.queueNow.hidden = false;
      els.queueNow.innerHTML = `<p class="eyebrow">Now playing</p>
        ${trackRowMarkup(track, 0, "current", true).replace('data-number="0"', 'data-number=""')}`;
    } else {
      els.queueNow.hidden = true;
      els.queueNow.innerHTML = "";
    }
    if (els.queueQueued) {
      els.queueQueued.hidden = queued.length === 0;
      if (els.queueClear) els.queueClear.hidden = queued.length === 0;
      if (els.queueUpNextList) {
        els.queueUpNextList.innerHTML = queued
          .map((item, index) => trackRowMarkup(item, index + 1, "upnext", false, { removable: true, queueIndex: index }))
          .join("");
      }
    }
    els.queueList.innerHTML = upcoming
      .map(({ item, number }) => trackRowMarkup(item, number, "queue", false))
      .join("");
    els.queueCount.textContent = upcoming.length ? `${upcoming.length} remaining` : "";
    els.queueEmpty.hidden = Boolean(track) || upcoming.length > 0 || queued.length > 0;
    els.queueNote.hidden = state.mode !== "search";
    observeArtwork();
  }

  function addToUpNext(track) {
    if (!track) return;
    state.upNextQueue.push(track);
    renderQueue();
    prefetchNext();
    toast(`Added to queue (#${state.upNextQueue.length})`);
  }

  function addPlaylistTrackToUpNext(key) {
    const track = state.activePlaylist?.tracks?.find((item) => item.key === key);
    if (track) addToUpNext(track);
  }

  function addSearchResultToUpNext(index) {
    const track = state.searchResults[index];
    if (track) addToUpNext(track);
  }

  function removeQueuedTrack(index) {
    if (!Number.isInteger(index) || index < 0 || index >= state.upNextQueue.length) return;
    const [removed] = state.upNextQueue.splice(index, 1);
    renderQueue();
    prefetchNext();
    toast(`Removed “${removed.title}” from queue.`);
  }

  function clearUpNextQueue() {
    if (!state.upNextQueue.length) return;
    state.upNextQueue.length = 0;
    renderQueue();
    prefetchNext();
    toast("Queue cleared.");
  }

  function renderAll() {
    renderPlaylist();
    renderSaved();
    renderSearchResults();
    renderPlayer();
    renderQueue();
    updateTrackRows();
  }

  function switchView(view) {
    if (!["home", "search", "library"].includes(view)) view = "home";
    state.view = view;
    els.homeView.hidden = view !== "home";
    els.searchView.hidden = view !== "search";
    els.libraryView.hidden = view !== "library";
    els.tabs.forEach((tab) => {
      const active = tab.dataset.view === view;
      tab.classList.toggle("is-active", active);
      if (active) tab.setAttribute("aria-current", "page");
      else tab.removeAttribute("aria-current");
    });
    syncHomeTheme();
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function scrollToPlaylist() {
    if (!state.activePlaylist) return;
    window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  function openSheet(layer) {
    if (!layer) return;
    layer.hidden = false;
    document.body.classList.add("sheet-open");
    window.requestAnimationFrame(() => layer.classList.add("is-open"));
  }

  function closeSheet(layer) {
    if (!layer) return;
    layer.classList.remove("is-open");
    window.setTimeout(() => {
      layer.hidden = true;
      if (!$$(".sheet-layer").some((item) => !item.hidden)) {
        document.body.classList.remove("sheet-open");
      }
    }, 300);
  }

  function closeAllSheets() {
    $$(".sheet-layer").forEach((layer) => {
      if (!layer.hidden) closeSheet(layer);
    });
  }

  async function apiJSON(url, options = {}, timeout = 20000) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      let data = null;
      try {
        data = await response.json();
      } catch {
        data = null;
      }
      if (!response.ok || data?.ok === false) {
        throw new Error(data?.error || `Request failed (${response.status}).`);
      }
      return data;
    } catch (error) {
      if (error.name === "AbortError") {
        throw new Error("The request timed out. Try again.");
      }
      if (error instanceof TypeError) {
        throw new Error("Network unavailable. Check your connection and try again.");
      }
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function savePlaylist(playlist) {
    const existing = state.saved.find((item) => item.id === playlist.id);
    if (existing?.savedAt) playlist.savedAt = existing.savedAt;
    playlist.updatedAt = Date.now();
    state.saved = [playlist, ...state.saved.filter((item) => item.id !== playlist.id)].slice(0, MAX_SAVED);
    persistSaved();
    renderSaved();
  }

  function openPlaylist(playlist, { autoplay = false } = {}) {
    if (!playlist?.tracks?.length) {
      toast("This playlist has no playable tracks.", "error");
      return;
    }
    window.clearTimeout(state.startGuard);
    state.currentRequest += 1;
    state.relatedRequestId += 1;
    state.relatedLoading = false;
    state.relatedPromise = null;
    if (state.player && state.ytReady) {
      try { state.player.stopVideo(); } catch { /* no-op */ }
    }
    stopTicker();
    state.activePlaylist = playlist;
    state.mode = "playlist";
    state.queue = state.shuffle ? shuffleArray(playlist.tracks) : playlist.tracks.slice();
    state.index = -1;
    state.currentTrack = null;
    state.playing = false;
    state.buffering = false;
    state.currentTime = 0;
    state.duration = 0;
    state.endedPending = false;
    state.relatedFor = null;
    state.failures = 0;
    state.lastPlaylistId = playlist.id;
    safeWrite(STORAGE.last, playlist.id);
    renderPlaylist();
    renderPlayer();
    renderQueue();
    updateTrackRows();
    renderSaved();
    switchView("home");
    if (autoplay) {
      startPlaylistFromStart();
    }
  }

  // Switch the visible Home playlist without interrupting a song that is
  // already playing (used by swipe gestures and the pager arrows).
  function showPlaylist(playlist, { direction = null } = {}) {
    if (!playlist) return;
    const changed = state.activePlaylist?.id !== playlist.id;
    state.activePlaylist = playlist;
    state.lastPlaylistId = playlist.id;
    safeWrite(STORAGE.last, playlist.id);
    if (!state.currentTrack && state.mode !== "search" && state.mode !== "combined") {
      state.mode = "playlist";
      state.queue = playlist.tracks.slice();
      state.index = -1;
    }
    renderPlaylist();
    renderSaved();
    if (changed) updateTrackRows();
    if (direction) {
      const stage = els.activePlaylist;
      stage.classList.remove("is-entering-next", "is-entering-prev");
      void stage.offsetWidth;
      stage.classList.add(direction === "next" ? "is-entering-next" : "is-entering-prev");
      window.setTimeout(() => {
        stage.classList.remove("is-entering-next", "is-entering-prev");
      }, 360);
    }
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  // Swipe right → next playlist, swipe left → previous playlist (wrapping).
  function stepPlaylist(delta) {
    const list = state.saved;
    if (list.length < 2) return;
    let index = list.findIndex((item) => item.id === state.activePlaylist?.id);
    if (index < 0) index = 0;
    const nextIndex = (index + delta + list.length) % list.length;
    const next = list[nextIndex];
    if (!next || next.id === state.activePlaylist?.id) return;
    showPlaylist(next, { direction: delta > 0 ? "next" : "prev" });
  }

  function startPlaylistFromStart() {
    const playlist = state.activePlaylist;
    if (!playlist?.tracks?.length) return;
    state.mode = "playlist";
    let queue = playlist.tracks.slice();
    if (state.shuffle) queue = shuffleArray(queue);
    state.queue = queue;
    state.index = -1;
    state.relatedFor = null;
    state.endedPending = false;
    state.failures = 0;
    renderQueue();
    playQueueIndex(0);
  }

  function playCombinedShuffle() {
    const combined = collectCombinedTracks();
    if (!combined.tracks.length) {
      toast("Load at least two playlists first.", "error");
      return;
    }
    window.clearTimeout(state.startGuard);
    state.currentRequest += 1;
    state.relatedRequestId += 1;
    state.relatedLoading = false;
    state.relatedPromise = null;
    if (state.player && state.ytReady) {
      try { state.player.stopVideo(); } catch { /* no-op */ }
    }
    stopTicker();
    // Combined mode is strict: it is not "search", so the related/radio
    // pipeline is never allowed to append tracks to this queue.
    state.mode = "combined";
    state.queue = shuffleArray(combined.tracks);
    state.index = -1;
    state.currentTrack = null;
    state.playing = false;
    state.buffering = false;
    state.currentTime = 0;
    state.duration = 0;
    state.endedPending = false;
    state.relatedFor = null;
    state.failures = 0;
    state.shuffle = true;
    state.combinedSources = combined.sources;
    state.combinedCovers = combined.covers;
    persistPrefs();
    renderPlayer();
    renderQueue();
    updateTrackRows();
    updateShuffleUI();
    playQueueIndex(0);
    openNowPlaying();
    toast(`Shuffling ${combined.tracks.length} songs from ${state.saved.length} playlists.`);
  }

  async function loadPlaylistFromUrl(rawUrl) {
    if (state.playlistLoading) return;
    const url = rawUrl.trim();
    if (!url) {
      setPlaylistError("Paste a Spotify playlist link first.");
      els.playlistUrl.focus();
      return;
    }
    setPlaylistError("");
    state.playlistLoading = true;
    setLoading(els.loadPlaylistBtn, true);
    try {
      const data = await apiJSON("/api/playlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      }, 55000);
      const playlist = normalizePlaylist(data.playlist);
      if (!playlist.id || !playlist.tracks.length) {
        throw new Error("That playlist did not contain any playable tracks.");
      }
      savePlaylist(playlist);
      openPlaylist(playlist, { autoplay: true });
      els.playlistUrl.value = playlist.url || url;
      els.clearPlaylistUrl.hidden = false;
      scrollToPlaylist();
      toast(`${playlist.tracks.length} tracks loaded.`);
    } catch (error) {
      setPlaylistError(error.message || "That playlist could not be loaded.");
    } finally {
      state.playlistLoading = false;
      setLoading(els.loadPlaylistBtn, false);
    }
  }

  async function runSearch(query) {
    const clean = query.trim();
    if (!clean) {
      els.searchInput.focus();
      return;
    }
    if (state.searchLoading) return;
    state.searchLoading = true;
    state.searchResults = [];
    els.searchEmpty.hidden = true;
    els.searchResults.innerHTML = "";
    updateLoadedMatches(clean);
    updateSearchStatus("Searching…");
    els.searchSubmit.disabled = true;
    try {
      const data = await apiJSON(`/search?q=${encodeURIComponent(clean)}&limit=12`, {}, 25000);
      state.searchResults = (data.results || []).map((result, index) => normalizeTrack({
        key: `yt-${result.videoId}`,
        videoId: result.videoId,
        videoIds: Array.isArray(result.videoIds) ? result.videoIds : [result.videoId],
        title: result.title,
        artist: result.channel,
        artwork: result.artwork,
        duration: result.duration,
        durationText: result.durationText,
        source: "youtube",
      }, index));
      updateSearchStatus(state.searchResults.length ? "" : "No matching videos found.");
      renderSearchResults();
    } catch (error) {
      updateSearchStatus(error.message || "Search failed. Try again.");
      state.searchResults = [];
      renderSearchResults();
    } finally {
      state.searchLoading = false;
      els.searchSubmit.disabled = false;
      syncSearchEmpty();
    }
  }

  function playSearchResult(index) {
    const track = state.searchResults[index];
    if (!track) return;
    window.clearTimeout(state.startGuard);
    state.relatedRequestId += 1;
    state.relatedLoading = false;
    state.relatedPromise = null;
    stopTicker();
    if (state.player && state.ytReady) {
      try { state.player.stopVideo(); } catch { /* no-op */ }
    }
    state.mode = "search";
    state.queue = [track];
    state.index = -1;
    state.currentTrack = null;
    state.playing = false;
    state.buffering = false;
    state.currentTime = 0;
    state.duration = 0;
    state.endedPending = false;
    state.relatedFor = null;
    state.failures = 0;
    renderPlayer();
    renderQueue();
    updateTrackRows();
    playQueueIndex(0);
    maybeQueueRelated({ force: true });
  }

  function setAddSongStatus(message = "") {
    els.addSongStatus.textContent = message;
    els.addSongStatus.hidden = !message;
    syncAddSongEmpty();
  }

  function syncAddSongEmpty() {
    if (!els.addSongEmpty) return;
    const hasResults = state.addSongResults.length > 0;
    const hasStatus = Boolean(els.addSongStatus.textContent.trim());
    els.addSongEmpty.hidden = state.addSongLoading || hasResults || hasStatus;
  }

  function addSongTargetPlaylist() {
    return state.saved.find((item) => item.id === state.addSongTargetId)
      || state.activePlaylist
      || null;
  }

  function openAddSongSheet(playlistId = null) {
    const playlist = playlistId
      ? state.saved.find((item) => item.id === playlistId)
      : (state.activePlaylist || null);
    if (!playlist) {
      toast("Load a playlist first.");
      switchView("library");
      return;
    }
    state.addSongTargetId = playlist.id;
    state.addSongRequestId += 1;
    state.addSongLoading = false;
    state.addSongResults = [];
    els.addSongTarget.textContent = `Add to “${playlist.name}”`;
    els.addSongInput.value = "";
    els.addSongResults.innerHTML = "";
    els.addSongSubmit.disabled = false;
    setAddSongStatus("");
    openSheet(els.addSongLayer);
    window.setTimeout(() => {
      if (!els.addSongLayer.hidden) els.addSongInput.focus({ preventScroll: true });
    }, 280);
  }

  function renderAddSongResults() {
    const playlist = addSongTargetPlaylist();
    const existingKeys = new Set();
    if (playlist) {
      for (const track of playlist.tracks || []) {
        if (track.key) existingKeys.add(track.key);
        if (track.videoId) existingKeys.add(`yt-${track.videoId}`);
        const identity = trackIdentity(track);
        if (identity) existingKeys.add(identity);
      }
    }
    els.addSongResults.innerHTML = state.addSongResults.map((track, index) => {
      const identity = trackIdentity(track);
      const already = Boolean(
        existingKeys.has(track.key) || (identity && existingKeys.has(identity)),
      );
      const label = already
        ? `Already in playlist: ${track.title}`
        : `Add ${track.title} by ${track.artist} to this playlist`;
      return `
      <button class="result-row add-song-row${already ? " is-added" : ""}" type="button"
        data-add-result-index="${index}"${already ? " disabled" : ""} aria-label="${escapeAttr(label)}">
        ${trackImageMarkup(track, "result-art-frame")}
        <span class="result-copy">
          <span class="result-title">${escapeHTML(track.title)}</span>
          <span class="result-meta">${escapeHTML(track.artist)} · ${escapeHTML(formatTime(track.duration))}</span>
        </span>
        <span class="add-song-action">${already ? "Added" : "+ Add"}</span>
      </button>`;
    }).join("");
    observeArtwork();
    syncAddSongEmpty();
  }

  async function runAddSongSearch(rawQuery) {
    const query = String(rawQuery || "").trim();
    if (!query) {
      els.addSongInput.focus();
      return;
    }
    if (state.addSongLoading) return;
    const requestId = ++state.addSongRequestId;
    state.addSongLoading = true;
    state.addSongResults = [];
    els.addSongResults.innerHTML = "";
    els.addSongSubmit.disabled = true;
    setAddSongStatus("Searching…");
    try {
      const data = await apiJSON(`/search?q=${encodeURIComponent(query)}&limit=12`, {}, 25000);
      if (requestId !== state.addSongRequestId) return;
      state.addSongResults = (data.results || []).map((result, index) => normalizeTrack({
        key: `yt-${result.videoId}`,
        videoId: result.videoId,
        videoIds: Array.isArray(result.videoIds) ? result.videoIds : [result.videoId],
        title: result.title,
        artist: result.channel || "YouTube",
        artwork: result.artwork,
        duration: result.duration,
        durationText: result.durationText,
        source: "youtube",
      }, index));
      setAddSongStatus(state.addSongResults.length ? "" : "No songs found. Try another search.");
      renderAddSongResults();
    } catch (error) {
      if (requestId !== state.addSongRequestId) return;
      state.addSongResults = [];
      setAddSongStatus(error.message || "Search failed. Try again.");
      renderAddSongResults();
    } finally {
      if (requestId === state.addSongRequestId) {
        state.addSongLoading = false;
        els.addSongSubmit.disabled = false;
        syncAddSongEmpty();
      }
    }
  }

  function addSongResultToPlaylist(index) {
    const result = state.addSongResults[index];
    const playlist = addSongTargetPlaylist();
    if (!result || !playlist) return;
    const identity = trackIdentity(result);
    const duplicate = (playlist.tracks || []).some((track) => {
      if (track.key === result.key) return true;
      if (result.videoId && track.videoId === result.videoId) return true;
      return Boolean(identity && trackIdentity(track) === identity);
    });
    if (duplicate) {
      toast("That song is already in this playlist.");
      renderAddSongResults();
      return;
    }
    const usedKeys = new Set((playlist.tracks || []).map((track) => track.key));
    let key = result.key || `yt-${result.videoId || Date.now()}`;
    if (usedKeys.has(key)) {
      let suffix = 2;
      while (usedKeys.has(`${key}-${suffix}`)) suffix += 1;
      key = `${key}-${suffix}`;
    }
    const added = normalizeTrack({
      key,
      videoId: result.videoId,
      videoIds: result.videoIds,
      title: result.title,
      artist: result.artist,
      artwork: result.artwork,
      duration: result.duration,
      source: "youtube",
    }, playlist.tracks.length);
    playlist.tracks.push(added);
    playlist.updatedAt = Date.now();
    if (state.activePlaylist?.id === playlist.id) {
      state.activePlaylist = playlist;
      if (state.mode === "playlist" && !state.shuffle && !state.currentTrack) {
        state.queue = playlist.tracks.slice();
        state.index = -1;
      }
      renderPlaylist();
      renderQueue();
      updateTrackRows();
    }
    persistSaved();
    renderSaved();
    renderAddSongResults();
    toast(`Added “${added.title}” to “${playlist.name}”.`);
  }

  function removeSavedPlaylist(id) {
    const playlist = state.saved.find((item) => item.id === id);
    const wasActive = state.activePlaylist?.id === id;
    state.saved = state.saved.filter((item) => item.id !== id);
    if (wasActive) {
      const next = state.saved[0] || null;
      state.activePlaylist = next;
      if (next) {
        state.lastPlaylistId = next.id;
        safeWrite(STORAGE.last, next.id);
        if (state.mode === "playlist" && !state.currentTrack) {
          state.queue = next.tracks.slice();
          state.index = -1;
        }
      } else {
        state.lastPlaylistId = null;
        safeWrite(STORAGE.last, null);
        if (state.mode === "playlist") {
          state.queue = [];
          state.index = -1;
          state.currentTrack = null;
          state.playing = false;
          state.buffering = false;
          renderPlayer();
          renderQueue();
        }
      }
      renderPlaylist();
      updateTrackRows();
      if (state.addSongTargetId === id) {
        state.addSongTargetId = next?.id || null;
        if (state.addSongLayer && !state.addSongLayer.hidden) closeSheet(els.addSongLayer);
      }
    } else if (state.lastPlaylistId === id) {
      state.lastPlaylistId = state.activePlaylist?.id || null;
      safeWrite(STORAGE.last, state.lastPlaylistId);
    }
    persistSaved();
    renderSaved();
    if (playlist) toast(`Removed “${playlist.name}”.`);
  }

  function shuffleArray(items) {
    const result = items.slice();
    for (let index = result.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [result[index], result[swap]] = [result[swap], result[index]];
    }
    return result;
  }

  function normalizeMatchText(value) {
    return String(value || "").toLowerCase().replace(/\s+/g, " ").trim();
  }

  function trackIdentity(track) {
    const spotifyId = String(track?.spotifyId || "").trim();
    if (spotifyId) return `spotify:${spotifyId}`;
    const title = normalizeMatchText(track?.title);
    if (!title) return "";
    return `text:${title}|${normalizeMatchText(track?.artist)}`;
  }

  // Merge every playlist in the Library into one deduplicated track list.
  // The source track objects are kept so strict matching, cached video IDs and
  // artwork updates continue to flow through the existing playback pipeline.
  function collectCombinedTracks() {
    const seenTracks = new Set();
    const usedKeys = new Set();
    const tracks = [];
    const sources = new Map();
    const covers = new Map();
    for (const playlist of state.saved) {
      const playlistName = playlist.name || "Playlist";
      for (const source of playlist.tracks || []) {
        const identity = trackIdentity(source);
        if (!identity || seenTracks.has(identity)) continue;
        seenTracks.add(identity);
        let track = source;
        let key = String(track?.key || "");
        if (!key || usedKeys.has(key)) {
          // Two unidentified tracks can share a generated key; keep them both
          // playable by giving the combined copy a unique key.
          key = `combined-${tracks.length}-${identity}`;
          track = { ...source, key };
        }
        usedKeys.add(key);
        tracks.push(track);
        sources.set(key, playlistName);
        covers.set(key, playlist.cover || null);
      }
    }
    return { tracks, sources, covers };
  }

  function updateShuffleAllButton() {
    if (!els.shuffleAll) return;
    const count = collectCombinedTracks().tracks.length;
    els.shuffleAll.hidden = state.saved.length < 2 || count === 0;
    els.shuffleAllCount.textContent = `(${count} ${count === 1 ? "song" : "songs"})`;
  }

  function restoreLastPlaylist() {
    const lastId = state.lastPlaylistId;
    const playlist = (lastId && state.saved.find((item) => item.id === lastId))
      || state.saved[0]
      || null;
    if (!playlist) {
      state.activePlaylist = null;
      return;
    }
    state.activePlaylist = playlist;
    state.lastPlaylistId = playlist.id;
    safeWrite(STORAGE.last, playlist.id);
    state.mode = "playlist";
    state.queue = playlist.tracks.slice();
    state.index = -1;
    state.currentTrack = null;
    renderPlaylist();
    renderPlayer();
    renderQueue();
  }

  function updateTrackArtworkInMemory(map) {
    const apply = (track) => {
      if (!track?.spotifyId) return;
      const artwork = map[track.spotifyId];
      if (artwork && !track.artwork) track.artwork = artwork;
    };
    state.activePlaylist?.tracks?.forEach(apply);
    state.queue.forEach(apply);
    state.searchResults.forEach(apply);
    state.saved.forEach((playlist) => playlist.tracks.forEach(apply));
    if (state.currentTrack) apply(state.currentTrack);
  }

  function applyArtwork(map) {
    if (!map || typeof map !== "object") return;
    updateTrackArtworkInMemory(map);
    $$("img[data-spotify-id]").forEach((image) => {
      const id = image.dataset.spotifyId;
      const artwork = map[id];
      if (!artwork) return;
      image.dataset.needsArt = "false";
      image.src = artwork;
    });
    if (state.currentTrack?.artwork) {
      setImage(els.miniArt, currentCover());
      setImage(els.nowArt, currentCover());
      updateMediaSessionMetadata();
    }
    schedulePersist();
  }

  async function flushArtworkQueue() {
    state.artTimer = null;
    if (!state.artQueue.size) return;
    const ids = Array.from(state.artQueue).slice(0, 16);
    ids.forEach((id) => {
      state.artQueue.delete(id);
      state.artRequested.add(id);
    });
    try {
      const data = await apiJSON(`/track-art?ids=${encodeURIComponent(ids.join(","))}`, {}, 12000);
      applyArtwork(data.artwork || {});
    } catch {
      // Artwork is an enhancement; never interrupt playback for it.
    }
    if (state.artQueue.size) {
      window.clearTimeout(state.artTimer);
      state.artTimer = window.setTimeout(flushArtworkQueue, 100);
    }
  }

  function queueArtwork(spotifyId) {
    if (!spotifyId || state.artRequested.has(spotifyId) || state.artQueue.has(spotifyId)) return;
    state.artQueue.add(spotifyId);
    window.clearTimeout(state.artTimer);
    state.artTimer = window.setTimeout(flushArtworkQueue, 70);
  }

  const artObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (!entry.isIntersecting) return;
      const image = entry.target;
      const id = image.dataset.spotifyId;
      artObserver.unobserve(image);
      if (id) queueArtwork(id);
    });
  }, { rootMargin: "280px 0px" });

  function observeArtwork() {
    artObserver.disconnect();
    $$('img[data-needs-art="true"]').forEach((image) => artObserver.observe(image));
  }

  function ensureCurrentArtwork() {
    if (state.currentTrack?.spotifyId && !state.currentTrack.artwork) {
      queueArtwork(state.currentTrack.spotifyId);
    }
  }

  function ensureYouTubeApi() {
    if (window.YT?.Player) return Promise.resolve(window.YT);
    if (state.ytApiPromise) return state.ytApiPromise;
    state.ytApiPromise = new Promise((resolve, reject) => {
      let settled = false;
      const fail = (message) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        state.ytApiPromise = null;
        const error = new Error(message);
        error.youtubePlayer = true;
        reject(error);
      };
      const timeout = window.setTimeout(
        () => fail("The YouTube player could not load. Check your connection."),
        15000,
      );
      window.onYouTubeIframeAPIReady = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timeout);
        resolve(window.YT);
      };
      let script = document.getElementById("youtube-iframe-api");
      if (!script) {
        script = document.createElement("script");
        script.id = "youtube-iframe-api";
        script.src = "https://www.youtube.com/iframe_api";
        script.async = true;
        script.addEventListener("error", () => fail("The YouTube player could not load. Check your connection."));
        document.head.appendChild(script);
      }
    });
    return state.ytApiPromise;
  }

  function ensurePlayer() {
    if (state.ytReady && state.player) return Promise.resolve(state.player);
    if (state.playerPromise) return state.playerPromise;
    state.playerPromise = new Promise(async (resolve, reject) => {
      try {
        await ensureYouTubeApi();
      } catch (error) {
        state.playerPromise = null;
        reject(error);
        return;
      }
      let settled = false;
      const timeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        state.playerPromise = null;
        const error = new Error("The YouTube player did not become ready.");
        error.youtubePlayer = true;
        reject(error);
      }, 12000);
      try {
        state.player = new window.YT.Player("yt-player", {
          width: "320",
          height: "180",
          playerVars: {
            autoplay: 0,
            controls: 0,
            disablekb: 1,
            enablejsapi: 1,
            fs: 0,
            playsinline: 1,
            modestbranding: 1,
            rel: 0,
            iv_load_policy: 3,
            origin: window.location.origin,
          },
          events: {
            onReady: (event) => {
              if (settled) return;
              settled = true;
              window.clearTimeout(timeout);
              state.ytReady = true;
              state.player = event.target;
              try { state.player.setVolume(100); } catch { /* no-op */ }
              resolve(state.player);
            },
            onStateChange: handleYouTubeState,
            onError: handleYouTubeError,
          },
        });
      } catch (error) {
        window.clearTimeout(timeout);
        state.playerPromise = null;
        error.youtubePlayer = true;
        reject(error);
      }
    });
    state.playerPromise = state.playerPromise.catch((error) => {
      state.playerPromise = null;
      throw error;
    });
    return state.playerPromise;
  }

  function handleYouTubeState(event) {
    if (!state.currentTrack) return;
    const playerState = event.data;
    const YTState = window.YT?.PlayerState || {};
    if (playerState === YTState.PLAYING) {
      window.clearTimeout(state.startGuard);
      state.playing = true;
      state.buffering = false;
      state.failures = 0;
      state.endedPending = false;
      try {
        const duration = state.player.getDuration();
        if (duration > 0) state.duration = duration;
        state.currentTime = state.player.getCurrentTime() || 0;
      } catch { /* no-op */ }
      renderPlayer();
      updateTrackRows();
      startTicker();
      updateMediaSessionState("playing");
      syncMediaSessionHandlers();
      updateMediaPosition();
      prefetchNext();
      ensureCurrentArtwork();
      if (state.mode === "search") maybeQueueRelated();
    } else if (playerState === YTState.PAUSED) {
      window.clearTimeout(state.startGuard);
      state.playing = false;
      state.buffering = false;
      updateCurrentPosition();
      stopTicker();
      renderPlayer();
      updateTrackRows();
      updateMediaSessionState("paused");
    } else if (playerState === YTState.BUFFERING) {
      state.buffering = true;
      renderPlayer();
    } else if (playerState === YTState.ENDED) {
      window.clearTimeout(state.startGuard);
      state.playing = false;
      state.buffering = false;
      stopTicker();
      renderPlayer();
      updateTrackRows();
      updateMediaSessionState("none");
      handleTrackEnded();
    }
  }

  function handleYouTubeError(event) {
    if (!state.currentTrack) return;
    const now = Date.now();
    // Ignore duplicate callbacks for a load we already handled and any stale
    // callback belonging to the load we just abandoned for a fallback.
    if (state.errorHandledFor === state.loadAttempt) return;
    if (now - state.lastErrorAt < ERROR_BURST_MS) return;
    state.errorHandledFor = state.loadAttempt;
    state.lastErrorAt = now;
    const code = Number(event?.data);
    window.clearTimeout(state.startGuard);
    state.playing = false;
    state.buffering = false;
    stopTicker();
    console.warn("YouTube player error", code);
    // 101/150 mean this particular upload refuses embedding. Try the next
    // candidate for the same song before giving up on the track.
    if (FAILOVER_ERROR_CODES.has(code) && retryNextCandidate()) {
      return;
    }
    renderPlayer();
    updateTrackRows();
    handlePlaybackFailure("This track can’t be played here. Moving on.");
  }

  function trackCandidates(track) {
    const ids = [];
    const add = (value) => {
      const id = typeof value === "string" ? value.trim() : "";
      if (id && !ids.includes(id)) ids.push(id);
    };
    if (Array.isArray(track?.videoIds)) track.videoIds.forEach(add);
    add(track?.videoId);
    return ids.slice(0, MAX_TRACK_CANDIDATES);
  }

  function startVideoLoad(videoId) {
    if (!state.player || !state.ytReady || !videoId) return false;
    window.clearTimeout(state.startGuard);
    state.loadAttempt += 1;
    state.loadedVideoId = videoId;
    state.currentTime = 0;
    state.playing = false;
    state.buffering = true;
    renderPlayer();
    updateTrackRows();
    try {
      state.player.loadVideoById({ videoId, startSeconds: 0 });
    } catch {
      state.buffering = false;
      renderPlayer();
      return false;
    }
    const requestId = state.currentRequest;
    state.startGuard = window.setTimeout(() => {
      if (requestId !== state.currentRequest || state.loadedVideoId !== videoId || state.playing) return;
      let playerState = null;
      try { playerState = state.player.getPlayerState(); } catch { /* no-op */ }
      if (playerState === window.YT?.PlayerState?.PLAYING || playerState === window.YT?.PlayerState?.BUFFERING) return;
      state.buffering = false;
      renderPlayer();
      toast("Tap play to start playback.");
    }, 6500);
    return true;
  }

  function retryNextCandidate() {
    const track = state.currentTrack;
    if (!track || !state.player || !state.ytReady) return false;
    const candidates = trackCandidates(track);
    if (candidates.length < 2) return false;
    const failed = state.failedVideoIds;
    if (state.loadedVideoId) failed.add(state.loadedVideoId);
    // Retry guard: each upload of the song is tried at most once per play and
    // the number of fallbacks is capped by the candidate list length, so a
    // song whose candidates all fail falls through to the normal skip.
    if (state.candidateAttempts >= candidates.length - 1) return false;
    const currentIndex = candidates.indexOf(state.loadedVideoId);
    let nextId = null;
    if (currentIndex >= 0) {
      for (let step = 1; step < candidates.length; step += 1) {
        const candidate = candidates[(currentIndex + step) % candidates.length];
        if (!failed.has(candidate)) {
          nextId = candidate;
          break;
        }
      }
    } else {
      nextId = candidates.find((candidate) => !failed.has(candidate)) || null;
    }
    if (!nextId) return false;
    state.candidateAttempts += 1;
    track.videoIds = candidates;
    track.videoId = nextId;
    schedulePersist();
    const meta = state.videoMeta.get(nextId);
    if (meta) {
      const durationLabel = meta.durationText || formatTime(meta.duration || 0);
      console.info(
        `Retrying “${track.title}” with "${meta.title}" | duration: ${durationLabel} (${meta.duration}s) | videoId: ${nextId}`,
      );
    } else {
      console.info(`Retrying “${track.title}” with another YouTube upload.`);
    }
    return startVideoLoad(nextId);
  }

  function searchCacheKey(track) {
    return [
      String(track?.title || "").trim(),
      String(track?.artist || "").trim(),
      trackDurationSeconds(track),
    ].join("|");
  }

  function rememberSearchCache(key, entry) {
    searchCache.set(key, entry);
    while (searchCache.size > MAX_SEARCH_CACHE) {
      const oldest = searchCache.keys().next().value;
      if (oldest === undefined || oldest === key) break;
      searchCache.delete(oldest);
    }
  }

  // Resolve the ranked YouTube candidates once per song and keep them in
  // memory so upcoming skips can reuse them without another /search request.
  function fetchTrackCandidates(track) {
    const cacheKey = searchCacheKey(track);
    const cached = searchCache.get(cacheKey);
    if (cached) return Promise.resolve(cached);
    if (searchCacheInflight.has(cacheKey)) return searchCacheInflight.get(cacheKey);
    const query = [track.title, track.artist].filter(Boolean).join(" ");
    const seconds = trackDurationSeconds(track);
    const params = new URLSearchParams({
      q: query,
      limit: String(MAX_TRACK_CANDIDATES),
      resolve: "1",
      title: track.title || "",
      artist: track.artist || "",
    });
    if (seconds > 0) params.set("duration", String(seconds));
    const promise = apiJSON(`/search?${params.toString()}`, {}, 20000).then((data) => {
      const candidates = [];
      const metaById = new Map();
      const add = (value) => {
        const id = typeof value === "string" ? value.trim() : "";
        if (id && !candidates.includes(id)) candidates.push(id);
      };
      if (Array.isArray(data.results)) {
        data.results.forEach((result) => {
          if (result?.videoId) {
            metaById.set(result.videoId, result);
            state.videoMeta.set(result.videoId, result);
          }
        });
      }
      if (Array.isArray(data.videoIds)) data.videoIds.forEach(add);
      if (Array.isArray(data.results)) {
        data.results.forEach((result) => {
          if (Array.isArray(result?.videoIds)) result.videoIds.forEach(add);
          add(result?.videoId);
        });
      }
      add(data.videoId);
      add(data.bestVideoId);
      if (!candidates.length) throw new Error("No exact match was found for this song.");
      const entry = {
        candidates: candidates.slice(0, MAX_TRACK_CANDIDATES),
        metaById,
        fallback: Array.isArray(data.results) ? data.results[0] : null,
        fetchedAt: Date.now(),
      };
      rememberSearchCache(cacheKey, entry);
      return entry;
    }).finally(() => {
      searchCacheInflight.delete(cacheKey);
    });
    searchCacheInflight.set(cacheKey, promise);
    return promise;
  }

  function resolveVideoId(track) {
    if (!track) return Promise.reject(new Error("No track selected."));
    if (track.videoId) {
      track.videoIds = trackCandidates(track);
      return Promise.resolve(track.videoId);
    }
    if (state.resolvePromises.has(track.key)) return state.resolvePromises.get(track.key);
    const seconds = trackDurationSeconds(track);
    const promise = fetchTrackCandidates(track).then(({ candidates, metaById, fallback }) => {
      track.videoIds = candidates.slice(0, MAX_TRACK_CANDIDATES);
      track.videoId = track.videoIds[0];
      const matched = metaById.get(track.videoId) || fallback || {};
      if (matched.videoId) state.videoMeta.set(matched.videoId, matched);
      const matchedSeconds = Number(matched.duration) || seconds;
      const durationLabel = matched.durationText || formatTime(matchedSeconds);
      console.info(
        `[VIKAS] Matched YouTube video: "${matched.title || track.title}" | duration: ${durationLabel} (${matchedSeconds}s) | videoId: ${track.videoId}`,
      );
      schedulePersist();
      return track.videoId;
    }).finally(() => {
      state.resolvePromises.delete(track.key);
    });
    state.resolvePromises.set(track.key, promise);
    return promise;
  }

  // Silently resolve the next few tracks (manual queue first, then the main
  // queue, normal or shuffled) so skipping reuses in-memory candidates.
  function prefetchNext() {
    const mainUpcoming = state.index >= 0 ? state.queue.slice(state.index + 1) : state.queue.slice();
    const upcoming = [];
    const seen = new Set();
    for (const next of [...state.upNextQueue, ...mainUpcoming]) {
      if (!next) continue;
      const identity = next.key || next.videoId || `${next.title}|${next.artist}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      upcoming.push(next);
      if (upcoming.length >= PREFETCH_AHEAD) break;
    }
    if (!upcoming.length) {
      if (state.mode === "search") maybeQueueRelated();
      return;
    }
    for (const next of upcoming) {
      if (!next.videoId) {
        resolveVideoId(next).catch(() => {
          // A failed prefetch is retried when the track actually starts.
        });
      }
      if (next.spotifyId && !next.artwork) queueArtwork(next.spotifyId);
      const preview = next.artwork || (state.mode === "combined"
        ? state.combinedCovers.get(next.key)
        : state.activePlaylist?.cover);
      if (preview) {
        const image = new Image();
        image.src = preview;
      }
    }
  }

  function maybeQueueRelated({ force = false } = {}) {
    if (state.mode !== "search" || !state.currentTrack) return Promise.resolve(false);
    if (state.relatedLoading) {
      // Join the in-flight request so a track that just ended can still
      // auto-advance as soon as the pending related batch arrives.
      return state.relatedPromise || Promise.resolve(false);
    }
    const upcoming = state.queue.length - state.index - 1 + state.upNextQueue.length;
    if (!force && upcoming >= 3) return Promise.resolve(true);
    state.relatedLoading = true;
    const requestId = ++state.relatedRequestId;
    const seedKey = state.currentTrack.key;
    const seedTitle = state.currentTrack.title;
    const seedArtist = state.currentTrack.artist;
    const relatedSources = [...state.queue, ...state.upNextQueue];
    const excludes = relatedSources
      .map((track) => track.videoId)
      .filter(Boolean)
      .slice(-24);
    const promise = (async () => {
      try {
        const params = new URLSearchParams({
          artist: seedArtist || "",
          title: seedTitle || "",
          exclude: excludes.join(","),
        });
        const data = await apiJSON(`/related?${params.toString()}`, {}, 25000);
        if (requestId !== state.relatedRequestId || state.mode !== "search" || state.currentTrack?.key !== seedKey) {
          return false;
        }
        const existingVideoIds = new Set(relatedSources.map((track) => track.videoId).filter(Boolean));
        const existingTitles = new Set(relatedSources.map((track) => track.title.toLowerCase()));
        const additions = [];
        for (const result of data.results || []) {
          if (!result.videoId || existingVideoIds.has(result.videoId)) continue;
          const titleKey = String(result.title || "").toLowerCase();
          if (existingTitles.has(titleKey)) continue;
          existingVideoIds.add(result.videoId);
          existingTitles.add(titleKey);
          additions.push(normalizeTrack({
            key: `yt-${result.videoId}`,
            videoId: result.videoId,
            videoIds: Array.isArray(result.videoIds) ? result.videoIds : [result.videoId],
            title: result.title,
            artist: result.artist || result.channel || "YouTube",
            artwork: result.artwork,
            duration: result.duration,
            durationText: result.durationText,
            source: "youtube",
          }, state.queue.length));
          if (additions.length >= 8) break;
        }
        if (additions.length) {
          state.queue.push(...additions);
          state.relatedFor = seedKey;
          renderQueue();
          prefetchNext();
          if (state.endedPending) {
            state.endedPending = false;
            if (!playNextQueuedTrack()) playQueueIndex(state.index + 1);
          }
          return true;
        }
        if (state.endedPending) {
          state.endedPending = false;
          if (!playNextQueuedTrack()) {
            toast("No more related tracks were found.", "error");
            renderPlayer();
          }
        }
        return false;
      } catch (error) {
        if (requestId === state.relatedRequestId && state.endedPending) {
          state.endedPending = false;
          if (!playNextQueuedTrack()) {
            toast(error.message || "Related tracks could not be loaded.", "error");
          }
          renderPlayer();
        }
        return false;
      } finally {
        if (requestId === state.relatedRequestId) {
          state.relatedLoading = false;
          if (state.relatedPromise === promise) state.relatedPromise = null;
        }
      }
    })();
    state.relatedPromise = promise;
    return promise;
  }

  async function playTrackNow(track, { fromQueue = false } = {}) {
    if (!track) {
      state.playing = false;
      state.buffering = false;
      renderPlayer();
      return;
    }
    window.clearTimeout(state.startGuard);
    const requestId = ++state.currentRequest;
    state.queuedCurrent = fromQueue;
    state.currentTrack = track;
    state.playing = false;
    state.buffering = true;
    state.currentTime = 0;
    state.endedPending = false;
    state.loadedVideoId = null;
    state.failedVideoIds = new Set();
    state.candidateAttempts = 0;
    state.errorHandledFor = -1;
    state.duration = track.duration ? (track.duration > 10000 ? track.duration / 1000 : track.duration) : 0;
    renderPlayer();
    renderQueue();
    updateTrackRows();
    ensureCurrentArtwork();
    // Re-register Media Session handlers on every track start so lock-screen
    // and Bluetooth controls always target the current queue entry.
    syncMediaSessionHandlers();
    try {
      const [videoId] = await Promise.all([resolveVideoId(track), ensurePlayer()]);
      if (requestId !== state.currentRequest) return;
      track.videoIds = trackCandidates(track);
      startVideoLoad(videoId);
      prefetchNext();
      if (state.mode === "search") maybeQueueRelated();
      updateMediaSessionMetadata();
    } catch (error) {
      if (requestId !== state.currentRequest) return;
      state.buffering = false;
      state.playing = false;
      renderPlayer();
      updateTrackRows();
      if (error.youtubePlayer) {
        toast(error.message || "The YouTube player could not load.", "error");
        return;
      }
      handlePlaybackFailure(error.message || "This track could not be resolved.");
    }
  }

  async function playQueueIndex(index) {
    const track = state.queue[index];
    if (!track) {
      state.playing = false;
      state.buffering = false;
      renderPlayer();
      return;
    }
    state.index = index;
    return playTrackNow(track, { fromQueue: false });
  }

  // Manual queue entries are FIFO and always play before the main context
  // continues. state.index stays on the context track so playback resumes
  // from the right place once the manual queue is empty.
  function playNextQueuedTrack() {
    if (!state.upNextQueue.length) return false;
    const next = state.upNextQueue.shift();
    renderQueue();
    playTrackNow(next, { fromQueue: true });
    return true;
  }

  function sameTrack(a, b) {
    if (!a || !b) return false;
    if (a.key && b.key && a.key === b.key) return true;
    const identity = trackIdentity(a);
    return Boolean(identity) && identity === trackIdentity(b);
  }

  function wrapSourceTracks() {
    if (state.mode === "playlist") {
      return state.activePlaylist?.tracks || [];
    }
    if (state.mode === "combined") {
      const combined = collectCombinedTracks();
      if (combined.tracks.length) {
        state.combinedSources = combined.sources;
        state.combinedCovers = combined.covers;
      }
      return combined.tracks.length ? combined.tracks : state.queue.slice();
    }
    return [];
  }

  // Playlist / combined queue end: never stop with "End of playlist". Jump to
  // a random other track, or reshuffle the remaining tracks when Shuffle is on.
  function playWrapAround() {
    if (state.mode !== "playlist" && state.mode !== "combined") return false;
    const source = wrapSourceTracks();
    if (!source.length) return false;
    const current = state.currentTrack;
    let others = source.filter((track) => !sameTrack(track, current));
    if (!others.length) others = source.slice(0, 1);
    if (state.shuffle) {
      state.queue = shuffleArray(others);
      state.index = -1;
      playQueueIndex(0);
      return true;
    }
    state.queue = source.slice();
    const candidates = [];
    state.queue.forEach((track, index) => {
      if (!sameTrack(track, current)) candidates.push(index);
    });
    if (!candidates.length) candidates.push(0);
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    playQueueIndex(pick);
    return true;
  }

  function togglePlayback() {
    if (!state.currentTrack) {
      if (state.activePlaylist?.tracks?.length) {
        startPlaylistFromStart();
      } else if (state.queue.length) {
        playQueueIndex(0);
      } else {
        toast("Load a playlist or search for a song.");
        switchView("home");
      }
      return;
    }
    if (!state.ytReady || !state.player) {
      if (state.queuedCurrent && state.currentTrack) {
        playTrackNow(state.currentTrack, { fromQueue: true });
      } else {
        playQueueIndex(Math.max(0, state.index));
      }
      return;
    }
    let playerState = null;
    try { playerState = state.player.getPlayerState(); } catch { /* no-op */ }
    const YTState = window.YT?.PlayerState || {};
    if (playerState === YTState.PLAYING || playerState === YTState.BUFFERING) {
      state.player.pauseVideo();
    } else {
      if (playerState === YTState.ENDED) {
        state.currentTime = 0;
        state.player.seekTo(0, true);
      }
      state.buffering = true;
      renderPlayer();
      syncMediaSessionHandlers();
      state.player.playVideo();
      updateMediaSessionState("playing");
      updateMediaPosition();
    }
  }

  function restartCurrentTrack() {
    state.currentTime = 0;
    try {
      state.player.seekTo(0, true);
      state.player.playVideo();
    } catch { /* no-op */ }
    updateTimeUI();
    updateMediaPosition();
    updateMediaSessionState("playing");
  }

  function nextTrack() {
    if (!state.currentTrack) {
      if (state.activePlaylist?.tracks?.length) startPlaylistFromStart();
      return;
    }
    if (playNextQueuedTrack()) return;
    if (state.index < state.queue.length - 1) {
      playQueueIndex(state.index + 1);
      return;
    }
    if (state.mode === "search") {
      state.endedPending = true;
      maybeQueueRelated({ force: true });
      return;
    }
    playWrapAround();
  }

  function previousTrack() {
    if (!state.currentTrack) return;
    let time = 0;
    try { time = state.player?.getCurrentTime?.() || 0; } catch { /* no-op */ }
    // Bluetooth / lock-screen previous is smart: after 3 seconds restart the
    // current song, otherwise step back to the previous queue track.
    if (time > 3) {
      restartCurrentTrack();
      return;
    }
    if (state.queuedCurrent) {
      if (state.index >= 0 && state.queue[state.index]) {
        playQueueIndex(state.index);
      } else {
        restartCurrentTrack();
      }
      return;
    }
    if (state.index <= 0) {
      restartCurrentTrack();
      return;
    }
    playQueueIndex(state.index - 1);
  }

  async function handleTrackEnded() {
    const endedKey = state.currentTrack?.key;
    if (playNextQueuedTrack()) return;
    if (state.index < state.queue.length - 1) {
      playQueueIndex(state.index + 1);
      return;
    }
    if (state.mode === "search") {
      state.endedPending = true;
      await maybeQueueRelated({ force: true });
      if (state.currentTrack?.key === endedKey && state.endedPending) {
        state.endedPending = false;
        toast("The related stream has ended.", "error");
      }
      return;
    }
    if (playWrapAround()) return;
    state.playing = false;
    state.buffering = false;
    state.currentTime = state.duration || 0;
    renderPlayer();
    updateTrackRows();
    updateTimeUI();
  }

  function handlePlaybackFailure(message) {
    state.failures += 1;
    state.playing = false;
    state.buffering = false;
    stopTicker();
    renderPlayer();
    updateTrackRows();
    if (state.failures > 6) {
      toast("Playback stopped. YouTube is not responding.", "error");
      return;
    }
    toast(message || "Playback failed. Moving to the next track.", "error");
    const failedKey = state.currentTrack?.key;
    window.setTimeout(() => {
      if (state.currentTrack?.key !== failedKey) return;
      if (playNextQueuedTrack()) return;
      if (state.mode === "playlist" || state.mode === "combined") {
        if (state.index < state.queue.length - 1) {
          playQueueIndex(state.index + 1);
        } else if (!playWrapAround()) {
          state.currentTime = state.duration || 0;
          updateTimeUI();
        }
      } else if (state.mode === "search") {
        if (state.index < state.queue.length - 1) {
          playQueueIndex(state.index + 1);
        } else {
          state.endedPending = true;
          maybeQueueRelated({ force: true });
        }
      }
    }, 700);
  }

  function startTicker() {
    stopTicker();
    state.tickTimer = window.setInterval(() => {
      if (state.userSeeking) return;
      updateCurrentPosition();
    }, 500);
  }

  function stopTicker() {
    if (state.tickTimer) {
      window.clearInterval(state.tickTimer);
      state.tickTimer = null;
    }
  }

  function updateCurrentPosition() {
    if (!state.player || !state.ytReady) return;
    try {
      const time = state.player.getCurrentTime();
      const duration = state.player.getDuration();
      if (Number.isFinite(time)) state.currentTime = Math.max(0, time);
      if (Number.isFinite(duration) && duration > 0) state.duration = duration;
      if (state.playing) updateMediaSessionState("playing");
      updateTimeUI();
      updateMediaPosition();
    } catch {
      // The iframe can briefly be unavailable during transitions.
    }
  }

  function seekTo(value) {
    if (!state.player || !state.ytReady) return;
    const duration = state.duration || 0;
    const target = Math.max(0, Math.min(Number(value) || 0, duration || Number(value) || 0));
    state.currentTime = target;
    updateTimeUI();
    try {
      state.player.seekTo(target, true);
      updateMediaPosition();
    } catch {
      // Ignore transient iframe errors.
    }
  }

  function toggleShuffle() {
    state.shuffle = !state.shuffle;
    if (state.mode === "playlist" && state.activePlaylist?.tracks?.length) {
      const playlistTracks = state.activePlaylist.tracks;
      // When a manually queued song is playing, state.index still points at
      // the main-context track; shuffle around that context, not the queued
      // entry, so the main queue resumes in the right place.
      const contextTrack = state.queuedCurrent ? state.queue[state.index] : state.currentTrack;
      const contextKey = contextTrack?.key || null;
      const playlistContext = contextKey
        ? playlistTracks.find((track) => track.key === contextKey)
        : null;
      if (state.shuffle) {
        // Fresh Fisher-Yates shuffle across ALL loaded playlist tracks: keep
        // the current song first, then every other track exactly once.
        if (playlistContext) {
          state.queue = [playlistContext, ...shuffleArray(playlistTracks.filter((track) => track.key !== playlistContext.key))];
          state.index = 0;
        } else if (contextTrack && !state.queuedCurrent) {
          state.queue = [contextTrack, ...shuffleArray(playlistTracks)];
          state.index = 0;
        } else {
          state.queue = shuffleArray(playlistTracks);
          state.index = -1;
        }
      } else {
        state.queue = playlistTracks.slice();
        if (contextKey) {
          const restoredIndex = state.queue.findIndex((track) => track.key === contextKey);
          state.index = restoredIndex;
          if (restoredIndex < 0 && !state.queuedCurrent) state.currentTrack = null;
        } else {
          state.index = -1;
        }
      }
    } else if (state.mode === "combined" && state.currentTrack) {
      const played = state.queue.slice(0, state.index + 1);
      const upcoming = state.shuffle ? shuffleArray(state.queue.slice(state.index + 1)) : state.queue.slice(state.index + 1);
      state.queue = [...played, ...upcoming];
    } else if (state.mode === "search" && state.currentTrack) {
      const played = state.queue.slice(0, state.index + 1);
      const upcoming = state.shuffle ? shuffleArray(state.queue.slice(state.index + 1)) : state.queue.slice(state.index + 1);
      state.queue = [...played, ...upcoming];
    }
    persistPrefs();
    updateShuffleUI();
    renderQueue();
    updateTrackRows();
    if (state.currentTrack) prefetchNext();
  }

  function playPlaylistTrack(key) {
    const playlist = state.activePlaylist;
    if (!playlist) return;
    const track = playlist.tracks.find((item) => item.key === key);
    if (!track) return;
    if (state.player && state.ytReady && state.mode !== "playlist") {
      try { state.player.stopVideo(); } catch { /* no-op */ }
    }
    // Strict Playlist Mode: cancel any pending Search-mode related request so
    // playlist playback can never be extended with radio tracks.
    state.mode = "playlist";
    state.relatedRequestId += 1;
    state.relatedLoading = false;
    state.relatedPromise = null;
    state.relatedFor = null;
    state.endedPending = false;
    state.failures = 0;
    if (state.shuffle) {
      // Fisher-Yates over every other playlist track: the clicked song plays
      // first and nothing repeats until the whole playlist has played.
      const others = shuffleArray(playlist.tracks.filter((item) => item.key !== key));
      state.queue = [track, ...others];
      state.index = 0;
    } else {
      state.queue = playlist.tracks.slice();
      state.index = playlist.tracks.findIndex((item) => item.key === key);
    }
    playQueueIndex(Math.max(0, state.index));
  }

  function playQueueTrack(key) {
    const index = state.queue.findIndex((track) => track.key === key);
    if (index >= 0) playQueueIndex(index);
  }

  function updateMediaSessionMetadata() {
    if (!("mediaSession" in navigator) || !state.currentTrack) return;
    const artwork = currentCover();
    const album = state.mode === "search"
      ? "VIKAS related stream"
      : state.mode === "combined"
        ? "All Playlists"
        : (state.activePlaylist?.name || "VIKAS");
    const key = `${state.currentTrack.key}|${artwork}|${album}`;
    if (state.mediaSessionKey === key) return;
    state.mediaSessionKey = key;
    try {
      const artworkUrl = new URL(artwork, window.location.href).href;
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: state.currentTrack.title,
        artist: state.currentTrack.artist,
        album,
        artwork: [{ src: artworkUrl, sizes: "512x512", type: "image/jpeg" }],
      });
    } catch {
      // Media Session is optional.
    }
  }

  function updateMediaSessionState(status) {
    if (!("mediaSession" in navigator)) return;
    try { navigator.mediaSession.playbackState = status; } catch { /* no-op */ }
  }

  function updateMediaPosition() {
    if (!("mediaSession" in navigator) || !navigator.mediaSession.setPositionState) return;
    if (!state.currentTrack) return;
    const rawDuration = Number(state.duration);
    if (!Number.isFinite(rawDuration) || rawDuration <= 0) return;
    const duration = Math.max(0.001, rawDuration);
    const rawPosition = Number(state.currentTime);
    const position = Math.min(
      Math.max(0, Number.isFinite(rawPosition) ? rawPosition : 0),
      duration,
    );
    if (!Number.isFinite(position)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: 1,
        position,
      });
    } catch {
      // Some browsers reject position updates while idle.
    }
  }

  function syncMediaSessionHandlers() {
    if (!("mediaSession" in navigator)) return;
    state.mediaSessionReady = true;
    const handlers = {
      // Lock-screen / headset / Bluetooth controls drive the YouTube player
      // directly. Re-registering on every track start keeps iOS responsive.
      play: () => {
        if (!state.currentTrack) {
          togglePlayback();
          return;
        }
        syncMediaSessionHandlers();
        if (!state.player || !state.ytReady) {
          if (state.queuedCurrent && state.currentTrack) {
            playTrackNow(state.currentTrack, { fromQueue: true });
          } else {
            playQueueIndex(Math.max(0, state.index));
          }
          return;
        }
        try {
          const playerState = state.player.getPlayerState();
          const YTState = window.YT?.PlayerState || {};
          if (playerState === YTState.PLAYING || playerState === YTState.BUFFERING) {
            updateMediaSessionState("playing");
            updateMediaPosition();
            return;
          }
          if (playerState === YTState.ENDED) {
            state.currentTime = 0;
            state.player.seekTo(0, true);
          }
          state.buffering = true;
          renderPlayer();
          state.player.playVideo();
          updateMediaSessionState("playing");
          updateMediaPosition();
        } catch {
          togglePlayback();
        }
      },
      pause: () => {
        if (!state.player || !state.ytReady) return;
        try {
          state.player.pauseVideo();
          updateMediaSessionState("paused");
        } catch { /* no-op */ }
      },
      previoustrack: previousTrack,
      nexttrack: nextTrack,
      seekbackward: (details = {}) => seekTo(Math.max(0, (state.currentTime || 0) - (Number(details.seekOffset) || 10))),
      seekforward: (details = {}) => seekTo((state.currentTime || 0) + (Number(details.seekOffset) || 10)),
      seekto: (details = {}) => {
        if (!details || !Number.isFinite(details.seekTime)) return;
        seekTo(details.seekTime);
      },
    };
    Object.entries(handlers).forEach(([action, handler]) => {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* unsupported */ }
    });
  }

  function setupMediaSession() {
    syncMediaSessionHandlers();
  }

  function bindSeek(seek) {
    if (!seek) return;
    seek.addEventListener("input", () => {
      state.userSeeking = true;
      state.currentTime = Number(seek.value) || 0;
      updateTimeUI();
    });
    seek.addEventListener("change", () => {
      const value = Number(seek.value) || 0;
      state.userSeeking = false;
      seekTo(value);
    });
    seek.addEventListener("blur", () => {
      state.userSeeking = false;
      updateTimeUI();
    });
  }

  function openNowPlaying() {
    if (!state.currentTrack) return;
    renderPlayer();
    openSheet(els.nowLayer);
  }

  function updateAodTimeUI() {
    if (!els.aodProgressFill) return;
    const duration = Math.max(0, state.duration || 0);
    const current = duration > 0
      ? Math.min(Math.max(0, state.currentTime || 0), duration)
      : Math.max(0, state.currentTime || 0);
    const pct = duration > 0 ? (current / duration) * 100 : 0;
    els.aodProgressFill.style.width = `${pct}%`;
    els.aodCurrent.textContent = formatTime(current);
    els.aodRemaining.textContent = duration > 0 ? `-${formatTime(duration - current)}` : "-0:00";
  }

  function renderAod() {
    if (!els.aodOverlay) return;
    const track = state.currentTrack;
    if (track) {
      els.aodTitle.textContent = track.title;
      els.aodArtist.textContent = track.artist;
      setImage(els.aodArt, currentCover());
    } else {
      els.aodTitle.textContent = "Nothing playing";
      els.aodArtist.textContent = "VIKAS";
    }
    const playing = state.playing && !state.buffering;
    els.aodPlay.classList.toggle("is-playing", playing);
    els.aodPlay.classList.toggle("is-loading", state.buffering);
    els.aodPlay.setAttribute("aria-label", playing ? "Pause" : "Play");
    updateAodTimeUI();
  }

  async function requestWakeLock() {
    if (!state.aodActive || screenWakeLock || !("wakeLock" in navigator)) return;
    try {
      const lock = await navigator.wakeLock.request("screen");
      if (!state.aodActive) {
        try { await lock.release(); } catch { /* no-op */ }
        return;
      }
      screenWakeLock = lock;
      lock.addEventListener("release", () => {
        if (screenWakeLock === lock) screenWakeLock = null;
      });
    } catch {
      // iOS and some browsers do not support the Screen Wake Lock API.
      screenWakeLock = null;
    }
  }

  async function releaseWakeLock() {
    const lock = screenWakeLock;
    screenWakeLock = null;
    if (!lock) return;
    try { await lock.release(); } catch { /* no-op */ }
  }

  async function enterAodMode() {
    if (!state.currentTrack) {
      toast("Play a song first.");
      return;
    }
    if (state.aodActive) return;
    closeAllSheets();
    state.aodActive = true;
    document.body.classList.add("aod-open");
    // Keep every background control out of reach while the phone is pocketed.
    els.app.inert = true;
    els.app.setAttribute("aria-hidden", "true");
    els.aodToggle?.setAttribute("aria-pressed", "true");
    els.aodOverlay.hidden = false;
    renderAod();
    window.requestAnimationFrame(() => {
      els.aodOverlay.classList.add("is-open");
      try { els.aodExit.focus({ preventScroll: true }); } catch { /* no-op */ }
    });
    await requestWakeLock();
  }

  function exitAodMode() {
    if (!state.aodActive) return;
    state.aodActive = false;
    els.aodOverlay.classList.remove("is-open");
    els.aodToggle?.setAttribute("aria-pressed", "false");
    document.body.classList.remove("aod-open");
    els.app.inert = false;
    els.app.setAttribute("aria-hidden", "false");
    window.setTimeout(() => {
      if (!state.aodActive) els.aodOverlay.hidden = true;
    }, 180);
    releaseWakeLock();
  }

  function toggleAodMode() {
    if (state.aodActive) exitAodMode();
    else enterAodMode();
  }

  function openQueue() {
    renderQueue();
    openSheet(els.queueLayer);
  }

  function promptInstall() {
    if (state.installPrompt) {
      const prompt = state.installPrompt;
      state.installPrompt = null;
      updateInstallButtons();
      prompt.prompt().catch(() => {});
      prompt.userChoice.finally(() => {
        updateInstallButtons();
      }).catch(() => {});
      return;
    }
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    if (isIOS) {
      toast("Tap Share, then “Add to Home Screen.”");
    } else {
      toast("Use your browser menu to install VIKAS.");
    }
  }

  function isStandalone() {
    return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  }

  function updateInstallButtons() {
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const canPrompt = Boolean(state.installPrompt);
    const showIOSHint = isIOS && !isStandalone();
    els.installTop.hidden = !canPrompt;
    els.installApp.hidden = !(canPrompt || showIOSHint);
  }

  function startSplash() {
    if (state.started) return;
    state.started = true;
    const audio = els.startupAudio;
    if (audio) {
      try {
        audio.volume = 0.7;
        audio.currentTime = 0;
        const playPromise = audio.play();
        if (playPromise?.catch) playPromise.catch(() => {});
      } catch {
        // The splash still closes when audio is unavailable.
      }
    }
    document.body.classList.add("is-started");
    document.body.classList.remove("splash-open");
    els.app.removeAttribute("inert");
    els.app.setAttribute("aria-hidden", "false");
    els.splash.classList.add("is-leaving");
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.setTimeout(() => {
      els.splash.hidden = true;
    }, reduced ? 40 : 520);
    ensureYouTubeApi().catch(() => {
      // Retried when the user asks for playback.
    });
  }

  function bindHomeSwipe() {
    if (!els.homeView) return;
    let touchGesture = null;
    let pointerGesture = null;
    let suppressClick = false;

    const isInteractiveTarget = (target) => (
      target instanceof Element
      && Boolean(target.closest("button, a, input, textarea, select, [data-close]"))
    );

    const swipeStep = (gesture, endX, endY) => {
      if (!gesture || !gesture.valid || gesture.axis !== "x") return 0;
      const dx = endX - gesture.x;
      const dy = endY - gesture.y;
      if (Math.abs(dx) < HOME_SWIPE_MIN_X) return 0;
      if (Math.abs(dy) > HOME_SWIPE_MAX_Y) return 0;
      if (Math.abs(dx) < Math.abs(dy) * 1.5) return 0;
      return dx > 0 ? 1 : -1;
    };

    const trackAxis = (gesture, dx, dy) => {
      if (!gesture.axis) {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        // Bind each gesture to one axis: vertical drags scroll and must never switch playlists.
        gesture.axis = Math.abs(dx) > Math.abs(dy) * 1.2 ? "x" : "y";
        if (gesture.axis === "y") gesture.valid = false;
        return;
      }
      if (gesture.axis === "x" && Math.abs(dy) > Math.abs(dx) * 0.8) gesture.valid = false;
    };

    const finish = (gesture, endX, endY, { mouse = false } = {}) => {
      const step = swipeStep(gesture, endX, endY);
      if (!step) return;
      if (mouse) {
        suppressClick = true;
        window.setTimeout(() => { suppressClick = false; }, 60);
      }
      stepPlaylist(step);
    };

    // A mouse swipe that ends over a song row must not also play that row.
    els.homeView.addEventListener("click", (event) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);

    els.homeView.addEventListener("touchstart", (event) => {
      if (state.aodActive || event.touches.length !== 1 || state.saved.length < 2) {
        touchGesture = null;
        return;
      }
      if (isInteractiveTarget(event.target)) {
        touchGesture = null;
        return;
      }
      const touch = event.touches[0];
      touchGesture = { x: touch.clientX, y: touch.clientY, axis: null, valid: true };
    }, { passive: true });

    els.homeView.addEventListener("touchmove", (event) => {
      if (!touchGesture) return;
      if (event.touches.length !== 1) {
        touchGesture.valid = false;
        return;
      }
      const touch = event.touches[0];
      trackAxis(touchGesture, touch.clientX - touchGesture.x, touch.clientY - touchGesture.y);
    }, { passive: true });

    els.homeView.addEventListener("touchend", (event) => {
      const gesture = touchGesture;
      touchGesture = null;
      const touch = event.changedTouches?.[0];
      if (!gesture || !touch) return;
      finish(gesture, touch.clientX, touch.clientY);
    }, { passive: true });
    els.homeView.addEventListener("touchcancel", () => { touchGesture = null; }, { passive: true });

    // Desktop / pointer fallback. Real touch input is handled above; mouse
    // drags and synthetic pointer gestures are handled here.
    els.homeView.addEventListener("pointerdown", (event) => {
      if (state.aodActive || state.saved.length < 2) return;
      if (event.pointerType && event.pointerType !== "mouse" && event.isTrusted) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (isInteractiveTarget(event.target)) return;
      pointerGesture = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        axis: null,
        valid: true,
        mouse: event.pointerType === "mouse" || !event.pointerType,
      };
    });

    window.addEventListener("pointermove", (event) => {
      if (!pointerGesture || event.pointerId !== pointerGesture.id) return;
      trackAxis(pointerGesture, event.clientX - pointerGesture.x, event.clientY - pointerGesture.y);
    });

    window.addEventListener("pointerup", (event) => {
      if (!pointerGesture || event.pointerId !== pointerGesture.id) return;
      const gesture = pointerGesture;
      pointerGesture = null;
      finish(gesture, event.clientX, event.clientY, { mouse: gesture.mouse });
    });

    window.addEventListener("pointercancel", (event) => {
      if (pointerGesture && event.pointerId === pointerGesture.id) pointerGesture = null;
    });
  }

  function bindEvents() {
    els.splash.addEventListener("click", startSplash);
    els.splash.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        startSplash();
      }
    });

    els.playlistForm.addEventListener("submit", (event) => {
      event.preventDefault();
      loadPlaylistFromUrl(els.playlistUrl.value);
    });
    els.playlistUrl.addEventListener("input", () => {
      els.clearPlaylistUrl.hidden = !els.playlistUrl.value;
      if (els.playlistError.hidden === false) setPlaylistError("");
    });
    els.clearPlaylistUrl.addEventListener("click", () => {
      els.playlistUrl.value = "";
      els.clearPlaylistUrl.hidden = true;
      setPlaylistError("");
      els.playlistUrl.focus();
    });

    els.tabs.forEach((tab) => {
      tab.addEventListener("click", () => switchView(tab.dataset.view));
    });
    els.brandHome.addEventListener("click", () => switchView("home"));
    els.browseSaved.addEventListener("click", () => {
      switchView("library");
      els.playlistUrl.focus({ preventScroll: true });
    });
    els.libraryFocusLoader?.addEventListener("click", () => {
      els.playlistUrl.scrollIntoView({ behavior: "smooth", block: "center" });
      els.playlistUrl.focus({ preventScroll: true });
    });

    els.savedGrid.addEventListener("click", (event) => {
      const addSong = event.target.closest("[data-add-song-to]");
      if (addSong) {
        event.stopPropagation();
        openAddSongSheet(addSong.dataset.addSongTo);
        return;
      }
      const remove = event.target.closest("[data-remove-playlist]");
      if (remove) {
        event.stopPropagation();
        removeSavedPlaylist(remove.dataset.removePlaylist);
        return;
      }
      const card = event.target.closest("[data-playlist-id]");
      if (!card) return;
      const playlist = state.saved.find((item) => item.id === card.dataset.playlistId);
      if (playlist) {
        openPlaylist(playlist, { autoplay: true });
        scrollToPlaylist();
      }
    });
    els.savedGrid.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.target.closest("button")) return;
      const card = event.target.closest("[data-playlist-id]");
      if (!card) return;
      event.preventDefault();
      const playlist = state.saved.find((item) => item.id === card.dataset.playlistId);
      if (playlist) {
        openPlaylist(playlist, { autoplay: true });
        scrollToPlaylist();
      }
    });

    els.trackList.addEventListener("click", (event) => {
      const addButton = event.target.closest("[data-add-to-queue]");
      if (addButton) {
        event.stopPropagation();
        const row = addButton.closest(".track-row");
        if (row?.dataset.trackKey) addPlaylistTrackToUpNext(row.dataset.trackKey);
        return;
      }
      const row = event.target.closest(".track-row");
      if (row?.dataset.trackKey) playPlaylistTrack(row.dataset.trackKey);
    });
    els.trackList.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.target.closest("button")) return;
      const row = event.target.closest(".track-row");
      if (!row) return;
      event.preventDefault();
      playPlaylistTrack(row.dataset.trackKey);
    });

    els.queueUpNextList?.addEventListener("click", (event) => {
      const remove = event.target.closest("[data-queue-remove]");
      if (!remove) return;
      event.stopPropagation();
      removeQueuedTrack(Number(remove.dataset.queueRemove));
    });
    els.queueClear?.addEventListener("click", clearUpNextQueue);

    els.queueList.addEventListener("click", (event) => {
      if (event.target.closest("button")) return;
      const row = event.target.closest(".track-row");
      if (row?.dataset.trackKey) playQueueTrack(row.dataset.trackKey);
    });
    els.queueList.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.target.closest("button")) return;
      const row = event.target.closest(".track-row");
      if (!row) return;
      event.preventDefault();
      playQueueTrack(row.dataset.trackKey);
    });
    els.queueNow.addEventListener("click", () => {
      if (state.currentTrack) togglePlayback();
    });

    els.playlistPlay.addEventListener("click", startPlaylistFromStart);
    els.playlistShuffle.addEventListener("click", toggleShuffle);
    els.nowShuffle.addEventListener("click", toggleShuffle);
    els.shuffleAll.addEventListener("click", playCombinedShuffle);
    els.addSongBtn?.addEventListener("click", () => openAddSongSheet(state.activePlaylist?.id));
    els.playlistPrev?.addEventListener("click", () => stepPlaylist(-1));
    els.playlistNext?.addEventListener("click", () => stepPlaylist(1));

    els.addSongForm?.addEventListener("submit", (event) => {
      event.preventDefault();
      els.addSongInput.blur();
      runAddSongSearch(els.addSongInput.value);
    });
    els.addSongInput?.addEventListener("input", () => {
      if (els.addSongStatus.hidden === false && els.addSongStatus.textContent === "No songs found. Try another search.") {
        setAddSongStatus("");
      }
    });
    els.addSongResults?.addEventListener("click", (event) => {
      const row = event.target.closest("[data-add-result-index]");
      if (!row || row.disabled) return;
      addSongResultToPlaylist(Number(row.dataset.addResultIndex));
    });

    els.searchForm.addEventListener("submit", (event) => {
      event.preventDefault();
      els.searchInput.blur();
      runSearch(els.searchInput.value);
    });
    const handleSearchTyping = () => {
      if (!state.searchLoading) updateSearchStatus("");
      updateLoadedMatches(els.searchInput.value);
    };
    els.searchInput.addEventListener("input", handleSearchTyping);
    els.searchInput.addEventListener("search", handleSearchTyping);
    bindHomeSwipe();
    els.loadedMatchList.addEventListener("click", (event) => {
      const addButton = event.target.closest("[data-add-loaded-match-to-queue]");
      if (addButton) {
        event.stopPropagation();
        const entry = state.loadedMatches[Number(addButton.dataset.addLoadedMatchToQueue)];
        if (entry?.track) addToUpNext(entry.track);
        return;
      }
      const row = event.target.closest("[data-loaded-match-index]");
      if (!row) return;
      playLoadedEntry(Number(row.dataset.loadedMatchIndex));
    });
    els.loadedMatchList.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.target.closest("button")) return;
      const row = event.target.closest("[data-loaded-match-index]");
      if (!row) return;
      event.preventDefault();
      playLoadedEntry(Number(row.dataset.loadedMatchIndex));
    });
    els.searchResults.addEventListener("click", (event) => {
      const addButton = event.target.closest("[data-add-search-to-queue]");
      if (addButton) {
        event.stopPropagation();
        addSearchResultToUpNext(Number(addButton.dataset.addSearchToQueue));
        return;
      }
      const row = event.target.closest("[data-search-index]");
      if (!row) return;
      playSearchResult(Number(row.dataset.searchIndex));
    });
    els.searchResults.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (event.target.closest("button")) return;
      const row = event.target.closest("[data-search-index]");
      if (!row) return;
      event.preventDefault();
      playSearchResult(Number(row.dataset.searchIndex));
    });

    els.miniPlay.addEventListener("click", togglePlayback);
    els.nowPlay.addEventListener("click", togglePlayback);
    els.miniPrev.addEventListener("click", previousTrack);
    els.nowPrev.addEventListener("click", previousTrack);
    els.miniNext.addEventListener("click", nextTrack);
    els.nowNext.addEventListener("click", nextTrack);
    els.aodToggle?.addEventListener("click", toggleAodMode);
    els.nowAod?.addEventListener("click", toggleAodMode);
    els.aodExit?.addEventListener("click", exitAodMode);
    els.aodPrev?.addEventListener("click", previousTrack);
    els.aodPlay?.addEventListener("click", togglePlayback);
    els.aodNext?.addEventListener("click", nextTrack);
    document.addEventListener("visibilitychange", () => {
      if (state.aodActive && document.visibilityState === "visible") requestWakeLock();
    });
    els.openNowPlaying.addEventListener("click", openNowPlaying);
    els.miniQueue.addEventListener("click", openQueue);
    els.nowQueue.addEventListener("click", () => {
      closeSheet(els.nowLayer);
      window.setTimeout(openQueue, 160);
    });
    els.topQueue.addEventListener("click", openQueue);

    bindSeek(els.miniSeek);
    bindSeek(els.nowSeek);

    document.addEventListener("click", (event) => {
      const close = event.target.closest("[data-close]");
      if (!close) return;
      const target = close.dataset.close === "queue"
        ? els.queueLayer
        : close.dataset.close === "add-song"
          ? els.addSongLayer
          : els.nowLayer;
      closeSheet(target);
    });
    document.addEventListener("keydown", (event) => {
      // Blackout mode is pocket-safe: only its dedicated Exit button leaves.
      if (state.aodActive) return;
      if (event.key === "Escape") {
        closeAllSheets();
        return;
      }
      if (!document.body.classList.contains("is-started") || event.defaultPrevented) return;
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, select, button, a, [role='button'], [contenteditable='true']")) return;
      if (event.code === "Space") {
        event.preventDefault();
        togglePlayback();
      } else if (event.key === "ArrowRight" && state.currentTrack) {
        event.preventDefault();
        seekTo((state.currentTime || 0) + 5);
      } else if (event.key === "ArrowLeft" && state.currentTrack) {
        event.preventDefault();
        seekTo(Math.max(0, (state.currentTime || 0) - 5));
      } else if (event.key.toLowerCase() === "n") {
        nextTrack();
      } else if (event.key.toLowerCase() === "p") {
        previousTrack();
      } else if (event.key.toLowerCase() === "s") {
        toggleShuffle();
      }
    });

    els.clearSaved.addEventListener("click", () => {
      if (!state.saved.length) return;
      if (!window.confirm("Remove every saved playlist from this device?")) return;
      state.saved = [];
      state.lastPlaylistId = null;
      state.activePlaylist = null;
      state.addSongTargetId = null;
      safeWrite(STORAGE.last, null);
      if (state.mode === "playlist" && !state.currentTrack) {
        state.queue = [];
        state.index = -1;
      }
      persistSaved();
      renderPlaylist();
      renderSaved();
      updateTrackRows();
      toast("Saved playlists cleared.");
    });

    els.installTop.addEventListener("click", promptInstall);
    els.installApp.addEventListener("click", promptInstall);
    window.addEventListener("beforeinstallprompt", (event) => {
      event.preventDefault();
      state.installPrompt = event;
      updateInstallButtons();
    });
    window.addEventListener("appinstalled", () => {
      state.installPrompt = null;
      updateInstallButtons();
      toast("VIKAS installed.");
    });

    window.addEventListener("offline", () => {
      toast("You’re offline. Playback needs a connection.", "error");
    });
    window.addEventListener("online", () => {
      toast("Back online.");
    });
  }

  function registerServiceWorker() {
    if (!("serviceWorker" in navigator) || window.location.protocol === "file:") return;
    navigator.serviceWorker.register("/sw.js?v=7").catch(() => {
      // The app remains fully usable without offline caching.
    });
  }

  function init() {
    loadStoredState();
    restoreLastPlaylist();
    renderPlaylist();
    renderSaved();
    renderSearchResults();
    renderPlayer();
    renderQueue();
    updateTrackRows();
    updateShuffleUI();
    updateInstallButtons();
    setupMediaSession();
    bindEvents();
    registerServiceWorker();
    state.initialized = true;
  }

  init();
})();



