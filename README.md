# KBPL Season 1 — Live Auction System

Broadcast-style live player auction app for the **Kavindapadi Box Premier League (Season 1)** with real-time bidding, face-focus player cards, full-screen display graphics, and a transparent OBS Studio overlay.

## Live URLs (GitHub Pages)

- **Auction Hub:** https://arthanareeswarar.github.io/kbpl-auction/
- **Control Panel & Admin:** https://arthanareeswarar.github.io/kbpl-auction/control.html
- **Display Graphics (1920×1080):** https://arthanareeswarar.github.io/kbpl-auction/display.html
- **OBS Broadcast Overlay:** https://arthanareeswarar.github.io/kbpl-auction/overlay.html

> **Note:** GitHub Pages hosts static files only. To sync **Phone ↔ Smart TV ↔ OBS** live over the internet for **\$0**, enable the built-in **Firebase Realtime Database (Spark Plan)** setup below — or run `start_kbpl.bat` for local Wi-Fi sync.

## Free Cloud Sync Setup (Firebase Spark Plan — \$0/month, No Credit Card)

1. Go to [Firebase Console](https://console.firebase.google.com/) → **Create a project** (free Spark plan).
2. Open **Build → Realtime Database → Create Database** (pick **Singapore / `asia-southeast1`**, start in **Test mode** for quick testing).
3. Copy your **Database URL** (looks like `https://your-project-default-rtdb.asia-southeast1.firebasedatabase.app`).
4. Paste it into **either**:
   - **No-code option:** Open `control.html` → **Admin Setup & Edit** → **0. Free Cloud Sync** → paste URL → **Save & Connect**, then copy the **One-Tap Share Links** to your Phone, TV, and OBS.
   - **Permanent option (best):** Paste it into `assets/firebase-config.js` and push to GitHub so every device auto-connects automatically.
5. In Firebase Console → **Realtime Database → Rules**, paste the contents of `database.rules.json` (after the auction ends, change `".write": true` to `".write": false` to lock the final squads).

*Bandwidth optimization:* Undo `history` stays local on the operator's device and only the last 25 log entries are synced, keeping each update around **~45 KB** (easily inside Firebase's free 10 GB/month limit).

## Local Wi-Fi Live Sync Server

Double-click `start_kbpl.bat` (or run `python server.py`).

- Auto-saves live auction state to `auction_state.json` (ignored by git)
- Syncs desktop, phone, Smart TV, and OBS in real time over Server-Sent Events (`/api/events`) with polling fallback
- Displays your current Wi-Fi links automatically on `index.html` and in the terminal

## Keyboard Shortcuts (`control.html`)

- `1`–`8`: Place bid for Team 1–8
- `S`: Mark player **SOLD**
- `U`: Mark player **UNSOLD**
- `Z`: **UNDO** last action
- `R`: Pick random eligible player

## Files

- `index.html` — Hub page with quick links and live Wi-Fi URLs
- `control.html` — Operator bidding console, face-focus editor, and Admin setup (PIN editable in Rules)
- `display.html` — 1920×1080 stage display with animations, confetti, ticker, and break slides
- `overlay.html` — Transparent 1920×1080 OBS Studio Browser Source overlay
- `server.py` / `start_kbpl.bat` — Zero-dependency Python 3 live sync server
- `assets/data.js` — Teams, players, sets, rules, prize pool, and sponsors
- `assets/engine.js` — Auction state engine, sync, crop helpers, CSV import/export, and Web Audio SFX
- `assets/style.css` — Broadcast theme and animations
