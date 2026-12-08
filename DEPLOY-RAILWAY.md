# Put The £100m Auction online with Railway

Once this is done the game runs on Railway's computers 24/7, so your PC can be off. You get a permanent link like `https://the-100m-auction.up.railway.app`, and you can add your own domain too.

**You need:** a GitHub account (free) and a Railway account (railway.com; the Hobby plan is about $5/month and asks for a card). Create both yourself.

The project is already set up for Railway:
- `Dockerfile` builds it.
- `railway.json` keeps it to one copy and health-checks it.
- The save file goes on a Railway volume at `/data`.

---

## Step 1: Put the code on GitHub

1. Sign in at github.com and click **New repository** (the **+** in the top right).
2. Name it `the-100m-auction`, choose **Private**, leave every box unticked, then click **Create repository**.
3. Send Claude the repository's web address (e.g. `https://github.com/yourname/the-100m-auction`). Claude will push the code for you; you'll be asked to sign in to GitHub once in a browser window.

   *Or do it by hand:* on the new repository page click **uploading an existing file**, then drag in everything from the project folder **except** `node_modules`, `tools`, `.env` and `data/auction.db*`.

## Step 2: Create the Railway service

1. Sign in at railway.com with your GitHub account.
2. Click **New Project**, choose **Deploy from GitHub repo**, then pick `the-100m-auction`. If it isn't listed, click **Configure GitHub App** and give Railway access to that repository.
3. Railway starts building straight away. The first build may fail or crash before steps 3 and 4 are done. That's fine.

## Step 3: Add the save-file volume (important)

Without this, rooms and teams are wiped every time Railway restarts the game.

1. In the project canvas, right-click the service (or press **Ctrl+K**) and choose **Add Volume**.
2. Attach it to the `the-100m-auction` service with mount path **`/data`**.

## Step 4: Add your settings (Variables)

Open the service, go to the **Variables** tab, and add:

| Variable | Value |
|---|---|
| `ADMIN_PASSWORD` | a long password you'll remember (for `/admin`) |
| `SESSION_SECRET` | any long random text (Claude can generate one) |
| `HOST_PASSCODE` | *(optional)* a word people must enter to create a room, which stops strangers using your game |
| `API_FOOTBALL_KEY` | *(optional)* turns on the La Liga, Serie A, Ligue 1 and Bundesliga modes. Free key from dashboard.api-football.com |
| `FOOTBALL_DATA_API_KEY` | *(optional)* detailed positions for current-league players. Free key from football-data.org |

Don't add `PORT`, because Railway sets it. `TRUST_PROXY` and `DATABASE_PATH` are already set in the Dockerfile.

Click **Deploy** (or **Apply changes**) when Railway asks.

## Step 5: Get your link

1. Open the service, then **Settings**, then **Networking**, then **Generate Domain**. If it asks for a port, use the number from the deploy log line "The £100m Auction is running on http://localhost:NNNN" (Railway chooses it; usually it detects this for you).
2. Open the link. You should see the home page with "Top 300 by FPL points · Season 2026/27…" under the title. The first data fetch takes a few seconds after each start.
3. Share it with your mates. That's it.

### Optional: use your own domain

Under **Settings**, **Networking**, click **Custom Domain** and type e.g. `auction.yourdomain.co.uk`. Railway shows a `CNAME` record; add it at your domain registrar's DNS page. HTTPS is automatic once DNS updates (usually minutes, up to a day).

---

## After it's live
- **Review player positions:** open `https://your-link/admin`, sign in with `ADMIN_PASSWORD`, and fix anything marked *Review*. Edits are saved on the volume.
- **Updates:** if you change the code and push to GitHub, Railway redeploys automatically. Live games are saved and resume after the restart, but avoid redeploying mid-auction.
- **Keep it at one replica.** The timers for live games run inside a single copy of the app.
- **Cost:** the app is small; check **Usage** in Railway now and then. Removing the service stops all charges.
