// Encore embed player (public/embed.js) — the standalone script
// for /embed/artist|venue/<city>/<slug> pages (lib/embed-player.js).
// Plain script, no modules, no inline handlers: the embed CSP is
// script-src 'self', so everything lives here.
//
// Playback mirrors the app's chain over the SAME /api/sampler
// payload the app consumes (functions/api/sampler.js):
//   native audioUrl (SoundCloud/Bandcamp stream redirect, which
//   re-resolves fresh and enforces provider flags + the SoundCloud
//   daily breaker server-side) -> altAudioUrl (exact-title iTunes
//   preview twin) -> official provider embed iframe -> skip.
// Ordering mirrors src/encore-track-order.js: native fulls first,
// previews sprinkled between fulls in multi-artist bills (never a
// back-to-back preview tail, preview twins of fulls dropped),
// embed-only fulls last. Previews are labeled, never dressed up.
(function () {
  "use strict";
  var mount = document.getElementById("embed-player");
  if (!mount) return;
  var toggle = document.getElementById("ep-toggle");
  var nextBtn = document.getElementById("ep-next");
  var statusEl = document.getElementById("ep-status");
  var nowEl = document.getElementById("ep-now");
  var listEl = document.getElementById("ep-tracks");
  var frameWrap = document.getElementById("ep-frame");
  var config = null;
  try {
    config = JSON.parse(decodeURIComponent(mount.getAttribute("data-config") || ""));
  } catch (e) { /* config stays null: honest failure below */ }
  if (!config || !Array.isArray(config.artists) || !config.artists.length) {
    statusEl.textContent = "Player unavailable — hear it on Encore";
    return;
  }

  // --- ordering (mirror of src/encore-track-order.js) -------------
  function normTitle(title) {
    return String(title == null ? "" : title)
      .toLowerCase()
      .replace(/\((feat\.?|featuring|with)[^)]*\)/gi, "")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  }
  function autoplayableFull(t) { return t && t.kind === "full" && Boolean(t.audioUrl); }
  function orderFullFirst(tracks) {
    var full = tracks.filter(autoplayableFull);
    var embedFull = tracks.filter(function (t) { return t && t.kind === "full" && !autoplayableFull(t); });
    if (!full.length && !embedFull.length) return tracks.slice();
    var fullTitles = new Set();
    full.forEach(function (t) {
      var title = normTitle(t.title);
      if (title) fullTitles.add(String(t.artist || "").toLowerCase() + "|" + title);
    });
    var previews = tracks.filter(function (t) {
      if (!t || t.kind === "full") return false;
      var title = normTitle(t.title);
      return !(title && fullTitles.has(String(t.artist || "").toLowerCase() + "|" + title));
    });
    return full.concat(previews, embedFull);
  }
  function sprinkleMix(tracks) {
    var full = tracks.filter(autoplayableFull);
    var rest = tracks.filter(function (t) { return !autoplayableFull(t); });
    if (!rest.length) return tracks.slice();
    if (!full.length) {
      return rest.filter(function (t) { return t.kind !== "full"; })
        .concat(rest.filter(function (t) { return t.kind === "full"; }));
    }
    var base = Math.floor(rest.length / full.length);
    var extra = rest.length % full.length;
    var out = [], p = 0;
    full.forEach(function (track, i) {
      out.push(track);
      var big = Math.floor(((i + 0.5) * extra) / full.length) >
        Math.floor(((i - 0.5) * extra) / full.length);
      var gap = base + (big ? 1 : 0);
      for (var k = 0; k < gap && p < rest.length; k++) out.push(rest[p++]);
    });
    while (p < rest.length) out.push(rest[p++]);
    return out;
  }

  // --- state --------------------------------------------------------
  var queue = [];          // ordered tracks
  var current = -1;        // index into queue
  var playing = false;
  var mode = null;         // "audio" | "embed"
  var audio = new Audio();
  audio.preload = "auto";
  var failed = new Set();  // track keys that exhausted fallbacks
  var embedTimer = null;
  var triedAlt = false;    // per-track: preview twin already tried

  function keyOf(t) { return String(t.artist || "") + "|" + String(t.title || "") + "|" + String(t.source || ""); }
  function clearEmbed() {
    if (embedTimer) { clearTimeout(embedTimer); embedTimer = null; }
    frameWrap.innerHTML = "";
    frameWrap.hidden = true;
  }
  function setStatus(main, sub) {
    statusEl.textContent = main;
    if (sub != null) nowEl.textContent = sub;
  }
  function paintRows() {
    Array.prototype.forEach.call(listEl.children, function (li, i) {
      li.classList.toggle("playing", i === current);
      li.classList.toggle("failed", failed.has(keyOf(queue[i])));
    });
  }
  function describe(t) {
    return t.title + (t.artist ? " — " + t.artist : "") +
      (t.source ? " · " + t.source : "") + (t.kind === "preview" ? " · Preview" : "");
  }

  function failCurrent() {
    if (current >= 0 && queue[current]) failed.add(keyOf(queue[current]));
    paintRows();
    if (failed.size >= queue.length) {
      stopAll();
      setStatus("These tracks couldn't play", "Hear the lineup on Encore instead");
      toggle.textContent = "▶";
      toggle.disabled = true;
      return;
    }
    playAt(current + 1, true);
  }

  function stopAll() {
    playing = false;
    mode = null;
    try { audio.pause(); } catch (e) { /* noop */ }
    audio.removeAttribute("src");
    clearEmbed();
  }

  // Advance from an embed-mode track: provider embeds expose no
  // portable end event here, so a known duration runs the clock
  // (same approach as the app for Bandcamp); unknown duration
  // plays until the listener taps next.
  function armEmbedTimer(t) {
    if (embedTimer) clearTimeout(embedTimer);
    if (t && t.durationSec > 0) {
      embedTimer = setTimeout(function () { playAt(current + 1, true); }, t.durationSec * 1000 + 1200);
    }
  }

  function playEmbed(t) {
    mode = "embed";
    try { audio.pause(); } catch (e) { /* noop */ }
    audio.removeAttribute("src");
    clearEmbed();
    var iframe = document.createElement("iframe");
    iframe.src = t.embedUrl;
    iframe.title = t.title || "Embedded player";
    iframe.setAttribute("allow", "autoplay; encrypted-media");
    frameWrap.appendChild(iframe);
    frameWrap.hidden = false;
    playing = true;
    toggle.textContent = "⏸";
    setStatus(t.kind === "preview" ? "Preview" : "Now playing", describe(t));
    paintRows();
    armEmbedTimer(t);
  }

  function playAt(index, auto) {
    if (!queue.length) return;
    if (index >= queue.length) index = 0;
    if (index < 0) index = 0;
    // Skip tracks already proven dead in this session (auto-advance
    // only; a direct tap retries).
    if (auto) {
      var guard = 0;
      while (failed.has(keyOf(queue[index])) && guard < queue.length) {
        index = (index + 1) % queue.length;
        guard++;
      }
      if (failed.has(keyOf(queue[index]))) { failCurrent(); return; }
    }
    current = index;
    triedAlt = false;
    var t = queue[current];
    clearEmbed();
    if (t.audioUrl) {
      mode = "audio";
      audio.src = t.audioUrl;
      var p = audio.play();
      if (p && p.catch) p.catch(function () { onAudioError(); });
      playing = true;
      toggle.textContent = "⏸";
      setStatus(t.kind === "preview" ? "Preview" : "Now playing", describe(t));
    } else if (t.embedUrl) {
      playEmbed(t);
      return;
    } else {
      failCurrent();
      return;
    }
    paintRows();
  }

  function onAudioError() {
    var t = queue[current];
    if (!t) return;
    // Exact-title iTunes preview twin is the labeled fallback.
    if (!triedAlt && t.altAudioUrl) {
      triedAlt = true;
      audio.src = t.altAudioUrl;
      var p = audio.play();
      if (p && p.catch) p.catch(function () { onAudioError(); });
      setStatus("Preview", describe(t) + " · Preview");
      return;
    }
    if (t.embedUrl) { playEmbed(t); return; }
    failCurrent();
  }
  audio.addEventListener("error", function () { if (mode === "audio") onAudioError(); });
  audio.addEventListener("ended", function () { playAt(current + 1, true); });

  toggle.addEventListener("click", function () {
    if (!queue.length) return;
    if (playing) {
      // Pause: native audio pauses in place; an embed-mode track
      // has no portable pause here, so pause unmounts it (the app
      // does the same for Bandcamp) and play remounts it.
      if (mode === "audio") { audio.pause(); }
      else { clearEmbed(); }
      playing = false;
      toggle.textContent = "▶";
      setStatus("Paused", queue[current] ? describe(queue[current]) : "");
      return;
    }
    if (current < 0) { playAt(0, false); return; }
    var t = queue[current];
    if (mode === "audio") {
      var p = audio.play();
      if (p && p.catch) p.catch(function () { onAudioError(); });
      playing = true;
      toggle.textContent = "⏸";
      setStatus(t.kind === "preview" ? "Preview" : "Now playing", describe(t));
    } else {
      playAt(current, false);
    }
  });
  nextBtn.addEventListener("click", function () {
    if (queue.length) playAt(current + 1, false);
  });

  function renderRows() {
    listEl.innerHTML = "";
    queue.forEach(function (t, i) {
      var li = document.createElement("li");
      var title = document.createElement("span");
      title.className = "t";
      title.textContent = t.title || "Untitled";
      li.appendChild(title);
      if (t.kind === "preview") {
        var badge = document.createElement("span");
        badge.className = "badge";
        badge.textContent = "Preview";
        li.appendChild(badge);
      }
      var src = document.createElement("span");
      src.className = "src";
      src.textContent = (config.artists.length > 1 && t.artist ? t.artist + " · " : "") + (t.source || "");
      li.appendChild(src);
      li.addEventListener("click", function () {
        failed.delete(keyOf(t));
        playAt(i, false);
      });
      listEl.appendChild(li);
    });
  }

  // --- load ---------------------------------------------------------
  function fetchSampler(artist) {
    var url = "/api/sampler?artist=" + encodeURIComponent(artist) + "&v=2";
    return fetch(url, { headers: { accept: "application/json" } })
      .then(function (res) { return res.ok ? res.json() : null; })
      .then(function (body) {
        var tracks = body && Array.isArray(body.tracks) ? body.tracks : [];
        return tracks.filter(function (t) { return t && (t.audioUrl || t.embedUrl); });
      })
      .catch(function () { return []; });
  }
  Promise.all(config.artists.map(fetchSampler)).then(function (perArtist) {
    var merged = [];
    perArtist.forEach(function (tracks) { merged = merged.concat(tracks); });
    queue = config.artists.length > 1 ? sprinkleMix(merged) : orderFullFirst(merged);
    if (!queue.length) {
      setStatus("No playable tracks found yet", "Hear the lineup on Encore");
      toggle.textContent = "▶";
      return;
    }
    renderRows();
    toggle.disabled = false;
    setStatus("Ready — " + queue.length + " track" + (queue.length === 1 ? "" : "s"),
      config.artists.length > 1 ? config.artists.join(", ") : "Full songs first, previews labeled");
  });
})();
