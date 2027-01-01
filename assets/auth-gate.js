// KBPL Season 1 — Full-Page Password Lock Gate for control.html, display.html & overlay.html
// Uses the active Admin PIN (state.event.adminPin) and stores only a hash in localStorage.
(function () {
  const STORAGE_KEY = "kbpl_auth_unlocked_v1";
  const MAX_FAILS = 5;
  const LOCKOUT_MS = 5000;

  function getActivePin() {
    try {
      const st = window.KBPL && window.KBPL.loadState ? window.KBPL.loadState() : null;
      const p = st && st.event && st.event.adminPin;
      return String(p || "kbpl2027").trim();
    } catch (_) {
      return "kbpl2027";
    }
  }

  // Fallback non-WebCrypto deterministic 64-bit hex hash (for http:// LAN servers where crypto.subtle is unavailable)
  function fallbackHash(str) {
    let h1 = 0xdeadbeef ^ str.length;
    let h2 = 0x41c6ce57 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return "fb_" + (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
  }

  async function hashPin(pin) {
    const salted = "KBPL_S1_GATE::" + String(pin || "").trim();
    try {
      if (window.crypto && window.crypto.subtle) {
        const buf = new TextEncoder().encode(salted);
        const digest = await window.crypto.subtle.digest("SHA-256", buf);
        const arr = Array.from(new Uint8Array(digest));
        return "s256_" + arr.map((b) => b.toString(16).padStart(2, "0")).join("");
      }
    } catch (_) {
      // fall through to deterministic fallback
    }
    return fallbackHash(salted);
  }

  function getPageLabel() {
    const path = (location.pathname || "").toLowerCase();
    if (path.includes("control")) return "AUCTION CONTROL PANEL";
    if (path.includes("display")) return "LIVE STAGE DISPLAY";
    if (path.includes("overlay")) return "OBS BROADCAST OVERLAY";
    return "KBPL LIVE AUCTION";
  }

  let isUnlocked = false;
  let gateEl = null;
  let failCount = 0;
  let lockoutUntil = 0;
  let cooldownTimer = 0;

  // Inject self-contained broadcast-styled lock screen CSS
  function injectStyles() {
    if (document.getElementById("kbplAuthStyle")) return;
    const style = document.createElement("style");
    style.id = "kbplAuthStyle";
    style.textContent = `
      html.kbpl-locked,
      html.kbpl-locked body {
        overflow: hidden !important;
      }
      #kbplAuthGate {
        position: fixed;
        inset: 0;
        z-index: 2147483647;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 20px;
        background:
          radial-gradient(circle at 22% 18%, rgba(244, 180, 0, 0.18), transparent 44%),
          radial-gradient(circle at 80% 82%, rgba(142, 36, 170, 0.28), transparent 46%),
          linear-gradient(145deg, #0b0318 0%, #190830 52%, #0c041a 100%);
        color: #fff6db;
        font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
        pointer-events: auto !important;
        user-select: none;
      }
      #kbplAuthGate.is-hidden {
        display: none !important;
      }
      .kbpl-auth-card {
        width: min(440px, 100%);
        background: linear-gradient(180deg, rgba(32, 12, 60, 0.97) 0%, rgba(14, 5, 28, 0.99) 100%);
        border: 2px solid rgba(255, 217, 91, 0.65);
        border-radius: 22px;
        padding: 32px 28px 26px;
        text-align: center;
        box-shadow: 0 28px 70px rgba(0, 0, 0, 0.78), 0 0 42px rgba(244, 180, 0, 0.18);
      }
      .kbpl-auth-card.shake {
        animation: kbplAuthShake 0.42s ease;
      }
      @keyframes kbplAuthShake {
        0%, 100% { transform: translateX(0); }
        20% { transform: translateX(-10px); }
        40% { transform: translateX(10px); }
        60% { transform: translateX(-7px); }
        80% { transform: translateX(7px); }
      }
      .kbpl-auth-logo-wrap {
        position: relative;
        width: 92px;
        height: 92px;
        margin: 0 auto 14px;
      }
      .kbpl-auth-logo {
        width: 100%;
        height: 100%;
        border-radius: 22px;
        object-fit: cover;
        border: 2.5px solid #ffd95b;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.6), 0 0 24px rgba(244, 180, 0, 0.35);
      }
      .kbpl-auth-lock-badge {
        position: absolute;
        right: -6px;
        bottom: -6px;
        width: 34px;
        height: 34px;
        border-radius: 50%;
        background: linear-gradient(180deg, #ffe588, #d9a014);
        border: 2.5px solid #16062b;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 16px;
        box-shadow: 0 4px 12px rgba(0, 0, 0, 0.6);
      }
      .kbpl-auth-kicker {
        display: inline-block;
        padding: 3px 12px;
        border-radius: 999px;
        background: rgba(244, 180, 0, 0.16);
        border: 1px solid rgba(255, 217, 91, 0.55);
        color: #ffd95b;
        font-size: 11px;
        font-weight: 900;
        letter-spacing: 1.3px;
        text-transform: uppercase;
        margin-bottom: 10px;
      }
      .kbpl-auth-title {
        margin: 0;
        font-size: 24px;
        font-weight: 900;
        color: #fff6db;
        letter-spacing: 0.4px;
      }
      .kbpl-auth-sub {
        margin: 6px 0 20px;
        font-size: 13.5px;
        color: #c8b6e6;
        line-height: 1.45;
      }
      .kbpl-auth-input-wrap {
        position: relative;
        display: flex;
        align-items: center;
        margin-bottom: 12px;
      }
      .kbpl-auth-input {
        width: 100%;
        box-sizing: border-box;
        background: rgba(8, 3, 18, 0.9);
        color: #fff;
        border: 2px solid rgba(255, 217, 91, 0.42);
        border-radius: 12px;
        padding: 13px 48px 13px 16px;
        font-size: 17px;
        font-weight: 800;
        letter-spacing: 2px;
        text-align: center;
        outline: none;
        transition: border-color 0.2s, box-shadow 0.2s;
      }
      .kbpl-auth-input:focus {
        border-color: #ffd95b;
        box-shadow: 0 0 0 3px rgba(244, 180, 0, 0.25);
      }
      .kbpl-auth-eye {
        position: absolute;
        right: 10px;
        background: transparent;
        border: 0;
        color: #ffd95b;
        font-size: 18px;
        cursor: pointer;
        padding: 6px;
        line-height: 1;
        border-radius: 8px;
      }
      .kbpl-auth-eye:hover {
        background: rgba(255, 217, 91, 0.14);
      }
      .kbpl-auth-btn {
        width: 100%;
        border: 0;
        border-radius: 12px;
        padding: 13px 18px;
        font-size: 15px;
        font-weight: 900;
        letter-spacing: 1px;
        text-transform: uppercase;
        color: #1c082f;
        background: linear-gradient(180deg, #fff0b8 0%, #f4c430 55%, #d6980d 100%);
        box-shadow: 0 8px 22px rgba(244, 180, 0, 0.35);
        cursor: pointer;
        transition: transform 0.12s ease, opacity 0.15s ease;
      }
      .kbpl-auth-btn:hover {
        transform: translateY(-1px);
      }
      .kbpl-auth-btn:disabled {
        opacity: 0.55;
        cursor: not-allowed;
        transform: none;
      }
      .kbpl-auth-err {
        min-height: 20px;
        margin: 10px 0 0;
        font-size: 12.5px;
        font-weight: 800;
        color: #ff6b81;
      }
      .kbpl-auth-foot {
        margin: 14px 0 0;
        padding-top: 12px;
        border-top: 1px solid rgba(255, 255, 255, 0.1);
        font-size: 11px;
        color: #9e8cb8;
        line-height: 1.4;
      }
    `;
    document.head.appendChild(style);
  }

  function buildGateDOM() {
    if (gateEl) return gateEl;
    injectStyles();
    const wrap = document.createElement("div");
    wrap.id = "kbplAuthGate";
    wrap.setAttribute("role", "dialog");
    wrap.setAttribute("aria-modal", "true");
    wrap.setAttribute("aria-label", "KBPL Password Protection");
    wrap.innerHTML = `
      <div class="kbpl-auth-card" id="kbplAuthCard">
        <div class="kbpl-auth-logo-wrap">
          <img class="kbpl-auth-logo" src="assets/kbpl-logo.jpg" alt="KBPL" />
          <span class="kbpl-auth-lock-badge">🔒</span>
        </div>
        <div class="kbpl-auth-kicker">${getPageLabel()}</div>
        <h2 class="kbpl-auth-title">Password Required</h2>
        <p class="kbpl-auth-sub">Enter the auction password to unlock this screen. Keeps live bidding and graphics safe from accidental clicks.</p>
        <form id="kbplAuthForm" autocomplete="off">
          <div class="kbpl-auth-input-wrap">
            <input
              type="password"
              id="kbplAuthInput"
              class="kbpl-auth-input"
              placeholder="Enter Password"
              autocomplete="current-password"
              required
            />
            <button type="button" class="kbpl-auth-eye" id="kbplAuthEye" title="Show / hide password" aria-label="Show password">👁</button>
          </div>
          <button type="submit" class="kbpl-auth-btn" id="kbplAuthSubmit">🔓 Unlock Access</button>
        </form>
        <div class="kbpl-auth-err" id="kbplAuthErr"></div>
        <div class="kbpl-auth-foot">Stays unlocked on this device until you lock it (or press Ctrl+Shift+L).<br/>In OBS Studio: right-click Overlay → Interact → enter password once.</div>
      </div>
    `;
    document.body.appendChild(wrap);
    gateEl = wrap;

    const form = wrap.querySelector("#kbplAuthForm");
    const input = wrap.querySelector("#kbplAuthInput");
    const eye = wrap.querySelector("#kbplAuthEye");

    eye.addEventListener("click", () => {
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      eye.textContent = showing ? "👁" : "🙈";
      eye.setAttribute("aria-label", showing ? "Show password" : "Hide password");
      input.focus();
    });

    form.addEventListener("submit", (e) => {
      e.preventDefault();
      attemptUnlock();
    });

    // Prevent typing password characters (1-8, S, U, Z, R) from triggering global auction shortcuts
    input.addEventListener("keydown", (e) => {
      if (e.ctrlKey && e.shiftKey && (e.key === "L" || e.key === "l")) return;
      e.stopPropagation();
    });

    return wrap;
  }

  function showLock() {
    isUnlocked = false;
    const el = buildGateDOM();
    el.classList.remove("is-hidden");
    document.documentElement.classList.add("kbpl-locked");
    const input = el.querySelector("#kbplAuthInput");
    const err = el.querySelector("#kbplAuthErr");
    if (err && Date.now() >= lockoutUntil) err.textContent = "";
    if (input) {
      input.value = "";
      setTimeout(() => input.focus(), 60);
    }
  }

  function hideLock() {
    isUnlocked = true;
    document.documentElement.classList.remove("kbpl-locked");
    if (gateEl) gateEl.classList.add("is-hidden");
    window.dispatchEvent(new Event("kbpl:unlocked"));
  }

  function triggerShake(msg) {
    if (!gateEl) return;
    const card = gateEl.querySelector("#kbplAuthCard");
    const err = gateEl.querySelector("#kbplAuthErr");
    if (err) err.textContent = msg;
    if (card) {
      card.classList.remove("shake");
      void card.offsetWidth;
      card.classList.add("shake");
    }
  }

  function startCooldown() {
    if (cooldownTimer) clearInterval(cooldownTimer);
    const btn = gateEl && gateEl.querySelector("#kbplAuthSubmit");
    const tick = () => {
      const left = Math.ceil((lockoutUntil - Date.now()) / 1000);
      if (left <= 0) {
        clearInterval(cooldownTimer);
        cooldownTimer = 0;
        failCount = 0;
        if (btn) btn.disabled = false;
        const err = gateEl && gateEl.querySelector("#kbplAuthErr");
        if (err) err.textContent = "";
        return;
      }
      if (btn) btn.disabled = true;
      const err = gateEl && gateEl.querySelector("#kbplAuthErr");
      if (err) err.textContent = `Too many attempts. Try again in ${left}s…`;
    };
    tick();
    cooldownTimer = setInterval(tick, 300);
  }

  async function attemptUnlock() {
    if (!gateEl) return;
    if (Date.now() < lockoutUntil) {
      startCooldown();
      return;
    }
    const input = gateEl.querySelector("#kbplAuthInput");
    const entered = (input && input.value ? input.value : "").trim();
    if (!entered) {
      triggerShake("Please enter the password.");
      return;
    }
    const expectedHash = await hashPin(getActivePin());
    const enteredHash = await hashPin(entered);
    if (enteredHash === expectedHash) {
      try {
        localStorage.setItem(STORAGE_KEY, enteredHash);
      } catch (_) {}
      failCount = 0;
      lockoutUntil = 0;
      hideLock();
      return;
    }
    failCount += 1;
    if (input) {
      input.value = "";
      input.focus();
    }
    if (failCount >= MAX_FAILS) {
      lockoutUntil = Date.now() + LOCKOUT_MS;
      startCooldown();
    } else {
      triggerShake(`Incorrect password (${MAX_FAILS - failCount} tries left).`);
    }
  }

  async function checkStoredSession() {
    let saved = "";
    try {
      saved = localStorage.getItem(STORAGE_KEY) || "";
    } catch (_) {}
    if (!saved) {
      showLock();
      return;
    }
    const expectedHash = await hashPin(getActivePin());
    if (saved === expectedHash) {
      hideLock();
    } else {
      try {
        localStorage.removeItem(STORAGE_KEY);
      } catch (_) {}
      showLock();
    }
  }

  function lockNow() {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (_) {}
    showLock();
  }

  async function syncCurrentPin() {
    if (!isUnlocked) return;
    try {
      const h = await hashPin(getActivePin());
      localStorage.setItem(STORAGE_KEY, h);
    } catch (_) {}
  }

  // Block all auction keyboard shortcuts while locked; allow Ctrl+Shift+L anytime to lock
  window.addEventListener(
    "keydown",
    (e) => {
      if (e.ctrlKey && e.shiftKey && (e.key === "L" || e.key === "l")) {
        e.preventDefault();
        e.stopPropagation();
        lockNow();
        return;
      }
      if (!isUnlocked) {
        const target = e.target;
        const insideGate = gateEl && target && gateEl.contains(target);
        if (!insideGate) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
    },
    true
  );

  // Immediately put up lock screen while verifying stored hash to prevent flash of unlocked UI
  showLock();
  checkStoredSession();

  window.KBPL_AUTH = {
    lock: lockNow,
    isUnlocked: () => isUnlocked,
    syncCurrentPin,
    recheck: checkStoredSession,
  };
})();
