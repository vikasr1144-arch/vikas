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

  const state = {
    view: "home",
    saved: [],
    activePlaylist: null,
    queue: [],
    index: -1,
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
    playlistLoading: false,
    lastPlaylistId: null,
    installPrompt: null,
    startGuard: null,
    failures: 0,
    lastErrorAt: 0,
    artQueue: new Set(),
    artRequested: new Set(),
    artTimer: null,
    persistTimer: null,
    mediaSessionReady: false,
    mediaSessionKey: null,
    relatedRequestId: 0,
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
    playlistCover: $("#playlist-cover"),
    playlistName: $("#playlist-name"),
    playlistMeta: $("#playlist-meta"),
    playlistPlay: $("#playlist-play"),
    playlistShuffle: $("#playlist-shuffle"),
    trackList: $("#track-list"),
    homeEmpty: $("#home-empty"),
    browseSaved: $("#browse-saved"),
    searchForm: $("#search-form"),
    searchInput: $("#search-input"),
    searchSubmit: $("#search-submit"),
    searchStatus: $("#search-status"),
    searchResults: $("#search-results"),
    searchEmpty: $("#search-empty"),
    savedGrid: $("#saved-grid"),
    libraryEmpty: $("#library-empty"),
    libraryCount: $("#library-count"),
    clearSaved: $("#clear-saved"),
    libraryGoHome: $("#library-go-home"),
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
    queueList: $("#queue-list"),
    queueCount: $("#queue-count"),
    queueEmpty: $("#queue-empty"),
    queueNote: $("#queue-note"),
    toastRegion: $("#toast-region"),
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
    const videoId = raw?.videoId ? String(raw.videoId) : null;
    return {
      key: String(raw?.key || (videoId ? `yt-${videoId}` : `sp-${spotifyId || index}-${index}`)),
      spotifyId,
      videoId,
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

  function loadStoredState() {
    const stored = safeRead(STORAGE.saved, []);
    if (Array.isArray(stored)) {
      state.saved = stored
        .filter((playlist) => playlist && playlist.id && Array.isArray(playlist.tracks) && playlist.tracks.length)
        .slice(0, MAX_SAVED)
        .map(normalizePlaylist);
    }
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
    const source = track.artwork || state.activePlaylist?.cover || LOGO;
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

  function trackRowMarkup(track, number, scope, active) {
    const isPaused = active && !state.playing;
    return `<li class="track-row${active ? " is-active" : ""}${isPaused ? " is-paused" : ""}"
        data-track-key="${escapeAttr(track.key)}" data-scope="${scope}" data-number="${number}"
        tabindex="0" role="button" aria-label="Play ${escapeAttr(track.title)} by ${escapeAttr(track.artist)}">
      <span class="track-leading">${active ? eqMarkup() : `<span class="track-index">${number}</span>`}</span>
      ${trackImageMarkup(track)}
      <span class="track-copy">
        <span class="track-title">${escapeHTML(track.title)}${track.explicit ? '<span class="explicit-badge" title="Explicit">E</span>' : ""}</span>
        <span class="track-artist">${escapeHTML(track.artist)}</span>
      </span>
      <span class="track-duration">${formatTrackDuration(track)}</span>
    </li>`;
  }

  function isCurrentTrack(track) {
    return Boolean(state.currentTrack && track && state.currentTrack.key === track.key);
  }

  function renderPlaylist() {
    const playlist = state.activePlaylist;
    if (!playlist) {
      els.activePlaylist.hidden = true;
      els.homeEmpty.hidden = false;
      return;
    }
    els.activePlaylist.hidden = false;
    els.homeEmpty.hidden = true;
    els.playlistName.textContent = playlist.name;
    els.playlistMeta.textContent = `${playlist.tracks.length} ${playlist.tracks.length === 1 ? "track" : "tracks"} · ${playlist.owner}`;
    if (playlist.url) {
      els.playlistUrl.value = playlist.url;
      els.clearPlaylistUrl.hidden = false;
    }
    if (playlist.cover) {
      setImage(els.playlistCover, playlist.cover);
    } else {
      els.playlistCover.removeAttribute("src");
      els.playlistCover.dataset.failed = "0";
      els.playlistCover.style.display = "none";
    }
    els.trackList.innerHTML = playlist.tracks
      .map((track, index) => trackRowMarkup(track, index + 1, "playlist", isCurrentTrack(track)))
      .join("");
    updateShuffleUI();
    observeArtwork();
  }

  function renderSaved() {
    const count = state.saved.length;
    els.libraryCount.textContent = `${count} ${count === 1 ? "playlist" : "playlists"}`;
    els.clearSaved.hidden = count === 0;
    els.savedGrid.innerHTML = state.saved.map((playlist) => `
      <div class="saved-card" data-playlist-id="${escapeAttr(playlist.id)}" role="button" tabindex="0"
        aria-label="Open ${escapeAttr(playlist.name)}">
        ${imageMarkup(playlist.cover, "saved-cover-frame", "")}
        <button class="saved-remove" type="button" data-remove-playlist="${escapeAttr(playlist.id)}"
          aria-label="Remove ${escapeAttr(playlist.name)} from saved playlists" title="Remove">
          <svg><use href="#i-close"/></svg>
        </button>
        <p class="saved-name">${escapeHTML(playlist.name)}</p>
        <p class="saved-meta">${playlist.tracks.length} ${playlist.tracks.length === 1 ? "track" : "tracks"}</p>
      </div>
    `).join("");
    els.libraryEmpty.hidden = count > 0;
    observeArtwork();
  }

  function renderSearchResults() {
    const results = state.searchResults;
    els.searchResults.innerHTML = results.map((track, index) => `
      <button class="result-row" type="button" data-search-index="${index}"
        aria-label="Play ${escapeAttr(track.title)}">
        ${trackImageMarkup(track, "result-art-frame")}
        <span class="result-copy">
          <span class="result-title">${escapeHTML(track.title)}</span>
          <span class="result-meta">${escapeHTML(track.artist)}</span>
        </span>
        <span class="result-duration">${escapeHTML(track.durationText || formatTime(track.duration))}</span>
      </button>
    `).join("");
    els.searchEmpty.hidden = results.length > 0 || state.searchLoading;
    observeArtwork();
  }

  function updateSearchStatus(message = "") {
    els.searchStatus.textContent = message;
    els.searchStatus.hidden = !message;
  }

  function currentCover() {
    return state.currentTrack?.artwork || state.activePlaylist?.cover || LOGO;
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
    els.nowSource.textContent = state.mode === "search" ? "Related stream" : "Playlist";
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
      const active = Boolean(state.currentTrack && row.dataset.trackKey === state.currentTrack.key);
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
    const upcoming = state.index >= 0 ? state.queue.slice(state.index + 1) : [];
    if (track) {
      els.queueNow.hidden = false;
      els.queueNow.innerHTML = `<p class="eyebrow">Now playing</p>
        ${trackRowMarkup(track, 0, "current", true).replace('data-number="0"', 'data-number=""')}`;
    } else {
      els.queueNow.hidden = true;
      els.queueNow.innerHTML = "";
    }
    els.queueList.innerHTML = upcoming
      .map((item, offset) => trackRowMarkup(item, state.index + offset + 2, "queue", false))
      .join("");
    els.queueCount.textContent = upcoming.length ? `${upcoming.length} remaining` : "";
    els.queueEmpty.hidden = Boolean(track) || upcoming.length > 0;
    els.queueNote.hidden = state.mode !== "search";
    observeArtwork();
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
    window.scrollTo({ top: 0, behavior: "auto" });
  }

  function scrollToPlaylist() {
    if (!state.activePlaylist) return;
    window.requestAnimationFrame(() => {
      els.activePlaylist.scrollIntoView({ behavior: "smooth", block: "start" });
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
    state.queue = playlist.tracks.slice();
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
    switchView("home");
    if (autoplay) {
      startPlaylistFromStart();
    }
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
      }, 25000);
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
    updateSearchStatus("Searching…");
    els.searchSubmit.disabled = true;
    try {
      const data = await apiJSON(`/search?q=${encodeURIComponent(clean)}&limit=12`, {}, 25000);
      state.searchResults = (data.results || []).map((result, index) => normalizeTrack({
        key: `yt-${result.videoId}`,
        videoId: result.videoId,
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

  function removeSavedPlaylist(id) {
    const playlist = state.saved.find((item) => item.id === id);
    state.saved = state.saved.filter((item) => item.id !== id);
    if (state.lastPlaylistId === id) {
      state.lastPlaylistId = null;
      safeWrite(STORAGE.last, null);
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

  function restoreLastPlaylist() {
    const lastId = state.lastPlaylistId;
    if (!lastId) return;
    const playlist = state.saved.find((item) => item.id === lastId);
    if (!playlist) return;
    state.activePlaylist = playlist;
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
            origin: `${window.location.protocol}//${window.location.host}`,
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
    if (now - state.lastErrorAt < 700) return;
    state.lastErrorAt = now;
    window.clearTimeout(state.startGuard);
    state.playing = false;
    state.buffering = false;
    stopTicker();
    renderPlayer();
    updateTrackRows();
    const code = event?.data;
    console.warn("YouTube player error", code);
    handlePlaybackFailure("This track can’t be played here. Moving on.");
  }

  function resolveVideoId(track) {
    if (!track) return Promise.reject(new Error("No track selected."));
    if (track.videoId) return Promise.resolve(track.videoId);
    if (state.resolvePromises.has(track.key)) return state.resolvePromises.get(track.key);
    const query = [track.title, track.artist].filter(Boolean).join(" ");
    const promise = apiJSON(
      `/search?q=${encodeURIComponent(query)}&limit=6&resolve=1`,
      {},
      20000,
    ).then((data) => {
      const videoId = data.bestVideoId || data.results?.[0]?.videoId;
      if (!videoId) throw new Error("No YouTube match was found for this track.");
      track.videoId = videoId;
      schedulePersist();
      return videoId;
    }).finally(() => {
      state.resolvePromises.delete(track.key);
    });
    state.resolvePromises.set(track.key, promise);
    return promise;
  }

  function prefetchNext() {
    const next = state.queue[state.index + 1];
    if (!next) {
      if (state.mode === "search") maybeQueueRelated();
      return;
    }
    if (!next.videoId) {
      resolveVideoId(next).catch(() => {
        // A failed prefetch is retried when the track actually starts.
      });
    }
    if (next.spotifyId && !next.artwork) queueArtwork(next.spotifyId);
    const preview = next.artwork || state.activePlaylist?.cover;
    if (preview) {
      const image = new Image();
      image.src = preview;
    }
  }

  function maybeQueueRelated({ force = false } = {}) {
    if (state.mode !== "search" || !state.currentTrack) return Promise.resolve(false);
    if (state.relatedLoading) {
      // Join the in-flight request so a track that just ended can still
      // auto-advance as soon as the pending related batch arrives.
      return state.relatedPromise || Promise.resolve(false);
    }
    const upcoming = state.queue.length - state.index - 1;
    if (!force && upcoming >= 3) return Promise.resolve(true);
    state.relatedLoading = true;
    const requestId = ++state.relatedRequestId;
    const seedKey = state.currentTrack.key;
    const seedTitle = state.currentTrack.title;
    const seedArtist = state.currentTrack.artist;
    const excludes = state.queue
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
        const existingVideoIds = new Set(state.queue.map((track) => track.videoId).filter(Boolean));
        const existingTitles = new Set(state.queue.map((track) => track.title.toLowerCase()));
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
            playQueueIndex(state.index + 1);
          }
          return true;
        }
        if (state.endedPending) {
          state.endedPending = false;
          toast("No more related tracks were found.", "error");
          renderPlayer();
        }
        return false;
      } catch (error) {
        if (requestId === state.relatedRequestId && state.endedPending) {
          state.endedPending = false;
          toast(error.message || "Related tracks could not be loaded.", "error");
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

  async function playQueueIndex(index) {
    const track = state.queue[index];
    if (!track) {
      state.playing = false;
      state.buffering = false;
      renderPlayer();
      return;
    }
    window.clearTimeout(state.startGuard);
    const requestId = ++state.currentRequest;
    state.index = index;
    state.currentTrack = track;
    state.playing = false;
    state.buffering = true;
    state.currentTime = 0;
    state.endedPending = false;
    state.loadedVideoId = null;
    state.duration = track.duration ? (track.duration > 10000 ? track.duration / 1000 : track.duration) : 0;
    renderPlayer();
    renderQueue();
    updateTrackRows();
    ensureCurrentArtwork();
    try {
      const [videoId] = await Promise.all([resolveVideoId(track), ensurePlayer()]);
      if (requestId !== state.currentRequest) return;
      state.loadedVideoId = videoId;
      state.buffering = true;
      renderPlayer();
      state.player.loadVideoById({ videoId, startSeconds: 0 });
      state.startGuard = window.setTimeout(() => {
        if (requestId !== state.currentRequest || state.playing) return;
        let playerState = null;
        try { playerState = state.player.getPlayerState(); } catch { /* no-op */ }
        if (playerState === window.YT?.PlayerState?.PLAYING || playerState === window.YT?.PlayerState?.BUFFERING) return;
        if (state.playing) return;
        state.buffering = false;
        renderPlayer();
        toast("Tap play to start playback.");
      }, 6500);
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
      playQueueIndex(Math.max(0, state.index));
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
      state.player.playVideo();
    }
  }

  function nextTrack() {
    if (!state.currentTrack) {
      if (state.activePlaylist?.tracks?.length) startPlaylistFromStart();
      return;
    }
    if (state.index < state.queue.length - 1) {
      playQueueIndex(state.index + 1);
      return;
    }
    if (state.mode === "search") {
      state.endedPending = true;
      maybeQueueRelated({ force: true });
    } else {
      toast("End of playlist.");
    }
  }

  function previousTrack() {
    if (!state.currentTrack) return;
    let time = 0;
    try { time = state.player?.getCurrentTime?.() || 0; } catch { /* no-op */ }
    if (time > 3.5 || state.index <= 0) {
      try {
        state.player.seekTo(0, true);
        state.player.playVideo();
      } catch { /* no-op */ }
      return;
    }
    playQueueIndex(state.index - 1);
  }

  async function handleTrackEnded() {
    const endedKey = state.currentTrack?.key;
    if (state.mode === "search") {
      if (state.index < state.queue.length - 1) {
        playQueueIndex(state.index + 1);
        return;
      }
      state.endedPending = true;
      await maybeQueueRelated({ force: true });
      if (state.currentTrack?.key === endedKey && state.endedPending) {
        state.endedPending = false;
        toast("The related stream has ended.", "error");
      }
      return;
    }
    if (state.index < state.queue.length - 1) {
      playQueueIndex(state.index + 1);
    } else {
      state.playing = false;
      state.buffering = false;
      state.currentTime = state.duration || 0;
      renderPlayer();
      updateTrackRows();
      updateTimeUI();
      toast("End of playlist.");
    }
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
      if (state.mode === "playlist") {
        if (state.index < state.queue.length - 1) {
          playQueueIndex(state.index + 1);
        } else {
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
      if (state.currentTrack && state.queue.length) {
        if (state.shuffle) {
          const played = state.queue.slice(0, state.index + 1);
          const upcoming = shuffleArray(state.queue.slice(state.index + 1));
          state.queue = [...played, ...upcoming];
        } else {
          const currentKey = state.currentTrack.key;
          state.queue = state.activePlaylist.tracks.slice();
          const restoredIndex = state.queue.findIndex((track) => track.key === currentKey);
          state.index = restoredIndex >= 0 ? restoredIndex : -1;
          if (state.index < 0) state.currentTrack = null;
        }
      } else if (state.shuffle) {
        state.queue = shuffleArray(state.activePlaylist.tracks);
      } else {
        state.queue = state.activePlaylist.tracks.slice();
      }
    } else if (state.mode === "search" && state.currentTrack) {
      const played = state.queue.slice(0, state.index + 1);
      const upcoming = state.shuffle ? shuffleArray(state.queue.slice(state.index + 1)) : state.queue.slice(state.index + 1);
      state.queue = [...played, ...upcoming];
    }
    persistPrefs();
    updateShuffleUI();
    renderQueue();
    updateTrackRows();
  }

  function playPlaylistTrack(key) {
    const playlist = state.activePlaylist;
    if (!playlist) return;
    const track = playlist.tracks.find((item) => item.key === key);
    if (!track) return;
    if (state.player && state.ytReady && state.mode !== "playlist") {
      try { state.player.stopVideo(); } catch { /* no-op */ }
    }
    state.mode = "playlist";
    state.relatedFor = null;
    state.endedPending = false;
    state.failures = 0;
    if (state.shuffle) {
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
    if (state.mediaSessionKey === state.currentTrack.key) return;
    state.mediaSessionKey = state.currentTrack.key;
    try {
      const artwork = currentCover();
      const artworkUrl = new URL(artwork, window.location.href).href;
      navigator.mediaSession.metadata = new window.MediaMetadata({
        title: state.currentTrack.title,
        artist: state.currentTrack.artist,
        album: state.mode === "search" ? "VIKAS related stream" : (state.activePlaylist?.name || "VIKAS"),
        artwork: [{ src: artworkUrl, sizes: "512x512" }],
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
    if (!state.duration || state.duration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: state.duration,
        playbackRate: 1,
        position: Math.min(Math.max(0, state.currentTime), state.duration),
      });
    } catch {
      // Some browsers reject position updates while idle.
    }
  }

  function setupMediaSession() {
    if (!("mediaSession" in navigator)) return;
    const handlers = {
      play: () => { if (!state.playing) togglePlayback(); },
      pause: () => { if (state.playing) togglePlayback(); },
      previoustrack: previousTrack,
      nexttrack: nextTrack,
      seekbackward: (details) => seekTo(Math.max(0, (state.currentTime || 0) - (details.seekOffset || 10))),
      seekforward: (details) => seekTo((state.currentTime || 0) + (details.seekOffset || 10)),
      seekto: (details) => seekTo(details.seekTime || 0),
    };
    Object.entries(handlers).forEach(([action, handler]) => {
      try { navigator.mediaSession.setActionHandler(action, handler); } catch { /* unsupported */ }
    });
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
    els.browseSaved.addEventListener("click", () => switchView("library"));
    els.libraryGoHome.addEventListener("click", () => switchView("home"));

    els.savedGrid.addEventListener("click", (event) => {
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
      const row = event.target.closest(".track-row");
      if (row?.dataset.trackKey) playPlaylistTrack(row.dataset.trackKey);
    });
    els.trackList.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const row = event.target.closest(".track-row");
      if (!row) return;
      event.preventDefault();
      playPlaylistTrack(row.dataset.trackKey);
    });

    els.queueList.addEventListener("click", (event) => {
      const row = event.target.closest(".track-row");
      if (row?.dataset.trackKey) playQueueTrack(row.dataset.trackKey);
    });
    els.queueList.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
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

    els.searchForm.addEventListener("submit", (event) => {
      event.preventDefault();
      els.searchInput.blur();
      runSearch(els.searchInput.value);
    });
    els.searchResults.addEventListener("click", (event) => {
      const row = event.target.closest("[data-search-index]");
      if (!row) return;
      playSearchResult(Number(row.dataset.searchIndex));
    });

    els.miniPlay.addEventListener("click", togglePlayback);
    els.nowPlay.addEventListener("click", togglePlayback);
    els.miniPrev.addEventListener("click", previousTrack);
    els.nowPrev.addEventListener("click", previousTrack);
    els.miniNext.addEventListener("click", nextTrack);
    els.nowNext.addEventListener("click", nextTrack);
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
      closeSheet(close.dataset.close === "queue" ? els.queueLayer : els.nowLayer);
    });
    document.addEventListener("keydown", (event) => {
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
      safeWrite(STORAGE.last, null);
      persistSaved();
      renderSaved();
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
    navigator.serviceWorker.register("/sw.js").catch(() => {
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



