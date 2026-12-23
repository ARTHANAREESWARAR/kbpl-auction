// KBPL Live Auction Engine v2 (Face-focus crop, bid trail, live sync, Web Audio SFX)
(function () {
  const STORAGE_KEY = "kbpl_auction_state_v1";
  const CHANNEL_NAME = "kbpl_auction_live_v1";
  const channel = "BroadcastChannel" in window ? new BroadcastChannel(CHANNEL_NAME) : null;
  const IS_HTTP = location.protocol === "http:" || location.protocol === "https:";
  const IS_STATIC_HOST = location.hostname.endsWith("github.io");
  let _syncOnline = false;
  let _hasPulledServer = false;
  let _pendingPushes = 0;
  let _lastServerRaw = "";
  let _clientId = Math.random().toString(36).slice(2);
  let _lastRemoteTs = 0;

  const DEFAULT_CROP = { zoom: 1.22, x: 50, y: 18 };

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
        displayMode: "live", // live | player | teams | squads | topbuys | unsold | prize | sponsors | hide
        bidSequence: 0,
        playerSequence: 0,
        soundEnabled: true,
        updatedAt: Date.now(),
      },
      history: [],
      log: [],
    };
  }

  function normalizeLoadedState(parsed) {
    if (!parsed.auction.bidTrail) parsed.auction.bidTrail = [];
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
        if (r.ok) _syncOnline = true;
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

  function initials(name) {
    if (!name) return "KB";
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function skillIcon(skill) {
    if (skill === "Batter") return "🏏";
    if (skill === "Bowler") return "🎯";
    if (skill === "All-rounder") return "⚡";
    if (skill === "Keeper") return "🧤";
    return "👤";
  }

  function computeTeamStats(state) {
    const { rules, teams, players } = state;
    const minSq = Number(rules.minSquad) || 11;
    const maxSq = Number(rules.maxSquad) || 12;
    const purse = Number(rules.teamPurse) || 10000;
    const basePts = Number(rules.basePoints) || 100;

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
      const maxAllowedBid = isFull
        ? 0
        : needed > 0
          ? Math.max(0, remaining - (needed - 1) * basePts)
          : Math.max(0, remaining);

      const squadAll = [...iconPlayers, ...soldPlayers];
      const skills = { Batter: 0, Bowler: 0, "All-rounder": 0, Keeper: 0 };
      squadAll.forEach((p) => {
        if (skills[p.skill] !== undefined) skills[p.skill]++;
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
    const base = Math.max(Number(player.basePoints) || 0, Number(state.rules.basePoints) || 100);
    if (!state.auction.leadingTeamId || state.auction.currentBid <= 0) {
      return base;
    }
    const inc =
      state.auction.currentBid < Number(state.rules.bidSwitchAt)
        ? Number(state.rules.bidInc1)
        : Number(state.rules.bidInc2);
    return state.auction.currentBid + (inc || 100);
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
    state.auction.currentBid = Math.max(Number(p.basePoints) || 0, Number(state.rules.basePoints) || 100);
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
    if (nextBid > team.maxAllowedBid) {
      return { ok: false, reason: `Max bid lock: ${team.name} can bid up to ${formatPts(team.maxAllowedBid)}.` };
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
      teamName: team.name,
      teamCode: team.code,
      teamColor: team.color,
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
      zoom: Math.min(3, Math.max(1, Number(crop.zoom) || 1.22)),
      x: Math.min(100, Math.max(0, Number(crop.x ?? 50))),
      y: Math.min(100, Math.max(0, Number(crop.y ?? 18))),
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
    saveState(state);
    return state;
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
    bid() {
      this.tone(540, 0.08, "triangle", 0.13, 0);
      this.tone(860, 0.11, "triangle", 0.1, 0.045);
    },
    sold() {
      this.tone(175, 0.12, "square", 0.14, 0);
      this.tone(523.25, 0.35, "triangle", 0.15, 0.1);
      this.tone(659.25, 0.35, "triangle", 0.15, 0.18);
      this.tone(783.99, 0.45, "triangle", 0.16, 0.26);
      this.tone(1046.5, 0.65, "triangle", 0.18, 0.34);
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
    if (IS_HTTP && !IS_STATIC_HOST) {
      // Only enable live server sync when running via server.py (prevents 404 spam on GitHub Pages)
      fetch("/api/info", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((info) => {
          if (!info || !info.sync) return;
          _syncOnline = true;
          pullFromServer(callback);
          if ("EventSource" in window) {
            try {
              const es = new EventSource("/api/events");
              es.onmessage = (evt) => {
                try {
                  const msg = JSON.parse(evt.data);
                  if (msg && msg.type === "STATE_UPDATE") {
                    pullFromServer(callback);
                  }
                } catch (e) {}
              };
              es.onopen = () => {
                _syncOnline = true;
                pullFromServer(callback);
              };
            } catch (e) {}
          }
          // Safety fallback poll every 2.5s for Smart TV browsers that sleep EventSource
          setInterval(() => pullFromServer(callback), 2500);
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
    parseCSV,
    exportSquadsCSV,
    subscribe,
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
