// KBPL Live Auction Engine v3 (Firebase Cloud Sync, LAN SSE Sync, Face-focus crop, Web Audio SFX)
(function () {
  const STORAGE_KEY = "kbpl_auction_state_v1";
  const FB_STORAGE_KEY = "kbpl_firebase_config_v1";
  const CHANNEL_NAME = "kbpl_auction_live_v1";
  const FB_SDK_VERSION = "10.14.1";
  const channel = "BroadcastChannel" in window ? new BroadcastChannel(CHANNEL_NAME) : null;
  const IS_HTTP = location.protocol === "http:" || location.protocol === "https:";
  const IS_STATIC_HOST = location.hostname.endsWith("github.io");
  let _syncOnline = false;
  let _hasPulledServer = false;
  let _pendingPushes = 0;
  let _lastServerRaw = "";
  let _clientId = Math.random().toString(36).slice(2);
  let _lastRemoteTs = 0;

  // Firebase Realtime Database state
  let _fbDb = null;
  let _fbRef = null;
  let _fbEnabled = false;
  let _fbConnected = false;
  let _fbInitStarted = false;
  let _fbLastWrittenSeq = "";
  let _fbPendingWrites = 0;
  let _fbRoom = "kbpl-season-1";
  let _fbUrl = "";
  let _fbError = "";
  let _syncListeners = [];

  const DEFAULT_CROP = { zoom: 1.0, x: 50, y: 50 };

  function clone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function createInitialState() {
    const base = clone(window.KBPL_DEFAULT_DATA);
    base.players.forEach((p) => {
      if (!p.crop) p.crop = { ...DEFAULT_CROP };
    });
    return {
      event: base.event,
      rules: base.rules,
      teams: base.teams,
      sets: base.sets,
      prizePool: base.prizePool,
      sponsors: base.sponsors,
      players: base.players,
      auction: {
        activePlayerId: null,
        currentBid: 0,
        leadingTeamId: null,
        phase: "idle", // idle | bidding | sold | unsold
        lastSoldInfo: null,
        bidTrail: [], // [{ teamId, teamCode, teamName, color, amount }]
        displayMode: "live", // live | player | teams | squads | teamSquad | topbuys | unsold | prize | sponsors | hide
        selectedTeamId: null,
        prevDisplayMode: "live",
        bidSequence: 0,
        playerSequence: 0,
        soundEnabled: true,
        fxLevel: "extreme", // off | standard | extreme | god
        hypeMode: false,
        autoBiddingWar: true,
        biddingWarBids: 4,
        biddingWarAmount: 0, // 0 = auto (uses rules.bidSwitchAt), -1 = off
        autoStinger: true,
        stingerIntervalSec: 20, // sleep gap between wipe repeats (default 20s)
        stingerDurationSec: 3, // wipe animation duration (default 3s)
        stingerVersion: 3,
        ownersVersion: 3,
        teamCodesVersion: 1,
        ownersScroll: true,
        ownersScrollSec: 10,
        ownersScrollVersion: 4,
        fxTrigger: null, // { id, type, color, ts }
        updatedAt: Date.now(),
      },
      history: [],
      log: [],
    };
  }

  function normalizeLoadedState(parsed) {
    if (!parsed.auction.bidTrail) parsed.auction.bidTrail = [];
    if (parsed.auction.selectedTeamId === undefined) parsed.auction.selectedTeamId = null;
    if (!parsed.auction.prevDisplayMode) parsed.auction.prevDisplayMode = "live";
    if (!parsed.auction.fxLevel) parsed.auction.fxLevel = "extreme";
    if (parsed.auction.hypeMode === undefined) parsed.auction.hypeMode = false;
    if (parsed.auction.autoBiddingWar === undefined) parsed.auction.autoBiddingWar = true;
    if (!parsed.auction.biddingWarBids) parsed.auction.biddingWarBids = 4;
    if (parsed.auction.biddingWarAmount === undefined) parsed.auction.biddingWarAmount = 0;
    if (parsed.auction.autoStinger === undefined) parsed.auction.autoStinger = true;
    if (!parsed.auction.stingerVersion || parsed.auction.stingerVersion < 3) {
      parsed.auction.stingerIntervalSec = 20;
      parsed.auction.stingerDurationSec = 3;
      parsed.auction.stingerVersion = 3;
    }
    if (!parsed.auction.stingerIntervalSec) parsed.auction.stingerIntervalSec = 20;
    if (!parsed.auction.stingerDurationSec) parsed.auction.stingerDurationSec = 3;
    if (parsed.auction.fxTrigger === undefined) parsed.auction.fxTrigger = null;
    if (!parsed.auction.ownersVersion || parsed.auction.ownersVersion < 3) {
      const defTeams = (window.KBPL_DEFAULT_DATA && window.KBPL_DEFAULT_DATA.teams) || [];
      (parsed.teams || []).forEach((t) => {
        const dt = defTeams.find((x) => x.id === t.id || x.code === t.code);
        if (!dt) return;
        const hasOwner = !!(String(t.owner || "").trim() || String(t.ownerPhoto || "").trim() || (Array.isArray(t.owners) && t.owners.length));
        if (!hasOwner && (dt.owner || dt.ownerPhoto || (Array.isArray(dt.owners) && dt.owners.length))) {
          t.owner = dt.owner || "";
          t.ownerPhoto = dt.ownerPhoto || "";
          t.owners = clone(dt.owners || []);
        } else if (Array.isArray(t.owners) && Array.isArray(dt.owners)) {
          t.owners.forEach((o) => {
            const defO = dt.owners.find((x) => x.photoUrl === o.photoUrl || (x.name && o.name && x.name.toLowerCase() === o.name.toLowerCase()));
            if (defO && defO.crop) o.crop = clone(defO.crop);
          });
        }
      });
      if (parsed.auction.ownersScroll === undefined) parsed.auction.ownersScroll = true;
      if (!parsed.auction.ownersScrollSec) parsed.auction.ownersScrollSec = 12;
      parsed.auction.ownersVersion = 3;
    }
    if (parsed.auction.ownersScroll === undefined) parsed.auction.ownersScroll = true;
    if (!parsed.auction.ownersScrollVersion || parsed.auction.ownersScrollVersion < 4) {
      parsed.auction.ownersScrollSec = 10;
      parsed.auction.ownersScrollVersion = 4;
    }
    if (!parsed.auction.ownersScrollSec) parsed.auction.ownersScrollSec = 10;
    if (!parsed.auction.teamCodesVersion || parsed.auction.teamCodesVersion < 1) {
      const codeById = { T01: "SSK", T02: "SSC", T03: "RD", T04: "PH", T05: "MSDK", T06: "DD", T07: "CL", T08: "BM" };
      (parsed.teams || []).forEach((t) => {
        if (codeById[t.id]) t.code = codeById[t.id];
      });
      if (Array.isArray(parsed.auction.bidTrail)) {
        parsed.auction.bidTrail.forEach((b) => {
          if (b && codeById[b.teamId]) b.teamCode = codeById[b.teamId];
        });
      }
      if (parsed.auction.lastSoldInfo && codeById[parsed.auction.lastSoldInfo.teamId]) {
        parsed.auction.lastSoldInfo.teamCode = codeById[parsed.auction.lastSoldInfo.teamId];
      }
      parsed.auction.teamCodesVersion = 1;
    }
    parsed.players.forEach((p) => {
      if (!p.crop) p.crop = { ...DEFAULT_CROP };
    });
    return parsed;
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) {
        const init = createInitialState();
        saveState(init, false);
        return init;
      }
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.players || !parsed.teams || !parsed.auction) {
        const init = createInitialState();
        saveState(init, false);
        return init;
      }
      return normalizeLoadedState(parsed);
    } catch (e) {
      return createInitialState();
    }
  }

  function getSyncStatus() {
    if (_fbConnected) return { mode: "firebase", label: `☁️ Cloud Live (${_fbRoom})`, room: _fbRoom, databaseURL: _fbUrl, error: "" };
    if (_fbEnabled && _fbError) return { mode: "firebase-error", label: "⚠️ Cloud Sync Error", room: _fbRoom, databaseURL: _fbUrl, error: _fbError };
    if (_fbEnabled) return { mode: "connecting", label: "☁️ Connecting…", room: _fbRoom, databaseURL: _fbUrl, error: "" };
    if (_syncOnline) return { mode: "lan", label: "📶 Wi-Fi Live", room: "", databaseURL: "", error: "" };
    return { mode: "local", label: "💻 Local Only", room: "", databaseURL: "", error: "" };
  }

  function emitSyncStatus() {
    const st = getSyncStatus();
    _syncListeners.forEach((fn) => {
      try {
        fn(st);
      } catch (e) {}
    });
  }

  function onSyncStatus(fn) {
    if (typeof fn !== "function") return;
    _syncListeners.push(fn);
    try {
      fn(getSyncStatus());
    } catch (e) {}
  }

  function isValidFirebaseUrl(url) {
    if (!url || typeof url !== "string") return false;
    try {
      const u = new URL(url.trim());
      if (u.protocol !== "https:") return false;
      return u.hostname.endsWith(".firebaseio.com") || u.hostname.endsWith(".firebasedatabase.app");
    } catch (e) {
      return false;
    }
  }

  function sanitizeRoom(room) {
    const r = String(room || "kbpl-season-1").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
    return r || "kbpl-season-1";
  }

  function cleanDatabaseUrl(url) {
    try {
      const u = new URL(String(url || "").trim());
      return `${u.protocol}//${u.host}`;
    } catch (e) {
      return "";
    }
  }

  function getFirebaseConfig() {
    // 1. Check shareable URL params (?fb=<databaseURL>&room=<room>)
    try {
      const params = new URLSearchParams(location.search);
      const urlParam = params.get("fb");
      if (urlParam && isValidFirebaseUrl(urlParam)) {
        const cfg = {
          databaseURL: cleanDatabaseUrl(urlParam),
          room: sanitizeRoom(params.get("room") || "kbpl-season-1"),
        };
        try {
          localStorage.setItem(FB_STORAGE_KEY, JSON.stringify(cfg));
        } catch (e) {}
        return cfg;
      }
    } catch (e) {}

    // 2. Check localStorage override (set in Admin Setup -> Cloud Sync)
    try {
      const saved = JSON.parse(localStorage.getItem(FB_STORAGE_KEY) || "null");
      if (saved && isValidFirebaseUrl(saved.databaseURL)) {
        return {
          ...saved,
          databaseURL: cleanDatabaseUrl(saved.databaseURL),
          room: sanitizeRoom(saved.room),
        };
      }
    } catch (e) {}

    // 3. Check repo default (assets/firebase-config.js)
    const def = window.KBPL_FIREBASE_CONFIG;
    if (def && isValidFirebaseUrl(def.databaseURL)) {
      return {
        ...def,
        databaseURL: cleanDatabaseUrl(def.databaseURL),
        room: sanitizeRoom(def.room),
      };
    }

    return { databaseURL: "", room: "kbpl-season-1" };
  }

  function setFirebaseConfig(cfg) {
    if (!cfg || !isValidFirebaseUrl(cfg.databaseURL)) {
      return { ok: false, reason: "Enter a valid Firebase Realtime Database HTTPS URL (ending in .firebaseio.com or .firebasedatabase.app)." };
    }
    const clean = {
      ...cfg,
      databaseURL: cleanDatabaseUrl(cfg.databaseURL),
      room: sanitizeRoom(cfg.room),
    };
    try {
      localStorage.setItem(FB_STORAGE_KEY, JSON.stringify(clean));
    } catch (e) {}
    return { ok: true, config: clean };
  }

  function clearFirebaseConfig() {
    try {
      localStorage.removeItem(FB_STORAGE_KEY);
    } catch (e) {}
    _fbEnabled = false;
    _fbConnected = false;
    _fbError = "";
    emitSyncStatus();
  }

  function buildCloudPayload(state) {
    // Strip heavy undo history (saves ~90% free-tier bandwidth!) and keep last 25 log lines
    const shallowAuction = { ...state.auction };
    const ts = shallowAuction.updatedAt || Date.now();
    return {
      event: state.event,
      rules: state.rules,
      teams: state.teams,
      sets: state.sets || [],
      prizePool: state.prizePool || [],
      sponsors: state.sponsors || [],
      players: state.players || [],
      auction: shallowAuction,
      log: (state.log || []).slice(0, 25),
      _meta: {
        updatedAt: ts,
        from: _clientId,
      },
    };
  }

  function pushToFirebase(state) {
    if (!_fbRef || !_fbEnabled) return;
    const payload = buildCloudPayload(state);
    const sig = `${payload._meta.updatedAt}:${_clientId}`;
    _fbLastWrittenSeq = sig;
    _fbPendingWrites++;
    _fbRef
      .set(payload)
      .then(() => {
        _fbError = "";
        _fbConnected = true;
        emitSyncStatus();
      })
      .catch((err) => {
        _fbError = (err && err.message) || "Write failed (check Firebase Realtime Database Rules)";
        emitSyncStatus();
      })
      .finally(() => {
        _fbPendingWrites = Math.max(0, _fbPendingWrites - 1);
      });
  }

  function loadScriptOnce(src) {
    return new Promise((resolve, reject) => {
      if (document.querySelector(`script[src="${src}"]`)) {
        resolve();
        return;
      }
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.appendChild(s);
    });
  }

  function initFirebaseSync(callback) {
    const cfg = getFirebaseConfig();
    if (!cfg || !cfg.databaseURL || _fbInitStarted) return;
    _fbInitStarted = true;
    _fbEnabled = true;
    _fbUrl = cfg.databaseURL;
    _fbRoom = cfg.room;
    emitSyncStatus();

    const base = `https://www.gstatic.com/firebasejs/${FB_SDK_VERSION}`;
    loadScriptOnce(`${base}/firebase-app-compat.js`)
      .then(() => loadScriptOnce(`${base}/firebase-database-compat.js`))
      .then(() => {
        if (!window.firebase) throw new Error("Firebase SDK unavailable");
        const appCfg = {
          databaseURL: cfg.databaseURL,
        };
        if (cfg.apiKey) appCfg.apiKey = cfg.apiKey;
        if (cfg.authDomain) appCfg.authDomain = cfg.authDomain;
        if (cfg.projectId) appCfg.projectId = cfg.projectId;
        const app = window.firebase.apps && window.firebase.apps.length
          ? window.firebase.app()
          : window.firebase.initializeApp(appCfg);
        _fbDb = window.firebase.database(app);
        _fbRef = _fbDb.ref(`kbpl/${_fbRoom}/state`);

        // Connection status indicator
        _fbDb.ref(".info/connected").on("value", (snap) => {
          _fbConnected = !!snap.val();
          if (_fbConnected) _fbError = "";
          emitSyncStatus();
        });

        _fbRef.on(
          "value",
          (snap) => {
            const remote = snap.val();
            if (!remote || !remote.players || !remote.teams || !remote.auction) {
              // Room is empty in Firebase — only seed if this device actually has auction state
              const local = loadState();
              if (local.auction.activePlayerId || (local.log && local.log.length > 0) || local.players.some((p) => p.status !== "Available")) {
                pushToFirebase(local);
              }
              return;
            }
            const meta = remote._meta || {};
            const sig = `${meta.updatedAt || 0}:${meta.from || ""}`;
            if (_fbPendingWrites > 0 || (meta.from === _clientId && sig === _fbLastWrittenSeq)) {
              return;
            }
            // Preserve local undo history on this device so operator Undo still works!
            const localExisting = loadState();
            const merged = normalizeLoadedState({
              ...remote,
              history: Array.isArray(localExisting.history) ? localExisting.history : [],
              log: Array.isArray(remote.log) ? remote.log : [],
            });
            delete merged._meta;
            _lastRemoteTs = (merged.auction && merged.auction.updatedAt) || Date.now();
            try {
              localStorage.setItem(STORAGE_KEY, JSON.stringify(merged));
            } catch (e) {}
            _fbConnected = true;
            _fbError = "";
            emitSyncStatus();
            callback(merged);
          },
          (err) => {
            _fbError = (err && err.message) || "Permission denied (check Firebase rules)";
            emitSyncStatus();
          }
        );
      })
      .catch((err) => {
        _fbError = (err && err.message) || "Could not connect to Firebase";
        emitSyncStatus();
      });
  }

  function pushToServer(state) {
    if (!IS_HTTP || IS_STATIC_HOST) return;
    const raw = JSON.stringify(state);
    _lastServerRaw = raw;
    _pendingPushes++;
    fetch("/api/state", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: raw,
    })
      .then((r) => {
        if (r.ok) {
          _syncOnline = true;
          emitSyncStatus();
        }
      })
      .catch(() => {})
      .finally(() => {
        _pendingPushes = Math.max(0, _pendingPushes - 1);
      });
  }

  function saveState(state, broadcast = true) {
    state.auction.updatedAt = Date.now();
    if (broadcast) {
      _lastRemoteTs = state.auction.updatedAt;
    }
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.warn("Storage write failed:", e);
    }
    if (broadcast) {
      if (channel) {
        try {
          channel.postMessage({ type: "STATE_UPDATE", ts: state.auction.updatedAt, from: _clientId });
        } catch (e) {}
      }
      if (_fbEnabled && _fbRef) pushToFirebase(state);
      if (_syncOnline) pushToServer(state);
    }
  }

  function formatPts(num) {
    return Number(num || 0).toLocaleString("en-IN");
  }

  function extractDriveId(url) {
    if (!url) return "";
    const m1 = url.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
    if (m1) return m1[1];
    const m2 = url.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    if (m2) return m2[1];
    return "";
  }

  function normalizePhotoUrl(url) {
    if (!url) return "";
    const trimmed = url.trim();
    const id = extractDriveId(trimmed);
    return id ? `https://drive.google.com/thumbnail?id=${id}&sz=w1000` : trimmed;
  }

  function getCrop(p) {
    const c = (p && p.crop) || DEFAULT_CROP;
    return {
      zoom: Math.min(3, Math.max(1, Number(c.zoom) || DEFAULT_CROP.zoom)),
      x: Math.min(100, Math.max(0, Number(c.x ?? DEFAULT_CROP.x))),
      y: Math.min(100, Math.max(0, Number(c.y ?? DEFAULT_CROP.y))),
    };
  }

  function getPhotoImgStyle(p) {
    const c = getCrop(p);
    return `object-fit:cover;object-position:${c.x}% ${c.y}%;transform:scale(${c.zoom});transform-origin:${c.x}% ${c.y}%;`;
  }

  function renderPhotoHTML(p, frameClass = "", initialsPx = 56, usePhoto = true) {
    const ini = initials(p && p.name);
    const imgStyle = getPhotoImgStyle(p);
    if (usePhoto && p && p.photoUrl) {
      const safeAlt = String(p.name || "").replace(/"/g, "&quot;");
      return `<div class="photo-frame ${frameClass}"><img src="${p.photoUrl}" alt="${safeAlt}" loading="lazy" decoding="async" referrerpolicy="no-referrer" style="${imgStyle}" onerror="var p=this.parentNode;if(p){p.innerHTML='<span class=\\'photo-initials\\' style=\\'font-size:${initialsPx}px\\'>${ini}</span>';}" /></div>`;
    }
    return `<div class="photo-frame ${frameClass}"><span class="photo-initials" style="font-size:${initialsPx}px">${ini}</span></div>`;
  }

  function renderTeamLogoHTML(team, extraClass = "", sizePx = 0) {
    if (!team) return "";
    const color = team.color || "#f4b400";
    const code = String(team.code || initials(team.name || "TM")).slice(0, 4).toUpperCase();
    const safeAlt = String(team.name || code).replace(/"/g, "&quot;");
    const sizeStyle = sizePx ? `width:${sizePx}px;height:${sizePx}px;` : "";
    if (team.logoUrl) {
      return `<span class="team-logo-wrap ${extraClass}" style="${sizeStyle}border-color:${color}"><img src="${team.logoUrl}" alt="${safeAlt}" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="var p=this.parentNode;if(p){p.innerHTML='<span class=\\'team-logo-fallback\\' style=\\'background:${color}\\'>${code}</span>';}" /></span>`;
    }
    return `<span class="team-logo-wrap ${extraClass}" style="${sizeStyle}border-color:${color}"><span class="team-logo-fallback" style="background:${color}">${code}</span></span>`;
  }

  function getTeamOwners(team) {
    if (!team) return [];
    if (Array.isArray(team.owners) && team.owners.length) {
      return team.owners
        .filter((o) => o && (String(o.name || "").trim() || String(o.photoUrl || "").trim()))
        .map((o) => ({
          name: String(o.name || "").trim(),
          photoUrl: String(o.photoUrl || "").trim(),
          crop: o.crop && typeof o.crop === "object"
            ? {
                x: Math.min(100, Math.max(0, Number(o.crop.x ?? 50))),
                y: Math.min(100, Math.max(0, Number(o.crop.y ?? 28))),
                zoom: Math.min(3, Math.max(1, Number(o.crop.zoom) || 1)),
              }
            : { x: 50, y: 28, zoom: 1 },
        }));
    }
    const name = String(team.owner || "").trim();
    const photoUrl = String(team.ownerPhoto || "").trim();
    if (name || photoUrl) return [{ name, photoUrl, crop: { x: 50, y: 28, zoom: 1 } }];
    return [];
  }

  function ownerImgStyle(o) {
    const c = (o && o.crop) || { x: 50, y: 28, zoom: 1 };
    return `object-fit:cover;object-position:${c.x}% ${c.y}%;transform-origin:${c.x}% ${c.y}%;--own-zoom:${c.zoom};transform:scale(${c.zoom});`;
  }

  function renderOwnerAvatarsHTML(team, sizePx = 26, extraClass = "") {
    const owners = getTeamOwners(team);
    if (!owners.length) return "";
    const color = (team && team.color) || "#f4b400";
    const esc = (v) => String(v || "").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    const imgs = owners
      .map((o) => {
        const ini = initials(o.name || (team && team.name) || "OW");
        const safeAlt = esc(o.name || "Team Owner");
        const fontPx = Math.max(8, Math.round(sizePx * 0.36));
        if (o.photoUrl) {
          return `<span class="owner-avatar" style="width:${sizePx}px;height:${sizePx}px;border-color:${color}" title="${safeAlt}"><img src="${o.photoUrl}" alt="${safeAlt}" loading="lazy" decoding="async" referrerpolicy="no-referrer" style="${ownerImgStyle(o)}" onerror="var p=this.parentNode;if(p){p.innerHTML='<span class=\\'owner-avatar-fallback\\' style=\\'background:${color};font-size:${fontPx}px\\'>${ini}</span>';}" /></span>`;
        }
        return `<span class="owner-avatar" style="width:${sizePx}px;height:${sizePx}px;border-color:${color}" title="${safeAlt}"><span class="owner-avatar-fallback" style="background:${color};font-size:${fontPx}px">${ini}</span></span>`;
      })
      .join("");
    return `<span class="owner-avatars ${owners.length > 1 ? "multi" : ""} ${extraClass}">${imgs}</span>`;
  }

  function renderOwnerChipHTML(team, sizePx = 22, showLabel = false, extraClass = "") {
    const owners = getTeamOwners(team);
    if (!owners.length) return "";
    const esc = (v) => String(v || "").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    const nameText = String(team.owner || owners.map((o) => o.name).filter(Boolean).join(" & ")).trim();
    const labelHTML = showLabel ? `<span class="owner-chip-lbl">${owners.length > 1 ? "Owners" : "Owner"}</span>` : "";
    return `<span class="owner-chip ${extraClass}" title="${esc(nameText)}">${renderOwnerAvatarsHTML(team, sizePx)}${labelHTML}${nameText ? `<span class="owner-chip-name">${esc(nameText)}</span>` : ""}</span>`;
  }

  function initials(name) {
    if (!name) return "KB";
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  const ROLE_ICONS = {
    bat: `<svg viewBox="0 0 24 24" width="14" height="14" style="vertical-align:-2px;display:inline-block" aria-hidden="true"><rect x="10.2" y="2" width="3.6" height="7" rx="1" transform="rotate(38 12 12)" fill="#e8c391"/><rect x="8.8" y="8" width="6.4" height="13" rx="1.6" transform="rotate(38 12 12)" fill="#d4a056" stroke="#7c4d18" stroke-width="1"/></svg>`,
    bowl: `<svg viewBox="0 0 24 24" width="14" height="14" style="vertical-align:-2px;display:inline-block" aria-hidden="true"><circle cx="12" cy="12" r="9.5" fill="#d92b3a" stroke="#fff" stroke-opacity="0.7" stroke-width="1.2"/><path d="M7.5 4.8c2.6 4.2 2.6 10.2 0 14.4M16.5 4.8c-2.6 4.2-2.6 10.2 0 14.4" fill="none" stroke="#fff" stroke-width="1.3" stroke-dasharray="2 1.6"/></svg>`,
    ar: `<svg viewBox="0 0 24 24" width="14" height="14" style="vertical-align:-2px;display:inline-block" aria-hidden="true"><rect x="9.6" y="1.5" width="3.2" height="6.5" rx="1" transform="rotate(38 10 12)" fill="#e8c391"/><rect x="8.4" y="7" width="5.6" height="12" rx="1.4" transform="rotate(38 10 12)" fill="#d4a056" stroke="#7c4d18" stroke-width="0.9"/><circle cx="17" cy="17" r="5" fill="#d92b3a" stroke="#fff" stroke-width="1"/><path d="M14.2 13.4c1.6 2.2 1.6 5 0 7.2" fill="none" stroke="#fff" stroke-width="0.9" stroke-dasharray="1.3 1.1"/></svg>`,
    wk: `🧤`,
  };

  function skillIcon(skill) {
    const s = String(skill || "").toLowerCase();
    const hasBat = s.includes("batsman") || s.includes("batter");
    const hasBowl = s.includes("bowler");
    const hasWk = s.includes("wicket keeper") || s.includes("keeper") || s.includes("wk");
    if (hasBat && hasBowl) return ROLE_ICONS.ar;
    if (hasWk && !hasBowl) return ROLE_ICONS.wk;
    if (hasBowl) return ROLE_ICONS.bowl;
    if (hasBat) return ROLE_ICONS.bat;
    return "👤";
  }

  function computeTeamStats(state) {
    const { rules, teams, players } = state;
    const minSq = Number(rules.minSquad) || 11;
    const maxSq = Number(rules.maxSquad) || 11;
    const purse = Number(rules.teamPurse) || 100000;
    const basePts = Number(rules.basePoints) || 1000;

    return teams.map((team) => {
      const iconPlayers = players.filter((p) => p.teamId === team.id && p.status === "ICON");
      const soldPlayers = players.filter((p) => p.teamId === team.id && p.status === "Sold");
      const iconSpent = iconPlayers.reduce((s, p) => s + (Number(p.soldPoints) || 0), 0);
      const auctionSpent = soldPlayers.reduce((s, p) => s + (Number(p.soldPoints) || 0), 0);
      const spentTotal = iconSpent + auctionSpent;
      const remaining = purse - spentTotal;
      const pctLeft = purse > 0 ? Math.max(0, Math.min(100, (remaining / purse) * 100)) : 0;
      const squadCount = iconPlayers.length + soldPlayers.length;
      const needed = Math.max(0, minSq - squadCount);
      const isFull = squadCount >= maxSq;
      const maxAllowedBid = isFull ? 0 : Math.max(0, remaining);

      const squadAll = [...iconPlayers, ...soldPlayers];
      const skills = { Batter: 0, Bowler: 0, "All-rounder": 0, Keeper: 0 };
      squadAll.forEach((p) => {
        const s = String(p.skill || "").toLowerCase();
        const hasBat = s.includes("batsman") || s.includes("batter");
        const hasBowl = s.includes("bowler");
        const hasWk = s.includes("wicket keeper") || s.includes("keeper") || p.alsoWk;
        if (hasBat && hasBowl) skills["All-rounder"]++;
        else if (hasBowl) skills.Bowler++;
        else if (hasBat) skills.Batter++;
        if (hasWk) skills.Keeper++;
      });

      return {
        ...team,
        startingPurse: purse,
        iconPlayers,
        soldPlayers,
        squadAll,
        iconSpent,
        auctionSpent,
        spentTotal,
        remaining,
        pctLeft,
        squadCount,
        needed,
        isFull,
        maxAllowedBid,
        skills,
      };
    });
  }

  function getActivePlayer(state) {
    if (!state.auction.activePlayerId) return null;
    return state.players.find((p) => p.id === state.auction.activePlayerId) || null;
  }

  function getNextBidAmount(state) {
    const player = getActivePlayer(state);
    if (!player) return 0;
    const base = Math.max(Number(player.basePoints) || 0, Number(state.rules.basePoints) || 1000);
    if (!state.auction.leadingTeamId || state.auction.currentBid <= 0) {
      return base;
    }
    const inc =
      state.auction.currentBid < Number(state.rules.bidSwitchAt)
        ? Number(state.rules.bidInc1)
        : Number(state.rules.bidInc2);
    return state.auction.currentBid + (inc || 500);
  }

  function pushHistory(state) {
    const snap = {
      players: clone(state.players),
      auction: clone(state.auction),
    };
    state.history.push(snap);
    if (state.history.length > 50) state.history.shift();
  }

  function addLog(state, text, type = "info") {
    const t = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    state.log.unshift({ time: t, text, type });
    if (state.log.length > 100) state.log.pop();
  }

  function selectPlayer(state, playerId) {
    const p = state.players.find((x) => x.id === playerId);
    if (!p) return state;
    pushHistory(state);
    state.auction.activePlayerId = p.id;
    state.auction.currentBid = Math.max(Number(p.basePoints) || 0, Number(state.rules.basePoints) || 1000);
    state.auction.leadingTeamId = null;
    state.auction.bidTrail = [];
    state.auction.phase = "bidding";
    state.auction.lastSoldInfo = null;
    state.auction.playerSequence = (state.auction.playerSequence || 0) + 1;
    if (state.auction.displayMode === "hide") state.auction.displayMode = "live";
    addLog(state, `Loaded ${p.name} (Base ${formatPts(state.auction.currentBid)})`, "load");
    saveState(state);
    return state;
  }

  function placeBid(state, teamId) {
    const player = getActivePlayer(state);
    if (!player || state.auction.phase !== "bidding") return { ok: false, reason: "Select a player first." };
    const stats = computeTeamStats(state);
    const team = stats.find((t) => t.id === teamId);
    if (!team) return { ok: false, reason: "Team not found." };
    if (state.auction.leadingTeamId === teamId) return { ok: false, reason: "Already leading bid." };
    if (team.isFull) return { ok: false, reason: `${team.name} squad is FULL.` };

    const nextBid = getNextBidAmount(state);
    if (nextBid > team.remaining) {
      return { ok: false, reason: `Insufficient purse: ${team.name} has ${formatPts(team.remaining)} pts left.` };
    }

    pushHistory(state);
    state.auction.currentBid = nextBid;
    state.auction.leadingTeamId = teamId;
    if (!state.auction.bidTrail) state.auction.bidTrail = [];
    state.auction.bidTrail.unshift({
      teamId: team.id,
      teamCode: team.code,
      teamName: team.name,
      color: team.color,
      amount: nextBid,
    });
    if (state.auction.bidTrail.length > 8) state.auction.bidTrail.pop();
    state.auction.bidSequence = (state.auction.bidSequence || 0) + 1;
    addLog(state, `${team.name} bid ${formatPts(nextBid)} for ${player.name}`, "bid");
    saveState(state);
    return { ok: true, amount: nextBid, team };
  }

  function markSold(state) {
    const player = getActivePlayer(state);
    if (!player || state.auction.phase !== "bidding" || !state.auction.leadingTeamId) {
      return { ok: false, reason: "No leading team bid yet." };
    }
    const team = state.teams.find((t) => t.id === state.auction.leadingTeamId);
    if (!team) return { ok: false, reason: "Team missing." };

    pushHistory(state);
    player.status = "Sold";
    player.teamId = team.id;
    player.soldPoints = state.auction.currentBid;
    state.auction.phase = "sold";
    state.auction.lastSoldInfo = {
      playerId: player.id,
      playerName: player.name,
      playerSkill: player.skill,
      teamId: team.id,
      teamName: team.name,
      teamCode: team.code,
      teamColor: team.color,
      teamLogo: team.logoUrl || "",
      owner: team.owner || "",
      ownerPhoto: team.ownerPhoto || "",
      owners: getTeamOwners(team),
      points: player.soldPoints,
    };
    addLog(state, `SOLD! ${player.name} -> ${team.name} for ${formatPts(player.soldPoints)}`, "sold");
    saveState(state);
    return { ok: true };
  }

  function markUnsold(state) {
    const player = getActivePlayer(state);
    if (!player) return { ok: false, reason: "No active player." };
    pushHistory(state);
    player.status = "Unsold";
    player.teamId = "";
    player.soldPoints = 0;
    state.auction.phase = "unsold";
    state.auction.leadingTeamId = null;
    addLog(state, `UNSOLD: ${player.name}`, "unsold");
    saveState(state);
    return { ok: true };
  }

  function updatePlayerCrop(state, playerId, crop) {
    const p = state.players.find((x) => x.id === playerId);
    if (!p) return state;
    p.crop = {
      zoom: Math.min(3, Math.max(1, Number(crop.zoom) || 1.0)),
      x: Math.min(100, Math.max(0, Number(crop.x ?? 50))),
      y: Math.min(100, Math.max(0, Number(crop.y ?? 50))),
    };
    saveState(state);
    return state;
  }

  function assignIcon(state, playerId, teamId, points) {
    const player = state.players.find((p) => p.id === playerId);
    const team = state.teams.find((t) => t.id === teamId);
    if (!player || !team) return { ok: false, reason: "Select valid player and team." };
    const existingIcons = state.players.filter((p) => p.teamId === teamId && p.status === "ICON" && p.id !== playerId);
    const maxIcon = Number(state.rules.maxIconPerTeam) || 1;
    if (existingIcons.length >= maxIcon) {
      return { ok: false, reason: `${team.name} already has ${existingIcons.length} ICON player(s).` };
    }
    pushHistory(state);
    player.status = "ICON";
    player.teamId = teamId;
    player.soldPoints = Math.max(0, Number(points) || 0);
    addLog(state, `ICON: ${player.name} -> ${team.name} (${formatPts(player.soldPoints)})`, "icon");
    saveState(state);
    return { ok: true };
  }

  function undo(state) {
    if (!state.history || state.history.length === 0) {
      return { ok: false, reason: "Nothing to undo." };
    }
    const prev = state.history.pop();
    state.players = prev.players;
    state.auction = prev.auction;
    addLog(state, "UNDO: Reverted last action", "undo");
    saveState(state);
    return { ok: true };
  }

  function setDisplayMode(state, mode) {
    state.auction.displayMode = mode;
    if (mode !== "teamSquad") state.auction.prevDisplayMode = mode;
    saveState(state);
    return state;
  }

  function showTeamSquad(state, teamId) {
    if (!teamId || !state.teams.some((t) => t.id === teamId)) return state;
    if (state.auction.displayMode !== "teamSquad") {
      state.auction.prevDisplayMode = state.auction.displayMode || "live";
    }
    state.auction.selectedTeamId = teamId;
    state.auction.displayMode = "teamSquad";
    saveState(state);
    return state;
  }

  function closeTeamSquad(state) {
    const prev = state.auction.prevDisplayMode;
    state.auction.displayMode = prev && prev !== "teamSquad" ? prev : "live";
    state.auction.selectedTeamId = null;
    saveState(state);
    return state;
  }

  function shortRoleTag(p) {
    const s = String((p && p.skill) || "").toLowerCase();
    const hasBat = s.includes("batsman") || s.includes("batter");
    const hasBowl = s.includes("bowler");
    const hasWk = s.includes("wicket keeper") || s.includes("keeper") || s.includes("wk") || !!(p && p.alsoWk);
    if (hasBat && hasBowl) return hasWk ? "AR·WK" : "AR";
    if (hasWk && !hasBowl) return "WK";
    if (hasBowl) return hasWk ? "BWL·WK" : "BOWL";
    if (hasBat) return "BAT";
    return "PLR";
  }

  function getContrastText(hex) {
    const clean = String(hex || "").replace("#", "");
    if (clean.length !== 6) return "#ffffff";
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    const yiq = (r * 299 + g * 587 + b * 114) / 1000;
    return yiq >= 165 ? "#140724" : "#ffffff";
  }

  function renderTeamSquadBroadcastHTML(state, teamId) {
    const tStats = computeTeamStats(state);
    const team = tStats.find((t) => t.id === teamId) || tStats[0];
    if (!team) return "";
    const roster = [...team.squadAll].sort((a, b) => {
      if (a.status === "ICON" && b.status !== "ICON") return -1;
      if (b.status === "ICON" && a.status !== "ICON") return 1;
      return (Number(b.soldPoints) || 0) - (Number(a.soldPoints) || 0);
    });
    const maxSq = Number(state.rules.maxSquad) || 11;
    const textCol = getContrastText(team.color);
    const cols = roster.length > 12 ? 5 : 4;
    const rows = Math.min(5, Math.max(2, Math.ceil(Math.max(1, roster.length) / cols)));
    const gridClasses = `tsq-grid ${cols === 5 ? "cols-5" : ""} rows-${rows}`;

    const cardsHTML = roster
      .map((sp) => {
        const isIcon = sp.status === "ICON";
        const tag = shortRoleTag(sp);
        const safeName = String(sp.name || "").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        return `
          <div class="tsq-card ${isIcon ? "is-icon" : ""}">
            <div class="tsq-photo-col">
              ${renderPhotoHTML(sp, "tsq-photo-frame", 28)}
              <div class="tsq-role-tag">${tag}</div>
            </div>
            <div class="tsq-info-col">
              <div class="tsq-name-wrap">
                ${isIcon ? `<span class="tsq-icon-chip">★ ICON</span>` : ""}
                <div class="tsq-pname">${safeName}</div>
              </div>
              <div class="tsq-foot">
                <span class="tsq-skill-ico" title="${String(sp.skill || "").replace(/"/g, "&quot;")}">${skillIcon(sp.skill)}</span>
              </div>
            </div>
          </div>
        `;
      })
      .join("");

    const switcherHTML = tStats
      .map(
        (t) => `
        <button type="button" class="tsq-sw-btn ${t.id === team.id ? "active" : ""}" onclick="KBPL_openTeamSquad('${t.id}')" title="Show ${String(t.name).replace(/"/g, "&quot;")} Squad">
          ${renderTeamLogoHTML(t, "", 20)}
          <span>${t.code}</span>
        </button>
      `
      )
      .join("");

    return `
      <div class="tsq-shell anim-up">
        <div class="tsq-top-controls">
          <div class="tsq-left-ctrl">
            <button type="button" class="tsq-back-btn" onclick="KBPL_closeTeamSquad()">← Back</button>
          </div>
          <div class="tsq-header-stack">
            <div class="tsq-banner" style="background:${team.color};color:${textCol}">
              ${renderTeamLogoHTML(team, "tsq-banner-logo", 46)}
              <div class="tsq-banner-name">${team.name}</div>
            </div>
            <div class="tsq-sub-bar">SQUAD</div>
          </div>
          <div class="tsq-right-ctrl">
            <span class="tsq-stat-chip">SQUAD <strong>${team.squadCount}/${maxSq}</strong></span>
          </div>
        </div>

        <div class="tsq-panel">
          ${
            roster.length
              ? `<div class="${gridClasses}">${cardsHTML}</div>`
              : `
                <div class="tsq-empty">
                  <div class="tsq-empty-title">No players in ${team.name} yet</div>
                  <div class="tsq-empty-sub">Slots Open: ${maxSq}</div>
                </div>
              `
          }
        </div>

        <div class="tsq-switcher">${switcherHTML}</div>
      </div>
    `;
  }

  function renderTopBuysHTML(state, limit = 10) {
    const tMap = {};
    (state.teams || []).forEach((t) => (tMap[t.id] = t));
    const top = (state.players || [])
      .filter((x) => (x.status === "Sold" || x.status === "ICON") && Number(x.soldPoints) > 0)
      .sort((a, b) => {
        const diff = (Number(b.soldPoints) || 0) - (Number(a.soldPoints) || 0);
        if (diff !== 0) return diff;
        if (a.status !== b.status) return a.status === "Sold" ? -1 : 1;
        return String(a.name || "").localeCompare(String(b.name || ""));
      })
      .slice(0, limit);

    const medals = ["🥇", "🥈", "🥉"];
    const esc = (v) => String(v || "").replace(/</g, "&lt;").replace(/>/g, "&gt;");

    if (!top.length) {
      return `
        <div class="slide-wrap anim-up">
          <div class="slide-title">Top ${limit} Auction Picks</div>
          <div style="text-align:center;font-size:clamp(22px,2.4vw,32px);color:var(--muted);padding:40px 16px">Waiting for first sale…</div>
        </div>
      `;
    }

    const leftCol = top.slice(0, 5);
    const rightCol = top.slice(5, 10);

    function renderRow(x, rank) {
      const team = tMap[x.teamId];
      const tColor = (team && team.color) || "#f4b400";
      const isTop3 = rank <= 3;
      const isIcon = x.status === "ICON";
      const clickAttr = team ? `onclick="KBPL_openTeamSquad('${team.id}')" title="Click to view ${String(team.name).replace(/"/g, "&quot;")} squad"` : "";
      return `
        <div class="top10-row ${isTop3 ? `top-${rank}` : ""} ${team ? "team-clickable" : ""}" style="border-left-color:${tColor}" ${clickAttr}>
          <div class="top10-rank ${isTop3 ? `rank-${rank}` : ""}">${medals[rank - 1] || `#${rank}`}</div>
          ${renderPhotoHTML(x, "top10-photo", 18)}
          <div class="top10-info">
            <div class="top10-name-line">
              <span class="top10-name">${esc(x.name)}</span>
              <span class="top10-chip ${isIcon ? "chip-icon" : "chip-sold"}">${isIcon ? "ICON" : "SOLD"}</span>
            </div>
            <div class="top10-meta">
              ${team ? renderTeamLogoHTML(team, "", 18) : ""}
              <span class="top10-team">${esc(team ? team.name : "—")}</span>
              <span class="top10-sep">·</span>
              <span class="top10-skill">${skillIcon(x.skill)} ${esc(shortRoleTag(x))}</span>
            </div>
          </div>
          <div class="top10-pts">${formatPts(x.soldPoints)}</div>
        </div>
      `;
    }

    return `
      <div class="top10-wrap anim-up">
        <div class="top10-title">
          <span>Top ${limit} Auction Picks</span>
          <span class="top10-sub">Highest to Lowest Points</span>
        </div>
        <div class="top10-cols">
          <div class="top10-col">${leftCol.map((x, i) => renderRow(x, i + 1)).join("")}</div>
          <div class="top10-col">${rightCol.map((x, i) => renderRow(x, i + 6)).join("")}</div>
        </div>
      </div>
    `;
  }

  function renderTeamOwnersHTML(state) {
    const tStats = computeTeamStats(state);
    const leagueTitle = (state.event && state.event.leagueName) || "KBPL";
    const season = (state.event && state.event.season) || "Season 1";
    const esc = (v) => String(v || "").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

    const scrollOn = !state.auction || state.auction.ownersScroll !== false;
    const scrollSec = Math.min(60, Math.max(6, Number((state.auction && state.auction.ownersScrollSec) || 10)));

    const cardList = tStats.map((t, i) => {
      const owners = getTeamOwners(t);
      const isMulti = owners.length > 1;
      const textCol = getContrastText(t.color);
      const ownerDisplay = String(t.owner || owners.map((o) => o.name).filter(Boolean).join(" & ") || "Owner TBA").trim();
      const roleLabel = isMulti ? "CO-OWNERS" : "OWNER";
      const delayMs = (i % 4) * 75;

      let photoStageHTML = "";
      if (!owners.length) {
        photoStageHTML = `
          <div class="own-photo-single own-photo-empty" style="--tc:${t.color}">
            <span class="own-initials">${initials(t.name)}</span>
          </div>
        `;
      } else if (isMulti) {
        photoStageHTML = `
          <div class="own-photo-split">
            ${owners
              .slice(0, 2)
              .map((o) => {
                const ini = initials(o.name || t.name);
                const safeAlt = esc(o.name || "Co-owner");
                if (o.photoUrl) {
                  return `
                    <div class="own-split-cell" title="${safeAlt}">
                      <img src="${o.photoUrl}" alt="${safeAlt}" loading="eager" decoding="async" referrerpolicy="no-referrer" style="${ownerImgStyle(o)}" onerror="var p=this.parentNode;if(p){p.innerHTML='<span class=\\'own-initials\\'>${ini}</span>';}" />
                      <span class="own-split-tag">${esc(o.name)}</span>
                    </div>
                  `;
                }
                return `
                  <div class="own-split-cell own-photo-empty" title="${safeAlt}">
                    <span class="own-initials">${ini}</span>
                    <span class="own-split-tag">${esc(o.name)}</span>
                  </div>
                `;
              })
              .join("")}
          </div>
        `;
      } else {
        const o = owners[0];
        const ini = initials(o.name || t.name);
        const safeAlt = esc(o.name || "Owner");
        photoStageHTML = o.photoUrl
          ? `
            <div class="own-photo-single">
              <img src="${o.photoUrl}" alt="${safeAlt}" loading="eager" decoding="async" referrerpolicy="no-referrer" style="${ownerImgStyle(o)}" onerror="var p=this.parentNode;if(p){p.innerHTML='<span class=\\'own-initials\\'>${ini}</span>';}" />
            </div>
          `
          : `
            <div class="own-photo-single own-photo-empty">
              <span class="own-initials">${ini}</span>
            </div>
          `;
      }

      return `
        <div class="own-card" style="--tc:${t.color};--own-delay:${delayMs}ms;--own-wave-delay:${-(i * 0.55).toFixed(2)}s">
          <div class="own-photo-stage">
            ${photoStageHTML}
            <span class="own-role-chip">👑 ${roleLabel}</span>
            <span class="own-code-chip" style="background:${t.color};color:${textCol}">${esc(t.code)}</span>
            <div class="own-sheen"></div>
          </div>
          <div class="own-info">
            <div class="own-logo-side" style="border-color:${t.color};box-shadow:0 0 12px ${t.color}88">
              ${renderTeamLogoHTML(t, "own-logo-inner", 0)}
            </div>
            <div class="own-meta">
              <div class="own-name">${esc(ownerDisplay)}</div>
              <div class="own-team-bar" style="background:linear-gradient(90deg,${t.color},${t.color}dd);color:${textCol}">
                ${esc(t.name)}
              </div>
            </div>
          </div>
        </div>
      `;
    });

    if (scrollOn && cardList.length > 4) {
      const items = cardList.map((c) => `<div class="owners-obo-item">${c}</div>`).join("");
      const itemsDup = cardList.map((c) => `<div class="owners-obo-item" aria-hidden="true">${c}</div>`).join("");
      return `
        <div class="owners-wrap owners-scroll-mode">
          <div class="owners-title anim-up">
            <span>👑 ${esc(leagueTitle)} ${esc(season)} — Team Owners</span>
          </div>
          <div class="owners-viewport owners-obo-viewport" style="--own-scroll-dur:${scrollSec}s">
            <div class="owners-obo-track">
              ${items}
              ${itemsDup}
            </div>
          </div>
        </div>
      `;
    }

    return `
      <div class="owners-wrap">
        <div class="owners-title anim-up">
          <span>👑 ${esc(leagueTitle)} ${esc(season)} — Team Owners</span>
        </div>
        <div class="owners-grid">
          ${cardList.join("")}
        </div>
      </div>
    `;
  }

  function buildIntroOwnerCards(tStats, esc) {
    return tStats.map((t, i) => {
      const owners = getTeamOwners(t);
      const isMulti = owners.length > 1;
      const textCol = getContrastText(t.color);
      const ownerDisplay = String(t.owner || owners.map((o) => o.name).filter(Boolean).join(" & ") || "Owner TBA").trim();
      const roleLabel = isMulti ? "CO-OWNERS" : "TEAM OWNER";
      const total = Math.max(1, tStats.length);
      const delaySec = (i * 4).toFixed(2);
      const durSec = (total * 4).toFixed(2);

      let photoHTML = "";
      if (!owners.length) {
        photoHTML = `<div class="intro-own-photo-single own-photo-empty"><span class="own-initials">${initials(t.name)}</span></div>`;
      } else if (isMulti) {
        photoHTML = `
          <div class="intro-own-photo-split">
            ${owners.slice(0, 2).map((o) => {
              const ini = initials(o.name || t.name);
              const alt = esc(o.name || "Co-owner");
              return o.photoUrl
                ? `<div class="intro-own-split-cell"><img class="intro-own-bg-blur" src="${o.photoUrl}" alt="" aria-hidden="true" loading="eager" decoding="async" referrerpolicy="no-referrer" /><img class="intro-own-fg" src="${o.photoUrl}" alt="${alt}" loading="eager" decoding="async" referrerpolicy="no-referrer" onerror="var p=this.parentNode;if(p){p.innerHTML='<span class=\\'own-initials\\'>${ini}</span>';}" /><span class="intro-own-split-tag">${esc(o.name)}</span></div>`
                : `<div class="intro-own-split-cell own-photo-empty"><span class="own-initials">${ini}</span><span class="intro-own-split-tag">${esc(o.name)}</span></div>`;
            }).join("")}
          </div>
        `;
      } else {
        const o = owners[0];
        const ini = initials(o.name || t.name);
        const alt = esc(o.name || "Owner");
        photoHTML = o.photoUrl
          ? `<div class="intro-own-photo-single"><img class="intro-own-bg-blur" src="${o.photoUrl}" alt="" aria-hidden="true" loading="eager" decoding="async" referrerpolicy="no-referrer" /><img class="intro-own-fg" src="${o.photoUrl}" alt="${alt}" loading="eager" decoding="async" referrerpolicy="no-referrer" onerror="var p=this.parentNode;if(p){p.innerHTML='<span class=\\'own-initials\\'>${ini}</span>';}" /></div>`
          : `<div class="intro-own-photo-single own-photo-empty"><span class="own-initials">${ini}</span></div>`;
      }

      return `
        <div class="intro-own-slide" style="--tc:${t.color};--intro-dur:${durSec}s;--intro-off:${delaySec}s">
          <div class="intro-own-media">
            ${photoHTML}
            <div class="intro-own-vignette"></div>
            <span class="intro-own-role">👑 ${roleLabel}</span>
            <span class="intro-own-idx">${i + 1} / ${total}</span>
            <div class="own-sheen"></div>
            <div class="intro-own-progress"></div>
          </div>
          <div class="intro-own-foot">
            <div class="intro-own-logo" style="border-color:${t.color};box-shadow:0 0 14px ${t.color}88">
              ${renderTeamLogoHTML(t, "own-logo-inner", 0)}
            </div>
            <div class="intro-own-meta">
              <div class="intro-own-name">${esc(ownerDisplay)}</div>
              <div class="intro-own-team" style="background:linear-gradient(90deg,${t.color},${t.color}dd);color:${textCol}">${esc(t.name)}</div>
            </div>
            <span class="intro-own-code" style="border-color:${t.color};color:${t.color}">${esc(t.code)}</span>
          </div>
        </div>
      `;
    }).join("");
  }

  function buildIntroFranchiseCards(tStats, rules, esc) {
    const total = Math.max(1, tStats.length);
    const maxSq = rules.maxSquad || 11;
    return tStats.map((t, i) => {
      const textCol = getContrastText(t.color);
      const delaySec = (i * 4).toFixed(2);
      const durSec = (total * 4).toFixed(2);
      return `
        <div class="intro-own-slide intro-fran-slide" style="--tc:${t.color};--intro-dur:${durSec}s;--intro-off:${delaySec}s">
          <div class="intro-fran-stage">
            <div class="intro-fran-glow"></div>
            <div class="intro-fran-logo-wrap">
              <div class="intro-fran-ring"></div>
              <div class="intro-fran-logo" style="border-color:${t.color};box-shadow:0 0 26px ${t.color}99,0 12px 28px rgba(0,0,0,0.65)">
                ${renderTeamLogoHTML(t, "own-logo-inner", 0)}
              </div>
            </div>
            <div class="intro-fran-info">
              <div class="intro-fran-badges">
                <span class="intro-fran-chip">🏟️ FRANCHISE #${i + 1}</span>
                <span class="intro-fran-chip is-count">${i + 1} / ${total}</span>
              </div>
              <div class="intro-fran-name">${esc(t.name)}</div>
              <div class="intro-fran-code-bar" style="background:linear-gradient(90deg,${t.color},${t.color}dd);color:${textCol}">
                ${esc(t.code)} · SEASON 1 FRANCHISE
              </div>
              <div class="intro-fran-stats">
                <div class="intro-fran-pill">
                  <small>PURSE</small>
                  <strong>${formatPts(t.remaining)}</strong>
                </div>
                <div class="intro-fran-pill">
                  <small>SQUAD</small>
                  <strong>${t.squadCount} / ${maxSq}</strong>
                </div>
                <div class="intro-fran-pill">
                  <small>BASE BID</small>
                  <strong>${formatPts(rules.basePoints || 1000)}</strong>
                </div>
              </div>
            </div>
            <div class="own-sheen"></div>
            <div class="intro-own-progress"></div>
          </div>
        </div>
      `;
    }).join("");
  }

  function renderIntroOverlayHTML(state) {
    const tStats = computeTeamStats(state);
    const ev = state.event || {};
    const rules = state.rules || {};
    const leagueName = ev.leagueName || "KBPL";
    const fullName = ev.fullName || "Kavindapadi Box Premier League";
    const season = ev.season || "Season 1";
    const month = ev.tournamentMonth || "";
    const esc = (v) => String(v || "").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

    const prizeTotal = (state.prizePool || []).reduce((sum, pr) => {
      const n = Number(String(pr.amount || "").replace(/[^0-9]/g, ""));
      return sum + (Number.isFinite(n) ? n : 0);
    }, 0);
    const prizeLabel = prizeTotal > 0 ? `₹${prizeTotal.toLocaleString("en-IN")}` : "₹75,000";
    const cupsCount = (state.prizePool || []).length || 4;
    const prizeItems = (state.prizePool || []).slice(0, 4);
    const cups = ["🏆", "🥈", "🥉", "🏅"];

    const stats = [
      { icon: "🏟️", value: String(tStats.length || 8), label: "Franchises" },
      { icon: "🏏", value: String((state.players || []).length), label: "Players" },
      { icon: "🏆", value: prizeLabel, label: `+ ${cupsCount} Cups` },
      { icon: "💰", value: formatPts(rules.teamPurse || 100000), label: "Purse / Team" },
      { icon: "👥", value: `${rules.maxSquad || 11}`, label: "Squad Size" },
      { icon: "🎯", value: formatPts(rules.basePoints || 1000), label: "Base Points" },
    ];

    const ribbonItems = tStats.map((t) => {
      const owners = getTeamOwners(t);
      const isMulti = owners.length > 1;
      const ownerDisplay = String(t.owner || owners.map((o) => o.name).filter(Boolean).join(" & ") || "Owner TBA").trim();
      const avatarHTML = owners.length
        ? owners.slice(0, 2).map((o, oi) => {
            const ini = initials(o.name || t.name);
            const alt = esc(o.name || "Owner");
            const cls = isMulti ? `ov-intro-rib-own-img is-multi idx-${oi}` : "ov-intro-rib-own-img";
            return o.photoUrl
              ? `<span class="${cls}" style="border-color:${t.color}"><img src="${o.photoUrl}" alt="${alt}" loading="eager" decoding="async" referrerpolicy="no-referrer" style="${ownerImgStyle(o)}" onerror="this.parentNode.innerHTML='<span class=\\'own-initials\\' style=\\'font-size:16px\\'>${ini}</span>';" /></span>`
              : `<span class="${cls} own-photo-empty" style="border-color:${t.color}"><span class="own-initials" style="font-size:16px">${ini}</span></span>`;
          }).join("")
        : `<span class="ov-intro-rib-own-img own-photo-empty" style="border-color:${t.color}"><span class="own-initials" style="font-size:16px">${initials(t.name)}</span></span>`;

      return `
        <div class="ov-intro-rib-card team-clickable" onclick="if(window.KBPL_openTeamSquad)KBPL_openTeamSquad('${t.id}')" style="--tc:${t.color}" title="${esc(t.name)} — ${esc(ownerDisplay)}">
          <div class="ov-intro-rib-media${isMulti ? " is-multi" : ""}">
            ${avatarHTML}
            <span class="ov-intro-rib-logo-badge" style="border-color:${t.color}">${renderTeamLogoHTML(t, "", 0)}</span>
          </div>
          <div class="ov-intro-rib-info">
            <div class="ov-intro-rib-owner">👑 ${esc(ownerDisplay)}</div>
            <div class="ov-intro-rib-team">${esc(t.name)}</div>
          </div>
          <span class="ov-intro-rib-code" style="background:${t.color};color:${getContrastText(t.color)}">${esc(t.code)}</span>
        </div>
      `;
    }).join("");

    return `
      <div class="ov-bcast-grid">
        <div class="ov-cam-slot" id="slotFeed">
          <div class="ov-cam-tab">
            <span class="ov-cam-dot" style="background:#e53935;box-shadow:0 0 8px #e53935"></span>
            <span>Live Feed</span>
          </div>
        </div>
        <div class="ov-intro-col-right">
          <div class="ov-intro-banner ov-intro-banner-side">
            <img class="ov-intro-banner-logo" src="assets/kbpl-logo.jpg" alt="${esc(leagueName)}" />
            <div class="ov-intro-banner-text">
              <div class="ov-intro-kicker">
                <span class="intro-live-dot"></span>
                <span>${esc(leagueName)} ${esc(season)} · INTRO${month ? ` · ${esc(month)}` : ""}</span>
              </div>
              <div class="ov-intro-banner-title ov-intro-side-title">${esc(fullName)}</div>
            </div>
          </div>
          <div class="ov-intro-spotlight-box">
            <div class="ov-intro-box-head">
              <span>🏟️ FRANCHISE SHOWCASE</span>
              <span class="ov-intro-head-pill">${tStats.length} TEAMS</span>
            </div>
            <div class="intro-own-carousel">
              ${buildIntroFranchiseCards(tStats, rules, esc)}
            </div>
          </div>
          <div class="ov-intro-info-box">
            <div class="ov-intro-box-head">
              <span>⚡ AUCTION HIGHLIGHTS</span>
              <span class="ov-intro-head-pill">${esc(prizeLabel)}</span>
            </div>
            <div class="ov-intro-stats-grid">
              ${stats.map((s) => `
                <div class="ov-intro-stat">
                  <span class="ov-intro-stat-ico">${s.icon}</span>
                  <div class="ov-intro-stat-body">
                    <div class="ov-intro-stat-val tnum">${esc(s.value)}</div>
                    <div class="ov-intro-stat-lbl">${esc(s.label)}</div>
                  </div>
                </div>
              `).join("")}
            </div>
            <div class="ov-intro-prizes-row">
              ${prizeItems.map((pr, idx) => `
                <div class="ov-intro-pz-chip">
                  <span class="ov-intro-pz-cup">${cups[idx] || "🏆"}</span>
                  <div class="ov-intro-pz-txt">
                    <small>${idx === 0 ? "1st" : idx === 1 ? "2nd" : idx === 2 ? "3rd" : `${idx + 1}th`}</small>
                    <strong>${esc(pr.amount)}</strong>
                  </div>
                </div>
              `).join("")}
            </div>
          </div>
        </div>
      </div>
      <div class="lower-third ov-intro-lower">
        <div class="ov-intro-lower-brand">
          <img src="assets/kbpl-logo.jpg" alt="${esc(leagueName)}" class="ov-intro-lower-logo" />
          <div class="ov-intro-lower-meta">
            <span class="kbpl-badge badge-gold">${esc(leagueName)} ${esc(season)}</span>
            <div class="ov-intro-lower-title">Grand Live Auction</div>
            <div class="ov-intro-lower-sub">${tStats.length} Franchises · ${(state.players || []).length} Players · ${esc(prizeLabel)} + ${cupsCount} Cups</div>
          </div>
        </div>
        <div class="ov-intro-lower-divider"></div>
        <div class="ov-intro-rib-viewport ov-intro-lower-rib">
          <div class="ov-intro-rib-track">
            ${ribbonItems}
            ${ribbonItems}
          </div>
        </div>
      </div>
    `;
  }

  function renderIntroHTML(state) {
    const tStats = computeTeamStats(state);
    const ev = state.event || {};
    const rules = state.rules || {};
    const leagueName = ev.leagueName || "KBPL";
    const fullName = ev.fullName || "Kavindapadi Box Premier League";
    const season = ev.season || "Season 1";
    const month = ev.tournamentMonth || "";
    const esc = (v) => String(v || "").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

    const prizeTotal = (state.prizePool || []).reduce((sum, pr) => {
      const n = Number(String(pr.amount || "").replace(/[^0-9]/g, ""));
      return sum + (Number.isFinite(n) ? n : 0);
    }, 0);
    const prizeLabel = prizeTotal > 0 ? `₹${prizeTotal.toLocaleString("en-IN")}` : "₹75,000";
    const cupsCount = (state.prizePool || []).length || 4;

    const stats = [
      { icon: "🏟️", value: String(tStats.length || 8), label: "Franchises" },
      { icon: "🏏", value: String((state.players || []).length), label: "Players" },
      { icon: "🏆", value: `${prizeLabel}`, label: `+ ${cupsCount} Cups` },
      { icon: "💰", value: formatPts(rules.teamPurse || 100000), label: "Purse / Team" },
      { icon: "👥", value: `${rules.maxSquad || 11}`, label: "Squad Size" },
      { icon: "🎯", value: formatPts(rules.basePoints || 1000), label: "Base Points" },
    ];

    return `
      <div class="intro-wrap">
        <div class="intro-bg-glow"></div>
        <div class="intro-stage-grid">
          <div class="intro-stage-left anim-up">
            <div class="intro-hero">
              <div class="intro-logo-stage">
                <div class="intro-logo-ring"></div>
                <img class="intro-logo-img" src="assets/kbpl-logo.jpg" alt="${esc(leagueName)} Logo" />
              </div>
              <div class="intro-title-block">
                <div class="intro-kicker">
                  <span class="intro-live-dot"></span>
                  <span>${esc(leagueName)} ${esc(season)} · Live Player Auction${month ? ` · ${esc(month)}` : ""}</span>
                </div>
                <h1 class="intro-main-title">${esc(fullName)}</h1>
                <p class="intro-subtitle">Welcome to the grand auction stage — ${tStats.length || 8} franchises, ${(state.players || []).length} players, one championship trophy.</p>
              </div>
            </div>
            <div class="intro-stats-grid">
              ${stats
                .map(
                  (s, i) => `
                <div class="intro-stat-card" style="--intro-delay:${(i * 60)}ms">
                  <div class="intro-stat-icon">${s.icon}</div>
                  <div class="intro-stat-val tnum">${esc(s.value)}</div>
                  <div class="intro-stat-lbl">${esc(s.label)}</div>
                </div>
              `
                )
                .join("")}
            </div>
          </div>
          <div class="intro-stage-right anim-up">
            <div class="ov-intro-spotlight-box intro-stage-spotlight">
              <div class="ov-intro-box-head">
                <span>👑 FRANCHISE &amp; OWNER SPOTLIGHT</span>
                <span class="ov-intro-head-pill">${tStats.length} TEAMS</span>
              </div>
              <div class="intro-own-carousel">
                ${buildIntroOwnerCards(tStats, esc)}
              </div>
            </div>
          </div>
        </div>
        <div class="intro-teams-strip anim-up">
          ${tStats
            .map(
              (t, i) => `
            <div class="intro-team-chip team-clickable" onclick="if(window.KBPL_openTeamSquad)KBPL_openTeamSquad('${t.id}')" style="--tc:${t.color};--intro-delay:${(i * 45)}ms" title="${esc(t.name)}">
              <div class="intro-team-logo">${renderTeamLogoHTML(t, "", 0)}</div>
              <div class="intro-team-code">${esc(t.code)}</div>
            </div>
          `
            )
            .join("")}
        </div>
      </div>
    `;
  }

  const SFX = {
    ctx: null,
    getCtx() {
      if (!this.ctx) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (AC) this.ctx = new AC();
      }
      if (this.ctx && this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
      return this.ctx;
    },
    tone(freq, dur, type = "triangle", vol = 0.14, delay = 0) {
      const ctx = this.getCtx();
      if (!ctx) return;
      const now = ctx.currentTime + delay;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(vol, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + dur + 0.02);
    },
    bid(tier = 1) {
      const pitch = Math.min(1.38, 1 + (Math.max(1, tier) - 1) * 0.055);
      this.tone(540 * pitch, 0.08, "triangle", 0.14, 0);
      this.tone(860 * pitch, 0.12, "triangle", 0.11, 0.045);
      if (tier >= 4) {
        this.tone(1180 * pitch, 0.16, "sine", 0.08, 0.09);
      }
    },
    gavel() {
      this.tone(145, 0.08, "square", 0.2, 0);
      this.tone(92, 0.14, "sawtooth", 0.18, 0.02);
      this.tone(160, 0.06, "triangle", 0.16, 0.12);
      this.tone(84, 0.18, "sawtooth", 0.16, 0.13);
    },
    drumroll() {
      for (let i = 0; i < 12; i++) {
        const t = i * 0.055;
        this.tone(110 + i * 10, 0.05, "triangle", 0.08 + i * 0.008, t);
      }
      this.tone(523.25, 0.36, "sawtooth", 0.12, 0.7);
      this.tone(659.25, 0.42, "sawtooth", 0.11, 0.72);
    },
    fanfare() {
      this.tone(523.25, 0.22, "triangle", 0.16, 0);
      this.tone(659.25, 0.22, "triangle", 0.16, 0.14);
      this.tone(783.99, 0.26, "triangle", 0.18, 0.28);
      this.tone(1046.5, 0.65, "triangle", 0.2, 0.42);
      this.tone(783.99, 0.55, "sine", 0.12, 0.42);
    },
    horn() {
      this.tone(261.63, 0.48, "sawtooth", 0.13, 0);
      this.tone(329.63, 0.48, "sawtooth", 0.12, 0);
      this.tone(392.0, 0.52, "sawtooth", 0.13, 0.02);
      this.tone(523.25, 0.6, "triangle", 0.12, 0.04);
    },
    whoosh() {
      const ctx = this.getCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(160, now);
      osc.frequency.exponentialRampToValueAtTime(620, now + 0.16);
      osc.frequency.exponentialRampToValueAtTime(95, now + 0.36);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.08, now + 0.12);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.38);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.4);
    },
    fireworkPop() {
      this.tone(120 + Math.random() * 60, 0.14, "sawtooth", 0.08, 0);
      this.tone(1400 + Math.random() * 700, 0.07, "sine", 0.045, 0.02);
    },
    sold() {
      this.gavel();
      this.tone(523.25, 0.35, "triangle", 0.16, 0.16);
      this.tone(659.25, 0.35, "triangle", 0.16, 0.24);
      this.tone(783.99, 0.45, "triangle", 0.17, 0.32);
      this.tone(1046.5, 0.72, "triangle", 0.2, 0.4);
    },
    unsold() {
      this.tone(280, 0.18, "sawtooth", 0.09, 0);
      this.tone(195, 0.3, "sawtooth", 0.09, 0.15);
    },
    warn() {
      this.tone(220, 0.14, "square", 0.11, 0);
    },
  };

  function parseCSV(text) {
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      const next = text[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          field += '"';
          i++;
        } else if (ch === '"') inQuotes = false;
        else field += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ",") {
          row.push(field.trim());
          field = "";
        } else if (ch === "\n") {
          row.push(field.trim());
          if (row.some((c) => c !== "")) rows.push(row);
          row = [];
          field = "";
        } else if (ch !== "\r") field += ch;
      }
    }
    row.push(field.trim());
    if (row.some((c) => c !== "")) rows.push(row);
    return rows;
  }

  function exportSquadsCSV(state) {
    const teamMap = {};
    state.teams.forEach((t) => (teamMap[t.id] = t.name));
    const lines = [["Player ID", "Player Name", "Skill", "Box Team", "Set", "Status", "Assigned Team", "Points"].join(",")];
    state.players.forEach((p) => {
      const esc = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
      lines.push(
        [esc(p.id), esc(p.name), esc(p.skill), esc(p.boxTeam), esc(p.set), esc(p.status), esc(teamMap[p.teamId] || ""), esc(p.soldPoints || 0)].join(",")
      );
    });
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `KBPL_${state.event.season.replace(/\s+/g, "_")}_Squads.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function pullFromServer(callback) {
    if (!IS_HTTP || IS_STATIC_HOST) return;
    if (_pendingPushes > 0) return;
    const pushEpoch = _lastRemoteTs;
    fetch("/api/state", { cache: "no-store" })
      .then((r) => (r.ok ? r.text() : ""))
      .then((raw) => {
        if (_pendingPushes > 0 || (_hasPulledServer && pushEpoch !== _lastRemoteTs)) return;
        if (!raw || raw.trim() === "null") {
          // Server has no state yet — seed it with our local state once!
          pushToServer(loadState());
          return;
        }
        if (_hasPulledServer && raw === _lastServerRaw) return;
        const remote = JSON.parse(raw);
        if (!remote || !remote.players || !remote.teams || !remote.auction) return;
        const norm = normalizeLoadedState(remote);
        const remoteTs = norm.auction.updatedAt || 0;
        _hasPulledServer = true;
        _lastServerRaw = raw;
        _lastRemoteTs = remoteTs || Date.now();
        try {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(norm));
        } catch (e) {}
        callback(norm);
      })
      .catch(() => {});
  }

  function subscribe(callback) {
    if (channel) {
      channel.onmessage = () => callback(loadState());
    }
    window.addEventListener("storage", (e) => {
      if (e.key === STORAGE_KEY) callback(loadState());
    });
    // 1. Free Firebase Realtime Database cloud sync (works across Phone, TV, OBS, GitHub Pages!)
    initFirebaseSync(callback);
    // 2. Local Wi-Fi server.py sync (works offline on same Wi-Fi network)
    if (IS_HTTP && !IS_STATIC_HOST) {
      // Only enable live server sync when running via server.py (prevents 404 spam on GitHub Pages)
      fetch("/api/info", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((info) => {
          if (!info || !info.sync) return;
          _syncOnline = true;
          emitSyncStatus();
          if (!_fbEnabled) pullFromServer(callback);
          if ("EventSource" in window) {
            try {
              const es = new EventSource("/api/events");
              es.onmessage = (evt) => {
                try {
                  const msg = JSON.parse(evt.data);
                  if (msg && msg.type === "STATE_UPDATE" && !_fbEnabled) {
                    pullFromServer(callback);
                  }
                } catch (e) {}
              };
              es.onopen = () => {
                _syncOnline = true;
                emitSyncStatus();
                if (!_fbEnabled) pullFromServer(callback);
              };
            } catch (e) {}
          }
          // Safety fallback poll every 2.5s for Smart TV browsers that sleep EventSource
          setInterval(() => {
            if (!_fbEnabled) pullFromServer(callback);
          }, 2500);
        })
        .catch(() => {});
    }
  }

  window.KBPL = {
    STORAGE_KEY,
    DEFAULT_CROP,
    createInitialState,
    loadState,
    saveState,
    formatPts,
    normalizePhotoUrl,
    getCrop,
    getPhotoImgStyle,
    renderPhotoHTML,
    renderTeamLogoHTML,
    getTeamOwners,
    renderOwnerAvatarsHTML,
    renderOwnerChipHTML,
    initials,
    skillIcon,
    computeTeamStats,
    getActivePlayer,
    getNextBidAmount,
    selectPlayer,
    placeBid,
    markSold,
    markUnsold,
    updatePlayerCrop,
    assignIcon,
    undo,
    setDisplayMode,
    showTeamSquad,
    closeTeamSquad,
    setFxLevel(state, level) {
      const valid = ["off", "standard", "extreme", "god"];
      state.auction.fxLevel = valid.includes(level) ? level : "extreme";
      saveState(state);
      return state;
    },
    toggleHypeMode(state, active) {
      state.auction.hypeMode = typeof active === "boolean" ? active : !state.auction.hypeMode;
      saveState(state);
      return state;
    },
    setAutoBiddingWar(state, opts = {}) {
      if (typeof opts.enabled === "boolean") state.auction.autoBiddingWar = opts.enabled;
      if (opts.bids !== undefined) state.auction.biddingWarBids = Math.min(12, Math.max(2, Number(opts.bids) || 4));
      if (opts.amount !== undefined) state.auction.biddingWarAmount = Number(opts.amount);
      saveState(state);
      return state;
    },
    setStingerCycle(state, opts = {}) {
      if (typeof opts.enabled === "boolean") state.auction.autoStinger = opts.enabled;
      if (opts.intervalSec !== undefined) state.auction.stingerIntervalSec = Math.min(120, Math.max(3, Number(opts.intervalSec) || 20));
      if (opts.durationSec !== undefined) state.auction.stingerDurationSec = Math.min(10, Math.max(1, Number(opts.durationSec) || 3));
      state.auction.stingerVersion = 3;
      saveState(state);
      return state;
    },
    setOwnersScroll(state, opts = {}) {
      if (typeof opts.enabled === "boolean") state.auction.ownersScroll = opts.enabled;
      if (opts.sec !== undefined) state.auction.ownersScrollSec = Math.min(60, Math.max(6, Number(opts.sec) || 10));
      state.auction.ownersScrollVersion = 4;
      saveState(state);
      return state;
    },
    isBiddingWarActive(state) {
      const auc = (state && state.auction) || {};
      const rules = (state && state.rules) || {};
      const manual = !!auc.hypeMode;
      const autoEnabled = auc.autoBiddingWar !== false;
      const bidCount = (auc.bidTrail || []).length;
      const thresholdBids = Math.min(12, Math.max(2, Number(auc.biddingWarBids) || 4));
      const rawAmt = Number(auc.biddingWarAmount);
      const thresholdPts = rawAmt === -1 ? 0 : rawAmt > 0 ? rawAmt : Number(rules.bidSwitchAt || 10000);
      const isBidding = auc.phase === "bidding";
      const rapidBids = autoEnabled && isBidding && bidCount >= thresholdBids;
      const highBid = autoEnabled && isBidding && !!auc.leadingTeamId && thresholdPts > 0 && Number(auc.currentBid || 0) >= thresholdPts;
      const active = manual || rapidBids || highBid;
      const label = highBid ? "⚡ MEGA BID!" : "🔥 BIDDING WAR!";
      return { active, manual, autoEnabled, highBid, rapidBids, bidCount, thresholdBids, thresholdPts, label };
    },
    triggerFx(state, type, color = "#ffd95b") {
      state.auction.fxTrigger = {
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        type: String(type || "fireworks"),
        color: color || "#ffd95b",
        ts: Date.now(),
      };
      saveState(state);
      return state;
    },
    shortRoleTag,
    getContrastText,
    renderTeamSquadBroadcastHTML,
    renderTopBuysHTML,
    renderTeamOwnersHTML,
    renderIntroHTML,
    renderIntroOverlayHTML,
    parseCSV,
    exportSquadsCSV,
    subscribe,
    getSyncStatus,
    onSyncStatus,
    getFirebaseConfig,
    setFirebaseConfig,
    clearFirebaseConfig,
    pushCurrentStateToCloud() {
      if (!_fbRef || !_fbEnabled) return false;
      pushToFirebase(loadState());
      return true;
    },
    SFX,
    resetAll() {
      const init = createInitialState();
      saveState(init);
      return init;
    },
    resetBidsKeepSetup(state) {
      pushHistory(state);
      state.players.forEach((p) => {
        if (p.status !== "ICON") {
          p.status = "Available";
          p.teamId = "";
          p.soldPoints = 0;
        }
      });
      state.auction.activePlayerId = null;
      state.auction.currentBid = 0;
      state.auction.leadingTeamId = null;
      state.auction.bidTrail = [];
      state.auction.phase = "idle";
      state.auction.lastSoldInfo = null;
      addLog(state, "Reset auction bids (kept teams, players & ICONs)", "info");
      saveState(state);
      return state;
    },
  };
})();
