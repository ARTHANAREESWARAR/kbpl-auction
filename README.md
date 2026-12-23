# KBPL Season 1 — Live Auction System

Broadcast-style live player auction app for the **Kavindapadi Box Premier League (Season 1)** with real-time bidding, face-focus player cards, full-screen display graphics, and a transparent OBS Studio overlay.

## Live URLs (GitHub Pages)

- **Auction Hub:** https://arthanareeswarar.github.io/kbpl-auction/
- **Control Panel & Admin:** https://arthanareeswarar.github.io/kbpl-auction/control.html
- **Display Graphics (1920×1080):** https://arthanareeswarar.github.io/kbpl-auction/display.html
- **OBS Broadcast Overlay:** https://arthanareeswarar.github.io/kbpl-auction/overlay.html

> **Note:** GitHub Pages hosts static files only — `BroadcastChannel` + `localStorage` sync tabs inside the **same browser on the same device**. For live cross-device sync (Phone ↔ Smart TV ↔ OBS) over local Wi-Fi, run the included Python server below.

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
