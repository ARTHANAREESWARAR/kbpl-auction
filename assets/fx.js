// KBPL Extreme Broadcast Animation Engine (Canvas 2D + DOM Stingers + Physics Confetti/Fireworks)
(function () {
  const LEVELS = {
    off: { label: "Off", particles: 0, beams: false, embers: 0, confetti: 0, rockets: 0, shake: false, stinger: false, roll: false },
    standard: { label: "Standard", particles: 0.45, beams: false, embers: 18, confetti: 42, rockets: 0, shake: false, stinger: false, roll: true },
    extreme: { label: "Extreme", particles: 1.0, beams: true, embers: 44, confetti: 115, rockets: 4, shake: true, stinger: true, roll: true },
    god: { label: "God Mode", particles: 1.65, beams: true, embers: 76, confetti: 195, rockets: 8, shake: true, stinger: true, roll: true },
  };

  let _initialized = false;
  let _surface = "display";
  let _level = "extreme";
  let _hype = false;
  let _hypeColor = "#ffd95b";
  let _ambientVisible = true;
  let _getCutoutRects = null;

  let _ambCanvas = null, _ambCtx = null;
  let _burstCanvas = null, _burstCtx = null;
  let _stingerEl = null, _flashEl = null, _sweepEl = null, _hypeBorderEl = null;

  let _W = window.innerWidth, _H = window.innerHeight, _DPR = Math.min(window.devicePixelRatio || 1, 2);
  let _rafId = 0;
  let _lastTime = 0;
  let _elapsed = 0;
  let _ambientEnergy = 0; // decays from 1 -> 0 after bids/events
  let _lastTriggerId = "";
  let _stingerTimer = 0;
  let _rollTokens = new WeakMap();

  const _embers = [];
  const _sparks = [];
  const _confetti = [];
  const _rings = [];
  const _rockets = [];
  const _ash = [];
  const _pendingTimeouts = [];

  function cfg() {
    return LEVELS[_level] || LEVELS.extreme;
  }

  function later(fn, ms) {
    const id = setTimeout(() => {
      const idx = _pendingTimeouts.indexOf(id);
      if (idx >= 0) _pendingTimeouts.splice(idx, 1);
      fn();
    }, ms);
    _pendingTimeouts.push(id);
    return id;
  }

  function hexToRgb(hex) {
    const c = String(hex || "#ffd95b").replace("#", "").trim();
    if (c.length === 3) {
      return {
        r: parseInt(c[0] + c[0], 16) || 255,
        g: parseInt(c[1] + c[1], 16) || 217,
        b: parseInt(c[2] + c[2], 16) || 91,
      };
    }
    if (c.length !== 6) return { r: 255, g: 217, b: 91 };
    return {
      r: parseInt(c.slice(0, 2), 16) || 255,
      g: parseInt(c.slice(2, 4), 16) || 217,
      b: parseInt(c.slice(4, 6), 16) || 91,
    };
  }

  function rgba(hex, a) {
    const { r, g, b } = hexToRgb(hex);
    return `rgba(${r},${g},${b},${a})`;
  }

  function rand(min, max) {
    return min + Math.random() * (max - min);
  }

  function getElCenter(el) {
    if (!el || typeof el.getBoundingClientRect !== "function") {
      return { x: _W * 0.5, y: _H * 0.45 };
    }
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return { x: _W * 0.5, y: _H * 0.45 };
    return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
  }

  function createLayer(id, tag, cls, zIndex) {
    let el = document.getElementById(id);
    if (!el) {
      el = document.createElement(tag);
      el.id = id;
      if (cls) el.className = cls;
      el.style.zIndex = String(zIndex);
      document.body.appendChild(el);
    }
    return el;
  }

  function resize() {
    _W = window.innerWidth;
    _H = window.innerHeight;
    _DPR = Math.min(window.devicePixelRatio || 1, 2);
    [_ambCanvas, _burstCanvas].forEach((c) => {
      if (!c) return;
      c.width = Math.round(_W * _DPR);
      c.height = Math.round(_H * _DPR);
      c.style.width = _W + "px";
      c.style.height = _H + "px";
    });
    if (_ambCtx) _ambCtx.setTransform(_DPR, 0, 0, _DPR, 0, 0);
    if (_burstCtx) _burstCtx.setTransform(_DPR, 0, 0, _DPR, 0, 0);
    seedEmbers();
  }

  function seedEmbers() {
    const target = _ambientVisible ? cfg().embers : 0;
    while (_embers.length > target) _embers.pop();
    while (_embers.length < target) {
      const gold = Math.random() < 0.72;
      _embers.push({
        x: Math.random() * _W,
        y: Math.random() * _H,
        r: rand(1.1, gold ? 3.4 : 2.6),
        vx: rand(-14, 14),
        vy: rand(-34, -10),
        alpha: rand(0.18, 0.72),
        phase: rand(0, Math.PI * 2),
        color: gold ? (Math.random() < 0.5 ? "#ffe074" : "#f5b800") : (Math.random() < 0.55 ? "#d946ef" : "#e9d5ff"),
      });
    }
  }

  function clearCutouts(ctx) {
    if (_surface !== "overlay" || typeof _getCutoutRects !== "function") return;
    const rects = _getCutoutRects();
    if (!rects || !rects.length) return;
    ctx.save();
    ctx.globalCompositeOperation = "destination-out";
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (!r || r.width <= 0 || r.height <= 0) continue;
      ctx.fillStyle = "#000";
      ctx.fillRect(r.left, r.top, r.width, r.height);
    }
    ctx.restore();
  }

  function drawBeams(ctx) {
    const c = cfg();
    if (!c.beams || !_ambientVisible) return;
    const speed = _hype ? 0.85 : 0.32;
    const baseAlpha = (_surface === "overlay" ? 0.055 : 0.095) + _ambientEnergy * 0.065 + (_hype ? 0.06 : 0);
    const col1 = _hype ? _hypeColor : "#ffe074";
    const col2 = _hype ? "#ff5722" : "#c026d3";

    const beams = [
      { ox: _W * 0.14, oy: -40, angle: Math.PI * 0.5 + Math.sin(_elapsed * speed) * 0.42, spread: 0.16, col: col1 },
      { ox: _W * 0.86, oy: -40, angle: Math.PI * 0.5 + Math.sin(_elapsed * speed * 1.13 + 1.8) * 0.42, spread: 0.16, col: col1 },
      { ox: _W * 0.5, oy: _H + 60, angle: -Math.PI * 0.5 + Math.sin(_elapsed * speed * 0.78 + 0.9) * 0.55, spread: 0.21, col: col2 },
    ];
    if (_level === "god") {
      beams.push(
        { ox: _W * 0.32, oy: -40, angle: Math.PI * 0.5 + Math.cos(_elapsed * speed * 1.25) * 0.36, spread: 0.11, col: "#00e5ff" },
        { ox: _W * 0.68, oy: -40, angle: Math.PI * 0.5 + Math.cos(_elapsed * speed * 1.15 + 2.4) * 0.36, spread: 0.11, col: "#ffd95b" }
      );
    }

    const len = Math.hypot(_W, _H) * 1.15;
    ctx.save();
    ctx.globalCompositeOperation = "screen";
    for (let i = 0; i < beams.length; i++) {
      const b = beams[i];
      const x1 = b.ox + Math.cos(b.angle - b.spread) * len;
      const y1 = b.oy + Math.sin(b.angle - b.spread) * len;
      const x2 = b.ox + Math.cos(b.angle + b.spread) * len;
      const y2 = b.oy + Math.sin(b.angle + b.spread) * len;
      const mx = b.ox + Math.cos(b.angle) * len * 0.75;
      const my = b.oy + Math.sin(b.angle) * len * 0.75;
      const g = ctx.createLinearGradient(b.ox, b.oy, mx, my);
      g.addColorStop(0, rgba(b.col, Math.min(0.32, baseAlpha * 1.7)));
      g.addColorStop(0.55, rgba(b.col, baseAlpha * 0.55));
      g.addColorStop(1, rgba(b.col, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(b.ox, b.oy);
      ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  }

  function updateAmbient(dt) {
    if (!_ambCtx) return;
    _ambCtx.clearRect(0, 0, _W, _H);
    if (_level === "off" || !_ambientVisible) return;

    drawBeams(_ambCtx);

    const speedBoost = 1 + _ambientEnergy * 1.8 + (_hype ? 1.35 : 0);
    _ambCtx.save();
    _ambCtx.globalCompositeOperation = "lighter";
    for (let i = 0; i < _embers.length; i++) {
      const p = _embers[i];
      p.x += (p.vx + Math.sin(_elapsed * 1.4 + p.phase) * 14) * dt * speedBoost;
      p.y += p.vy * dt * speedBoost;
      if (p.y < -12) {
        p.y = _H + 10;
        p.x = Math.random() * _W;
      }
      if (p.x < -12) p.x = _W + 10;
      if (p.x > _W + 12) p.x = -10;
      const tw = 0.65 + 0.35 * Math.sin(_elapsed * 3.1 + p.phase);
      const a = Math.min(0.95, p.alpha * tw * (_surface === "overlay" ? 0.8 : 1) * (1 + _ambientEnergy * 0.5));
      const r = p.r * (1 + _ambientEnergy * 0.25);
      _ambCtx.fillStyle = rgba(p.color, a * 0.32);
      _ambCtx.beginPath();
      _ambCtx.arc(p.x, p.y, r * 2.5, 0, Math.PI * 2);
      _ambCtx.fill();
      _ambCtx.fillStyle = rgba(p.color, a);
      _ambCtx.beginPath();
      _ambCtx.arc(p.x, p.y, r, 0, Math.PI * 2);
      _ambCtx.fill();
    }
    _ambCtx.restore();

    // Keep live camera cutouts 100% crisp and alpha=0 transparent
    clearCutouts(_ambCtx);
  }

  function spawnSparkBurst(x, y, color, count, speedMin = 120, speedMax = 460, gravity = 280) {
    const n = Math.round(count * cfg().particles);
    if (n <= 0) return;
    const palette = [color || "#ffd95b", "#ffd95b", "#ffffff", "#f4b400"];
    for (let i = 0; i < n; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = rand(speedMin, speedMax);
      _sparks.push({
        x, y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: rand(0.45, 1.05),
        maxLife: 1,
        size: rand(1.8, 4.4),
        drag: rand(0.93, 0.975),
        gravity,
        color: palette[i % palette.length],
        trail: true,
        px: x, py: y,
      });
      _sparks[_sparks.length - 1].maxLife = _sparks[_sparks.length - 1].life;
    }
  }

  function spawnShockwave(x, y, color, maxR, lineW = 8, duration = 0.65) {
    if (_level === "off") return;
    _rings.push({ x, y, r: 16, maxR, color: color || "#ffd95b", lineW, life: duration, maxLife: duration });
  }

  function spawnConfettiFromSide(fromLeft, color, count) {
    const palette = [color || "#ffd95b", "#ffd95b", "#f4b400", "#00e676", "#ffffff", "#a85cf5"];
    for (let i = 0; i < count; i++) {
      const baseX = fromLeft ? -10 : _W + 10;
      const baseY = _H * rand(0.55, 0.88);
      const ang = fromLeft ? rand(-1.18, -0.35) : rand(-2.78, -1.96);
      const spd = rand(_W * 0.34, _W * 0.78);
      const isRibbon = Math.random() < 0.35;
      _confetti.push({
        x: baseX,
        y: baseY,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - rand(90, 260),
        w: isRibbon ? rand(5, 8) : rand(8, 15),
        h: isRibbon ? rand(22, 34) : rand(10, 18),
        rot: rand(0, Math.PI * 2),
        vr: rand(-11, 11),
        wobble: rand(0, Math.PI * 2),
        vwobble: rand(4, 9),
        color: palette[Math.floor(Math.random() * palette.length)],
        shape: Math.random() < 0.14 ? "star" : "rect",
        life: rand(2.5, 4.3),
        maxLife: 4.3,
        gravity: rand(340, 520),
        drag: rand(0.972, 0.986),
      });
      _confetti[_confetti.length - 1].maxLife = _confetti[_confetti.length - 1].life;
    }
  }

  function launchRocket(color, targetXRatio) {
    const startX = _W * (targetXRatio ?? rand(0.14, 0.86));
    const targetY = _H * rand(0.14, 0.42);
    const speedY = -rand(680, 920);
    _rockets.push({
      x: startX,
      y: _H + 14,
      vx: rand(-55, 55),
      vy: speedY,
      targetY,
      color: color || "#ffd95b",
      px: startX,
      py: _H + 14,
    });
  }

  function explodeFirework(x, y, color) {
    const colors = [color || "#ffd95b", "#ffd95b", "#ffffff", "#00e676", "#ff6ec7"];
    const primary = colors[0];
    const secondary = colors[Math.floor(Math.random() * colors.length)];
    const count = Math.round(rand(52, 78) * cfg().particles);
    for (let i = 0; i < count; i++) {
      const ang = (Math.PI * 2 * i) / count + rand(-0.08, 0.08);
      const spd = rand(110, 390) * (Math.random() < 0.25 ? 0.55 : 1);
      _sparks.push({
        x, y,
        px: x, py: y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd,
        life: rand(0.85, 1.55),
        maxLife: 1.55,
        size: rand(2.2, 4.2),
        drag: 0.955,
        gravity: 165,
        color: i % 3 === 0 ? secondary : primary,
        trail: true,
      });
      _sparks[_sparks.length - 1].maxLife = _sparks[_sparks.length - 1].life;
    }
    spawnShockwave(x, y, primary, 150, 4, 0.5);
    if (window.KBPL && window.KBPL.SFX && typeof window.KBPL.SFX.fireworkPop === "function") {
      try {
        const st = window.KBPL.loadState();
        if (st && st.auction && st.auction.soundEnabled) window.KBPL.SFX.fireworkPop();
      } catch (e) {}
    }
  }

  function updateBurst(dt) {
    if (!_burstCtx) return;
    _burstCtx.clearRect(0, 0, _W, _H);

    // Rockets
    for (let i = _rockets.length - 1; i >= 0; i--) {
      const rk = _rockets[i];
      rk.px = rk.x; rk.py = rk.y;
      rk.x += rk.vx * dt;
      rk.y += rk.vy * dt;
      rk.vy += 420 * dt;

      _burstCtx.save();
      _burstCtx.strokeStyle = rgba(rk.color, 0.9);
      _burstCtx.lineWidth = 3;
      _burstCtx.beginPath();
      _burstCtx.moveTo(rk.px, rk.py);
      _burstCtx.lineTo(rk.x, rk.y);
      _burstCtx.stroke();
      _burstCtx.fillStyle = "#ffffff";
      _burstCtx.beginPath();
      _burstCtx.arc(rk.x, rk.y, 3.2, 0, Math.PI * 2);
      _burstCtx.fill();
      _burstCtx.restore();

      if (rk.y <= rk.targetY || rk.vy >= -40) {
        explodeFirework(rk.x, rk.y, rk.color);
        _rockets.splice(i, 1);
      }
    }

    // Shockwave rings
    for (let i = _rings.length - 1; i >= 0; i--) {
      const rg = _rings[i];
      rg.life -= dt;
      if (rg.life <= 0) {
        _rings.splice(i, 1);
        continue;
      }
      const p = 1 - rg.life / rg.maxLife;
      const ease = 1 - Math.pow(1 - p, 3);
      rg.r = 16 + (rg.maxR - 16) * ease;
      const a = (1 - p) * 0.9;
      _burstCtx.save();
      _burstCtx.strokeStyle = rgba(rg.color, a);
      _burstCtx.lineWidth = Math.max(1, rg.lineW * (1 - p * 0.72));
      _burstCtx.shadowColor = rg.color;
      _burstCtx.shadowBlur = 18;
      _burstCtx.beginPath();
      _burstCtx.arc(rg.x, rg.y, rg.r, 0, Math.PI * 2);
      _burstCtx.stroke();
      _burstCtx.restore();
    }

    // Sparks (with motion trails)
    _burstCtx.save();
    _burstCtx.globalCompositeOperation = "lighter";
    for (let i = _sparks.length - 1; i >= 0; i--) {
      const s = _sparks[i];
      s.life -= dt;
      if (s.life <= 0) {
        _sparks.splice(i, 1);
        continue;
      }
      s.px = s.x; s.py = s.y;
      s.vx *= Math.pow(s.drag, dt * 60);
      s.vy *= Math.pow(s.drag, dt * 60);
      s.vy += s.gravity * dt;
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      const a = Math.max(0, s.life / s.maxLife);
      _burstCtx.strokeStyle = rgba(s.color, a);
      _burstCtx.lineWidth = s.size * a + 0.6;
      _burstCtx.lineCap = "round";
      _burstCtx.beginPath();
      _burstCtx.moveTo(s.px, s.py);
      _burstCtx.lineTo(s.x, s.y);
      _burstCtx.stroke();
    }
    _burstCtx.restore();

    // Confetti ribbons & stars
    for (let i = _confetti.length - 1; i >= 0; i--) {
      const cf = _confetti[i];
      cf.life -= dt;
      if (cf.life <= 0 || cf.y > _H + 60) {
        _confetti.splice(i, 1);
        continue;
      }
      cf.vx *= Math.pow(cf.drag, dt * 60);
      cf.vy *= Math.pow(cf.drag, dt * 60);
      cf.vy += cf.gravity * dt;
      cf.wobble += cf.vwobble * dt;
      cf.x += (cf.vx + Math.sin(cf.wobble) * 58) * dt;
      cf.y += cf.vy * dt;
      cf.rot += cf.vr * dt;
      const a = Math.min(1, cf.life / 0.7);
      const flip = Math.cos(cf.wobble * 1.3);

      _burstCtx.save();
      _burstCtx.translate(cf.x, cf.y);
      _burstCtx.rotate(cf.rot);
      _burstCtx.scale(1, Math.max(0.18, Math.abs(flip)));
      _burstCtx.globalAlpha = a;
      _burstCtx.fillStyle = cf.color;
      if (cf.shape === "star") {
        const sr = cf.w * 0.7;
        _burstCtx.beginPath();
        for (let k = 0; k < 5; k++) {
          const oa = (k * Math.PI * 2) / 5 - Math.PI / 2;
          const ia = oa + Math.PI / 5;
          if (k === 0) _burstCtx.moveTo(Math.cos(oa) * sr, Math.sin(oa) * sr);
          else _burstCtx.lineTo(Math.cos(oa) * sr, Math.sin(oa) * sr);
          _burstCtx.lineTo(Math.cos(ia) * sr * 0.42, Math.sin(ia) * sr * 0.42);
        }
        _burstCtx.closePath();
        _burstCtx.fill();
      } else {
        _burstCtx.fillRect(-cf.w * 0.5, -cf.h * 0.5, cf.w, cf.h);
      }
      _burstCtx.restore();
    }

    // Unsold ash drift
    for (let i = _ash.length - 1; i >= 0; i--) {
      const a = _ash[i];
      a.life -= dt;
      if (a.life <= 0) {
        _ash.splice(i, 1);
        continue;
      }
      a.x += (a.vx + Math.sin(_elapsed * 2 + a.phase) * 26) * dt;
      a.y += a.vy * dt;
      _burstCtx.fillStyle = rgba(a.color, (a.life / a.maxLife) * 0.75);
      _burstCtx.beginPath();
      _burstCtx.arc(a.x, a.y, a.r, 0, Math.PI * 2);
      _burstCtx.fill();
    }
  }

  function loop(now) {
    if (!_lastTime) _lastTime = now;
    const dt = Math.min(0.05, Math.max(0.001, (now - _lastTime) / 1000));
    _lastTime = now;
    _elapsed += dt;
    _ambientEnergy = Math.max(0, _ambientEnergy - dt * 0.55);

    updateAmbient(dt);
    updateBurst(dt);

    _rafId = requestAnimationFrame(loop);
  }

  // ---------- DOM Cinematic Overlays ----------
  function flash(color = "#ffd95b", strength = 0.42, durationMs = 460) {
    if (_level === "off" || !_flashEl) return;
    _flashEl.style.background = `radial-gradient(circle at 50% 48%, ${rgba(color, strength)}, ${rgba(color, strength * 0.25)} 55%, transparent 80%)`;
    _flashEl.style.transition = "none";
    _flashEl.style.opacity = "1";
    void _flashEl.offsetWidth;
    _flashEl.style.transition = `opacity ${durationMs}ms ease-out`;
    _flashEl.style.opacity = "0";
  }

  function shake(heavy = false) {
    if (!cfg().shake) return;
    const cls = heavy ? "fx-shake-heavy" : "fx-shake";
    document.body.classList.remove("fx-shake", "fx-shake-heavy");
    void document.body.offsetWidth;
    document.body.classList.add(cls);
    later(() => document.body.classList.remove(cls), heavy ? 620 : 380);
  }

  function spotlightSweep(color = "#ffd95b") {
    if (_level === "off" || !_sweepEl) return;
    _sweepEl.style.setProperty("--fx-sweep-col", color);
    _sweepEl.classList.remove("active");
    void _sweepEl.offsetWidth;
    _sweepEl.classList.add("active");
    later(() => _sweepEl.classList.remove("active"), 980);
  }

  function stinger(color = "#ffd95b", label = "", durationMs = 3000) {
    if (!cfg().stinger || !_stingerEl) return;
    const dur = Math.max(700, Math.min(10000, Number(durationMs) || 3000));
    if (_stingerTimer) {
      clearTimeout(_stingerTimer);
      _stingerTimer = 0;
    }
    const txt = _stingerEl.querySelector(".fx-stinger-text");
    if (txt) txt.textContent = label || "KBPL S1";
    _stingerEl.style.setProperty("--fx-stinger-col", color || "#ffd95b");
    _stingerEl.style.setProperty("--fx-stinger-dur", `${dur}ms`);
    _stingerEl.classList.remove("active");
    void _stingerEl.offsetWidth;
    _stingerEl.classList.add("active");
    if (window.KBPL && window.KBPL.SFX && typeof window.KBPL.SFX.whoosh === "function") {
      try {
        const st = window.KBPL.loadState();
        if (st && st.auction && st.auction.soundEnabled) window.KBPL.SFX.whoosh();
      } catch (e) {}
    }
    _stingerTimer = setTimeout(() => {
      _stingerEl.classList.remove("active");
      _stingerTimer = 0;
    }, dur + 120);
  }

  function setHype(active, teamColor = "#ff6d00") {
    _hype = !!active && _level !== "off";
    _hypeColor = teamColor || "#ff6d00";
    document.body.classList.toggle("fx-hype-active", _hype);
    if (_hypeBorderEl) {
      _hypeBorderEl.style.setProperty("--fx-hype-col", _hypeColor);
      _hypeBorderEl.classList.toggle("active", _hype);
    }
  }

  // ---------- High-Level Auction Event FX ----------
  function bidShockwave(color = "#ffd95b", originEl = null, intensity = 1) {
    if (_level === "off") return;
    const pt = getElCenter(originEl);
    _ambientEnergy = Math.min(1, _ambientEnergy + 0.45 * intensity);
    spawnShockwave(pt.x, pt.y, color, Math.min(_W, _H) * (0.28 + 0.1 * intensity), 6 + 3 * intensity, 0.56);
    spawnSparkBurst(pt.x, pt.y, color, 26 + Math.round(18 * intensity), 140, 480 + 110 * intensity, 260);
    if (intensity >= 1.35) {
      flash(color, 0.24, 340);
      shake(false);
    }
  }

  function confettiCannon(color = "#ffd95b", countScale = 1) {
    const total = Math.round(cfg().confetti * countScale);
    if (total <= 0) return;
    const half = Math.ceil(total * 0.5);
    spawnConfettiFromSide(true, color, half);
    spawnConfettiFromSide(false, color, half);
  }

  function fireworksBurst(color = "#ffd95b", rocketsOverride = null) {
    const count = rocketsOverride != null ? rocketsOverride : cfg().rockets;
    if (count <= 0) return;
    for (let i = 0; i < count; i++) {
      later(() => {
        const slot = (i % 4) * 0.2 + rand(0.12, 0.24);
        launchRocket(i % 2 === 0 ? color : "#ffd95b", Math.min(0.88, Math.max(0.12, slot)));
      }, i * 240);
    }
  }

  function hammerSlam(color = "#ffd95b") {
    if (_level === "off") return;
    _ambientEnergy = 1;
    const cx = _W * 0.5, cy = _H * 0.47;
    flash(color, 0.52, 520);
    shake(true);
    spawnShockwave(cx, cy, "#ffffff", Math.max(_W, _H) * 0.52, 14, 0.62);
    later(() => spawnShockwave(cx, cy, color, Math.max(_W, _H) * 0.68, 9, 0.78), 75);
    spawnSparkBurst(cx, cy, color, 72, 220, 740, 320);
    spotlightSweep(color);
  }

  function soldExplosion(color = "#00e676") {
    if (_level === "off") return;
    _ambientEnergy = 1;
    const cx = _W * 0.5, cy = _H * 0.46;
    flash(color, 0.48, 620);
    shake(true);
    spawnShockwave(cx, cy, "#00e676", Math.max(_W, _H) * 0.55, 14, 0.68);
    later(() => spawnShockwave(cx, cy, color, Math.max(_W, _H) * 0.72, 10, 0.85), 90);
    later(() => spawnShockwave(cx, cy, "#ffd95b", Math.max(_W, _H) * 0.84, 7, 1.0), 180);
    spawnSparkBurst(cx, cy, color, 92, 190, 760, 290);
    confettiCannon(color, 1);
    later(() => confettiCannon("#ffd95b", 0.55), 420);
    fireworksBurst(color);
    spotlightSweep(color);
  }

  function unsoldImpact() {
    if (_level === "off") return;
    _ambientEnergy = 0.2;
    const cx = _W * 0.5, cy = _H * 0.46;
    flash("#ff3f66", 0.36, 520);
    shake(true);
    spawnShockwave(cx, cy, "#ff3f66", Math.max(_W, _H) * 0.46, 10, 0.72);
    const n = Math.round(48 * cfg().particles);
    for (let i = 0; i < n; i++) {
      _ash.push({
        x: Math.random() * _W,
        y: rand(-40, _H * 0.35),
        vx: rand(-28, 28),
        vy: rand(65, 165),
        r: rand(1.8, 4.2),
        life: rand(1.2, 2.4),
        maxLife: 2.4,
        phase: rand(0, Math.PI * 2),
        color: Math.random() < 0.5 ? "#ff4d6d" : "#9e8ea8",
      });
      _ash[_ash.length - 1].maxLife = _ash[_ash.length - 1].life;
    }
  }

  function playerReveal(color = "#ffd95b") {
    if (_level === "off") return;
    _ambientEnergy = Math.max(_ambientEnergy, 0.65);
    spotlightSweep(color);
    spawnSparkBurst(_W * 0.25, _H * 0.5, color, 28, 120, 420, 120);
  }

  // Smooth rolling bid counter
  function animateNumber(el, fromVal, toVal, durationMs = 340) {
    if (!el) return;
    const prevTok = _rollTokens.get(el);
    if (prevTok) cancelAnimationFrame(prevTok);

    const fmt = (n) => Number(n || 0).toLocaleString("en-IN");
    const target = Number(toVal) || 0;
    const start = Number(fromVal);
    if (!cfg().roll || isNaN(start) || start === target || Math.abs(target - start) > 500000) {
      el.textContent = fmt(target);
      return;
    }
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / durationMs);
      const ease = 1 - Math.pow(1 - p, 3);
      const cur = Math.round(start + (target - start) * ease);
      el.textContent = fmt(cur);
      if (p < 1) {
        _rollTokens.set(el, requestAnimationFrame(step));
      } else {
        el.textContent = fmt(target);
        _rollTokens.delete(el);
      }
    };
    _rollTokens.set(el, requestAnimationFrame(step));
  }

  // Handle synced manual FX triggers from control.html
  function handleTrigger(trigger, fallbackColor = "#ffd95b") {
    if (!trigger || !trigger.id || trigger.id === _lastTriggerId) return;
    // Ignore stale triggers older than 20s (e.g. fresh page load), allowing minor clock skew
    if (trigger.ts && Math.abs(Date.now() - trigger.ts) > 20000) {
      _lastTriggerId = trigger.id;
      return;
    }
    _lastTriggerId = trigger.id;
    const col = trigger.color || fallbackColor || "#ffd95b";
    const sfx = window.KBPL && window.KBPL.SFX;
    let soundOn = false;
    try {
      const st = window.KBPL.loadState();
      soundOn = !!(st && st.auction && st.auction.soundEnabled);
    } catch (e) {}

    switch (trigger.type) {
      case "fireworks":
        fireworksBurst(col, Math.max(4, cfg().rockets || 4));
        if (soundOn && sfx && sfx.fanfare) sfx.fanfare();
        break;
      case "hammer":
        hammerSlam(col);
        if (soundOn && sfx && sfx.gavel) sfx.gavel();
        break;
      case "confetti":
        confettiCannon(col, 1.25);
        flash(col, 0.28, 380);
        break;
      case "spotlight":
        spotlightSweep(col);
        _ambientEnergy = 1;
        break;
      case "hype":
        _ambientEnergy = 1;
        flash("#ff6d00", 0.34, 480);
        shake(false);
        spotlightSweep("#ff6d00");
        spawnSparkBurst(_W * 0.5, _H * 0.5, "#ff6d00", 64, 200, 620, 180);
        if (soundOn && sfx && sfx.drumroll) sfx.drumroll();
        break;
      case "horn":
        flash("#ffd95b", 0.35, 420);
        shake(true);
        spawnShockwave(_W * 0.5, _H * 0.5, "#ffd95b", Math.max(_W, _H) * 0.65, 11, 0.65);
        if (soundOn && sfx && sfx.horn) sfx.horn();
        break;
    }
  }

  function setLevel(level) {
    _level = LEVELS[level] ? level : "extreme";
    document.body.dataset.fxLevel = _level;
    if (_level === "off") {
      setHype(false);
      _embers.length = 0;
      _sparks.length = 0;
      _confetti.length = 0;
      _rings.length = 0;
      _rockets.length = 0;
      _ash.length = 0;
      if (_ambCtx) _ambCtx.clearRect(0, 0, _W, _H);
      if (_burstCtx) _burstCtx.clearRect(0, 0, _W, _H);
    } else {
      seedEmbers();
    }
  }

  function setAmbientVisible(visible) {
    _ambientVisible = !!visible;
    if (_ambCanvas) _ambCanvas.style.visibility = _ambientVisible ? "visible" : "hidden";
    seedEmbers();
  }

  function init(opts = {}) {
    if (_initialized) return;
    _initialized = true;
    _surface = opts.surface || "display";
    _getCutoutRects = opts.getCutoutRects || null;
    if (opts.level && LEVELS[opts.level]) _level = opts.level;
    document.body.dataset.fxLevel = _level;

    // Ambient stadium canvas (sits behind foreground cards, above backdrop)
    const ambZ = _surface === "overlay" ? 1 : 0;
    _ambCanvas = createLayer("kbplFxAmbient", "canvas", "kbpl-fx-canvas", ambZ);
    _ambCtx = _ambCanvas.getContext("2d");

    // Explosive burst canvas (above content & stamps so confetti/sparks fly over everything)
    _burstCanvas = createLayer("kbplFxBurst", "canvas", "kbpl-fx-canvas", 72);
    _burstCtx = _burstCanvas.getContext("2d");

    // DOM overlays
    _hypeBorderEl = createLayer("kbplFxHypeBorder", "div", "fx-hype-border", 55);
    _flashEl = createLayer("kbplFxFlash", "div", "fx-flash", 70);
    _sweepEl = createLayer("kbplFxSweep", "div", "fx-sweep", 71);
    _stingerEl = createLayer("kbplFxStinger", "div", "fx-stinger", 80);
    _stingerEl.innerHTML = `<div class="fx-stinger-slab s1"></div><div class="fx-stinger-slab s2"></div><div class="fx-stinger-text">KBPL S1</div>`;

    resize();
    window.addEventListener("resize", resize);
    _rafId = requestAnimationFrame(loop);
  }

  window.KBPL_FX = {
    LEVELS,
    init,
    setLevel,
    getLevel: () => _level,
    setHype,
    setAmbientVisible,
    bidShockwave,
    soldExplosion,
    unsoldImpact,
    playerReveal,
    stinger,
    confettiCannon,
    fireworksBurst,
    hammerSlam,
    spotlightSweep,
    flash,
    shake,
    animateNumber,
    handleTrigger,
  };
})();
