# The £100m Auction

A private, live multiplayer auction for 2–10 mates. Each manager gets £100m to buy a 4-3-3 from a pool of 300 real players, revealed one player at a time. The host picks the pool:

| Mode | Pool | Needs |
|---|---|---|
| **Premier League — Current Top 300** (default) | Top 300 by FPL points this season | nothing (FPL is public) |
| La Liga / Serie A / Ligue 1 / Bundesliga — Current Top 300 | Top 300 by contribution score (league minutes × average match rating ÷ 90), current squads only | `API_FOOTBALL_KEY`, or a CSV import on /admin |
| **World Football — Top 300 Players Ever** | Curated all-time ranking across leagues and eras | nothing (bundled list) |
| **Premier League — All-Time Top 300** | Curated ranking of Premier League careers from 1992 | nothing (bundled list) |
| Demo — Fictional Players | Made-up players, clearly labelled | nothing |

- **Stack:** Node.js (22.13+ / 24 recommended), Express, Socket.IO, SQLite (Node's built-in `node:sqlite`, no native build). Plain HTML/CSS/JS frontend, no build step.
- **One process, one SQLite file.** Run it on any small VPS behind Caddy (automatic HTTPS) on your own domain.

---

## 1. Run it locally

```powershell
npm install
copy .env.example .env      # then edit .env: at least ADMIN_PASSWORD and SESSION_SECRET
npm start
```

Open http://localhost:3000. On first start the server fetches FPL data (a few seconds). The admin page is at http://localhost:3000/admin.

Practise on your own by adding computer managers to a room that's still in its lobby:

```powershell
npm run bots -- ROOMCODE 3
```

Run the tests:

```powershell
npm test
```

## 2. Get your mates into the first room

1. Open the site, enter your name and team name under **Host a room**, then press **Create room**.
2. Share the 5-letter code or the invite link (`https://your-domain/r/CODE`). On phones, **Share** opens the share sheet.
3. Mates open the link, enter a name and team, then tap **I'm ready**. No accounts are needed.
4. When 2–10 managers are ready, press **Start the auction**. The room then locks. Anyone not ready is left out.
5. If someone changes phone mid-game, the host taps **rejoin link** next to their name (Activity panel). The link works once, for 30 minutes, and moves their seat to the new device.

Refreshing or reconnecting from the same browser restores your seat automatically. A standing bid survives a disconnection.

## 3. How the game works

- The server freezes the player snapshot when the room starts, so transfers or points updates can't change a live game.
- The server shuffles the pool and reveals one player at a time. The order stays secret. It only reveals a player at least one unfinished manager can legally buy. Unsold players are set aside and come back once no other eligible unseen players remain. Near the end, if everyone left still needs a keeper, keepers come straight away.
- Each player opens at £1m with no bidder and a 15-second clock. Bids are whole £1m. A bid in the last five seconds resets the clock to five seconds. Pass is final for that player. The leading bidder can't withdraw or outbid themselves.
- **Your max bid** keeps £1m back for every slot that would still be empty after the purchase (£20m with four empty slots gives a £17m max).
- Before accepting a bid, the server checks that the player fits your XI, rearranging your signings between their eligible positions if needed. It also checks, with a max-flow over the whole room, that every team can still be completed, counting multi-position players once. Failures give a reason, e.g. "Another team needs the last eligible right-back."
- Bids carry the exact amount and lot number, so a stale tap is rejected ("Ben has already bid £8m. Next bid is £9m."). It never silently becomes a higher bid. Every action has an id, so retries and double taps are de-duplicated. Each sale is written in one SQLite transaction, with unique constraints on (room, lot) and (room, player).
- **After full time** everyone votes for the best XI (not their own). Once the votes are in, a **mini league** kicks off: every team plays every other team home and away, one matchday every 6 seconds, with live results, scorers, a table and top scorers. Results come from each XI's attack and defence ratings (where its players rank in the mode's top 300, not what they cost) plus a seeded random draw, with a small home advantage. The host can skip to the final table.
- Shortcuts: **B** bid the next amount, **P** pass, **J** jump-bid box, **1–4** switch Auction / My XI / Pool / Activity, **←/→** flick teams on the final screen.

## 4. Player data

Each mode has its own pool, snapshot and admin page view. A mode is only playable when its pool has exactly 300 unique players with playable positions **and** can fill a legal 4-3-3 for every manager in the room (checked with the same max-flow, multi-position players counted once). Otherwise the lobby shows the exact reason and Start is disabled. The server never swaps in demo players or players from another mode. The pool is frozen into the room when the host opens the transfer window.

### Premier League — Current Top 300

| What | Where it comes from |
|---|---|
| Players, clubs, FPL points, minutes | `fantasy.premierleague.com/api/bootstrap-static/` (public, no key), fetched server-side every 6 hours and on demand from /admin |
| Eligibility | 20 current PL clubs only. Players FPL marks as left or loaned out (`status = u`) or removed are excluded, and duplicates are collapsed. |
| Ranking | FPL total points, then minutes, then FPL player ID. The top 300 is labelled **Top 300 by FPL points** with season, source and last successful refresh. |
| Detailed positions | In order: (1) your edits in /admin or a CSV import, (2) football-data.org if you add a free key, (3) the bundled seed mapping `data/positions-seed.csv`, (4) a provisional guess from FPL's broad category, **flagged for review** |
| Outages | The last good snapshot is kept in SQLite and used, with a note, if FPL is down. With no data at all, the mode is unavailable and the lobby says why; the host can pick another mode, including the clearly labelled **Demo** mode with fictional players. Demo players are never presented as the real top 300. |

**Review positions before your first game.** FPL only says GK/DEF/MID/FWD. The seed mapping covers about 270 of today's top 300, written from general football knowledge, so treat it as a starting point. Players who joined recently or whom the seed doesn't know are flagged. Open **/admin**, sign in with `ADMIN_PASSWORD`, and fix anything marked *Review*. Edits apply to rooms started afterwards.

CSV import (`/admin`):
- *Correct positions only*: columns `player_id` or `fpl_code`, plus `positions` (`RW|ST`). The other columns are optional.
- *Replace the whole player list*: `player_id, name, club, fpl_points, minutes` plus optional `fpl_code, positions`. Needs at least 300 rows; it is re-ranked by points, then minutes, then ID. Switch back to live data from the same page.
- See `data/sample-players.csv` for the format. **Export CSV** gives you the current 300 to edit.

### La Liga, Serie A, Ligue 1, Bundesliga — Current Top 300

- Source: API-Football (`v3.football.api-sports.io`): the current season from `/leagues`, the clubs from `/teams`, current squads from `/players/squads`, and season statistics from `/players`. The server makes all calls, about one every 6.5 seconds to stay inside the free plan's per-minute limit, so a full league takes a few minutes. The free plan's daily cap allows about one refresh per league per day.
- Ranking: **contribution score** = league minutes × minute-weighted average match rating ÷ 90. Ties go to more minutes, then the lower API-Football ID. Only players in a current squad of that league count, which handles transfers out. One entry per player.
- Positions: football-data.org squad positions when `FOOTBALL_DATA_API_KEY` is set (codes PD, SA, FL1, BL1); otherwise a broad guess from API-Football, flagged for review on /admin.
- No key? Import a 300-row CSV for that mode on /admin (`rank, player_id, name, club, club_name, score, minutes, rating, positions`).

### World Football and Premier League all-time lists

Bundled, curated lists in `data/modes/` (`world-legends.csv`, `pl-legends.csv`), with their edition date in `data/modes/editions.json`. `data/modes/README.md` sets out the selection criteria. Each card shows the player's era and a representative club. These are editorial rankings, so review and adjust them: export from /admin, edit, and import (`rank, player_id, name, full_name, club, club_name, era, positions`). Duplicate names are rejected.

### Notes on positions

football-data.org's documentation only shows broad squad positions (Goalkeeper/Defence/Midfield/Offence). The integration uses detailed values if the API returns them and otherwise ignores them, so the seed mapping and your edits are the dependable source.

## 5. Deploy on your own domain

**Easiest: Railway.** Follow [DEPLOY-RAILWAY.md](DEPLOY-RAILWAY.md). There's no server to manage and it's about $5/month. The options below are for running your own server.

You need:
- **A domain** (you have one). Add an `A` record, e.g. `auction.yourdomain.co.uk`, pointing at your server's IP.
- **A small Linux server** with a public IP and persistent disk. Any £4–6/month VPS works (Hetzner, DigitalOcean, Linode and similar). 1 vCPU and 1 GB RAM is plenty for several rooms of 10.
- Optional: a **free football-data.org API key**.
- No paid APIs are required. FPL needs no key.

### Option A: Docker Compose (simplest)

```bash
git clone <your copy> /opt/auction && cd /opt/auction
cp .env.example .env && nano .env          # ADMIN_PASSWORD, SESSION_SECRET, optional HOST_PASSCODE
nano deploy/Caddyfile                      # replace auction.example.co.uk with your domain
docker compose up -d --build
```

Caddy obtains HTTPS certificates automatically once DNS points at the server and ports 80/443 are open. The database lives in the `auction-data` volume.

### Option B: Plain Node + Caddy

```bash
sudo apt install -y caddy          # see caddyserver.com/docs/install
# Install Node 24 (e.g. from nodesource or nvm)
sudo useradd -r -m -d /opt/auction auction
sudo -u auction git clone <your copy> /opt/auction
cd /opt/auction && sudo -u auction npm ci --omit=dev
sudo -u auction cp .env.example .env && sudo -u auction nano .env   # set HOST=127.0.0.1, TRUST_PROXY=1
sudo cp deploy/auction.service /etc/systemd/system/ && sudo systemctl enable --now auction
# /etc/caddy/Caddyfile:  your.domain { encode zstd gzip
#                                      reverse_proxy 127.0.0.1:3000 }
sudo systemctl reload caddy
```

### Operating notes
- **Back up** `data/auction.db` (or the Docker volume). It holds rooms, sales, snapshots and your position edits.
- Set **`HOST_PASSCODE`** so only people you give it to can create rooms. Joining still only needs the room code.
- Keep it to **one process**: live timers run in memory and are restored from SQLite after a restart. Don't run several replicas behind a load balancer.
- WebSockets must pass through your proxy. Caddy does this by default; for Nginx add the `Upgrade`/`Connection` headers.
- Player photos load from premierleague.com when available, with initials as the fallback. Set `SHOW_PLAYER_PHOTOS=0` to always use initials.

## 6. Configuration

See `.env.example`. All credentials stay server-side; the browser never sees API keys or the admin password.

## 7. Project layout

```
src/shared/formation.js   4-3-3 slots, positions, squad placement/rearranging (shared with the browser)
src/engine/feasibility.js room-wide max-flow check: can every team still be completed?
src/engine/room.js        auction state machine (bids, passes, clock, reveal order, budgets)
src/rooms.js              rooms in memory + SQLite persistence, timers, socket broadcasts
src/shared/modes.js       the game modes (shared with the browser)
src/data/                 FPL and API-Football fetch & ranking, positions, football-data.org, CSV, demo pool
data/modes/               curated all-time lists, their edition dates and selection criteria
src/server.js             Express + Socket.IO entry point
src/admin.js              /api/admin (refresh, positions, CSV)
public/                   the game UI and admin page
test/                     engine unit tests + real multi-client socket tests
```
