# Football Game Hub

Both football games on one server, with a home page where players pick one.

| Address | What it is |
|---|---|
| `/` | Home page: pick a game, community links, how to play |
| `/chain/` | Football Chain |
| `/auction/` | The £100m Auction |
| `/privacy` | Privacy page |
| `/auction/admin` | Auction player-data admin (needs `ADMIN_PASSWORD`) |

Old links still work. `/?room=CODE` goes to Football Chain, and `/r/CODE` goes to the auction.

## What's in it

- **Club colours**: the Settings button (top of every page) lets each player pick their club. The whole site changes colour: the home page and both games. There are 37 clubs from the Premier League and Europe. The choice is saved in that browser.
- **Languages**: English, Spanish, French, German, Italian and Portuguese, chosen in Settings. First-time visitors get their browser's language if it's one of these. Player, club and team names are never translated.
- **All-time legends** (auction): when hosting, playing vs AI or in Room rules, choose **Players: All-time legends**. That's 300 Premier League greats from 1992 to now, ranked by peak rating. There are enough in every position for 10 full teams in any formation, in 11-a-side and 7-a-side.
- **Discord and TikTok**: buttons on the home page, in both games and in the footer.
- **Support button**: set `SUPPORT_URL` to your Ko-fi or Buy Me a Coffee page and a Support button appears in the footer, on the home page and on both games' end screens.
- **Share previews**: posting the site link in Discord, WhatsApp or iMessage shows a proper image and title.
- **Installable**: on a phone, "Add to Home Screen" gives a full-screen app with the logo.

## Run it on your PC

1. Install **Node.js 22.13 or newer** (the LTS version from nodejs.org is fine).
2. Copy your Football Chain database across (see below).
3. Optional: copy `.env.example` to `.env` and fill it in.
4. Double-click **Start Football Game Hub.bat**.

The first run installs what it needs, which takes about a minute. Your browser then opens at http://localhost:3000. The window also shows a "Mates on your Wi-Fi" address for anyone on your network. Close the window to stop the server.

Not on Windows? Run `npm install` and then `npm start`.

## Football Chain's big database

The 134,000-player database is `world.json.gz` (about 4 MB). It isn't included here, so copy it from your old Football Chain folder:

```
Football Chain/server/data/generated/world.json.gz
   →  games/football-chain/server/data/generated/world.json.gz
```

Upload it to GitHub with everything else. Without it, the game still works but uses the small built-in list.

## Settings (.env or Render's Environment tab)

| Setting | What it does |
|---|---|
| `ADMIN_PASSWORD` | Turns on the auction's data admin page |
| `SESSION_SECRET` | Any long random text (Render makes one for you) |
| `DISCORD_URL` | Your Discord invite. The built-in one is https://discord.gg/jbHptvEWmZ, so only set this to change it |
| `SUPPORT_URL` | Your Ko-fi or Buy Me a Coffee page, e.g. `https://ko-fi.com/yourname`. Adds a Support button to the footer, the home page and the end-of-game screens. Hidden until set; links to any other site are ignored |
| `PUBLIC_URL` | Your site's address, if you use your own domain (used for share previews) |
| `HOST_PASSCODE` | Optional: hosting an auction needs this passcode |

## Put it online (Railway)

1. In Railway, create a service from this GitHub repo. It builds with the `Dockerfile`, and every push to `main` redeploys.
2. Add a **volume** to the service mounted at `/data`. Football Chain scores and auction rooms are saved there, so they survive redeploys.
3. In **Variables**, add `ADMIN_PASSWORD` and `SESSION_SECRET` (and any optional settings below). Don't add `PORT`; Railway sets it.
4. In **Settings → Networking**, click **Generate Domain** to get the public address.

## Put it online (Render)

1. Upload everything in this folder to a **new** GitHub repository. Leave out `node_modules`, `.env` and `data`.
2. On Render, choose **New → Blueprint** and pick that repo. It reads `render.yaml` and uses Docker.
3. In the service's **Environment** tab, set `ADMIN_PASSWORD` by hand. Don't use "Add from .env".

Render's free plan has 512 MB of memory. Football Chain's big database takes about 320 MB of that, so both games fit, but with less room to spare. If the service ever restarts with an "out of memory" error, move to the Starter plan.

An update restarts the server and ends any games in progress, so don't update mid-game.

## Changing the words or adding translations

The pages are written in English. Translations live in `tools/translations`:

- `final_keys.json` is the list of English text.
- `t1.txt` to `t6.txt` hold one line per piece of text: `number¦Spanish¦French¦German¦Italian¦Portuguese`.

To fix a translation, edit its line and run `python tools/translations/build.py`. That rebuilds `public/site/lang/*.js`. If you change some English text in a game, add the new wording to the lists the same way, or it will show in English.

## Folder layout

```
server.js               the hub: home page plus both games on one port
public/                 home page, privacy page, logo, icons, share image
public/site/            shared by every page: club colours, languages, settings panel, footer
games/football-chain/   Football Chain (server, page, database tools, tests)
games/auction/          The £100m Auction (server, page, all-time legends, tests)
tools/translations/     the translation lists
data/                   saved scores and rooms (made on first run, not uploaded)
```

## Tests

```
npm test
```
