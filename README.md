# Lobby Ready

**Play it: https://lobby-ready.vercel.app/**

Find your best sensitivity and warm up your aim before you queue in Valorant, CS2, Apex or Overwatch 2.

## Run it

```powershell
npm install
npm run dev
```

Then open http://localhost:5173 in **Chrome or Edge**. They give the page raw mouse input, which skips Windows mouse acceleration, so the turn speed matches your game.

## What's in it

- **Your setup:** pick your game, type your in-game sens and DPI, and see your cm/360 and eDPI.
- **Same feel in other games:** your sens converted to every supported game, at any DPI.
- **Pre-game warmup:** 5 drills, about 3½ minutes, picked for your game (flicks and precision for tactical shooters, more tracking for hero and battle-royale games). At the end it compares you with your usual level.
- **Sensitivity finder:** an A/B test. Each round you play a fast and a slow sens (12 s of flicks, then 8 s of strafe tracking). The winner's half of the range is kept, and the range halves each round. If the scores are too close to call, you pick the one that felt better. Run it on a few different days and use the average it shows.
- **Tactical drills (Valorant / CS2):** duels against enemies that use cover. Only headshots kill, walls block shots, and an enemy left in the open for too long wins the duel.
  - **Angle Hold:** enemies swing out from behind walls or stand up behind a crate. Measures time to kill and how far your crosshair sat from head height.
  - **Jiggle Peek:** quick shoulder peeks before the real swing. Shots into the cover count against you.
  - **Counter-Strafe:** strafe out with A/D (Q/D on AZERTY, shown on screen), stop, shoot. Shots above a quarter of top speed go wide. A speed bar under the crosshair shows when you're accurate.
- **Aim drills:** Grid Flick, Wide Flick, Micro Precision, Strafe Track and Smooth Track, with best scores, trends and an overshoot hint. Every drill gets a grade (S to D) against your own average.
- **Sens dial:** your cm/360 on a gauge from fast to slow, with the common range for your game and your last finder result.
- **Today:** whether you've warmed up today, how it went, and your warmup streak over the last 7 days.
- **Squad finder · Find a 5th:** Valorant ranked won't let a party of four queue. Join a lobby that needs one more player, or post yours and accept players who ask to join. Lobbies show the ranks they accept, region, languages, mic, and the host's warmup and headshot rate. Once you're accepted, you both see each other's Riot ID (and Discord name, if shared) to add each other in Valorant. Report and block are on every lobby and request. It runs on demo lobbies until you connect a Supabase project, see [Squad finder setup](#squad-finder-setup).

The look: near-black base, one "volt" accent (`#d4ff3a`), Unbounded for display type, Inter for text and JetBrains Mono for numbers. The design tokens are at the top of `src/style.css`.

Everything is saved in the browser (localStorage).

## Squad finder setup

Without setup, the squad finder shows simulated lobbies (marked "Demo"). To make it live, connect a free Supabase project and Discord login. It takes about 15 minutes.

1. **Create the project.** Sign up at [supabase.com](https://supabase.com) and create a project in the region closest to your players.
2. **Create the database.** In the project, open **SQL Editor → New query**, paste all of [`supabase/schema.sql`](supabase/schema.sql), and click **Run**.
3. **Create a Discord app.** At [discord.com/developers/applications](https://discord.com/developers/applications), click **New Application**, then open **OAuth2**:
   - copy the **Client ID** and **Client Secret**;
   - under **Redirects**, add `https://<your-project-ref>.supabase.co/auth/v1/callback`. Supabase shows this exact address in the next step.
4. **Turn on Discord login.** In Supabase, open **Authentication → Sign In / Providers → Discord**, switch it on, paste the Client ID and Secret, and save.
5. **Allow your app's address.** In **Authentication → URL Configuration**:
   - set **Site URL** to `http://localhost:5173`;
   - add the same address under **Redirect URLs**.
   If Vite starts on another port, add that one too. When you put the app online, add its real address here.
6. **Connect the app.** Copy `.env.example` to `.env.local`, and fill in your **Project URL** and **publishable key** from **Project Settings → API Keys**. The older `anon` key works too. Never use the secret or `service_role` key.
7. **Restart** `npm run dev`. The squad finder now shows **Live**, with a **Sign in with Discord** button.

To test it alone, sign in with two Discord accounts: one in a normal window and one in a private window.

**What's protected.** The rules live in the database, so a modified app can't skip them:
- Other players see your Riot name without the #tag, rank, role, languages, mic, today's warmup and drill stats.
- Your full Riot ID, and your Discord name if you share it, only go to players you team up with (you accepted them, or they accepted you).
- The rank range is checked when someone asks to join.
- Each host has one open lobby at a time, at most 10 lobbies an hour.
- Each player has at most 3 waiting requests and 30 requests an hour.
- A lobby is full at 5 players, and its waiting requests are declined.
- Blocking hides each other's lobbies and ends any request between you.
- Signed-out visitors can't read anything.

**Running it:**
- Reports are in **Table Editor → reports**.
- To undo a block, delete its row in **blocks**.
- Old lobbies stay in the table. To clear them every night, turn on the `pg_cron` extension (**Database → Extensions**), then run this once in the SQL Editor (it also removes their requests):
  ```sql
  select cron.schedule('squad-cleanup', '0 4 * * *', $$delete from public.lobbies where created_at < now() - interval '1 day'$$);
  ```

**Limits to know:**
- Rank, warmup and drill stats are typed in or measured by each player's own app, so they can be faked. Checking real ranks needs Riot's official API and an approved app.
- Every change reloads the visible lists. That's fine for hundreds of players at once, but would need lighter updates for thousands.

## Sharing on X

- **Link preview:** the meta tags in `index.html` point to `public/og.png` (1200×630). To change the picture, edit `tools/og.html`, open it on the dev server (`/tools/og.html`) and screenshot it at 1200×630 (`?icon` gives the 180×180 app icon). For screenshots with sample history, open `/tools/seed.html` once in a separate browser profile; `/tools/theme.html?dark` sets the theme and `/tools/card.html` shows a sample result card (dev server only).
- **Trailer:** `tools/trailer.html` is the launch video: the real app in an iframe, played by an aim bot, with animated titles. Open `/tools/trailer.html` on the dev server to watch it live (`?t=20` starts 20 s in). `node tools/record-trailer.mjs` records it frame by frame on a frozen clock (`tools/vclock.js`) and encodes `launch/lobby-ready-trailer.mp4` (1080p, 60 fps) with Edge's H.264 and AAC encoders. The soundtrack is synthesized in `tools/soundtrack.js`: an original 120 BPM track cut to the trailer, plus the bot's shots and hits at the frames they happened. It needs Playwright (set `PLAYWRIGHT` to its folder if it isn't installed) and Microsoft Edge. `--stills 3,9.5` saves single frames for quick checks.
- **Post on X** buttons on drill results, the warmup summary and the sensitivity result open a prefilled post with a link to the site. **Share image / Copy image** makes a result card: on phones it opens the share sheet, on desktop it copies the picture so you can paste it into the post.
- **Lobby links:** `lobby-ready.vercel.app/?squads` opens the squad finder. Your open lobby has a "Find players on X" button that posts it with that link.
- **Themes:** light by default, dark with the moon button. The choice is kept in the browser (`lobby-ready/theme`). Drills always use the dark look.

## Putting it online

The site is hosted on Vercel at **https://lobby-ready.vercel.app/**. Vercel is connected to this GitHub repository: every push to `main` builds and publishes it in about a minute, and every other branch gets its own preview link.

```powershell
git add -A
git commit -m "Describe your change"
git push
```

The build reads `VITE_SUPABASE_URL` and `VITE_SUPABASE_KEY` from the Vercel project's **Settings → Environment Variables**. The site's address must also be in Supabase under **Authentication → URL Configuration** (Site URL and Redirect URLs), or Discord sign-in sends people back to the wrong place.

The old address, `abde03.github.io/lobby-ready/`, still works: `.github/workflows/deploy.yml` publishes `redirect/index.html` to GitHub Pages, which forwards visitors (and their `?squads` link) to lobby-ready.vercel.app. Changes to `supabase/schema.sql` are not applied automatically: run them in the SQL Editor.

## How the matching works

Every game turns the camera a fixed number of degrees per mouse count ("yaw"): Valorant 0.07, CS2 and Apex 0.022, Overwatch 2 0.0066. Turn per count = sens × yaw. The app uses that same number, so a flick here covers the same angle as in your game. FOV only changes how the game looks, not the distance of a 360° turn. Set it under Advanced to match your game.

## Code map

| File | What it does |
| --- | --- |
| `src/games.js` | Game yaw values, cm/360 and sens conversion math |
| `src/engine.js` | Three.js range, raw mouse input (Pointer Lock), strafe keys, targets, cover, hit detection and line of sight |
| `src/scenarios.js` | The drills and their scoring |
| `src/runner.js` | Countdown, timer, pause on Esc; `await runner.play(step)` runs one drill |
| `src/finder.js` | The sensitivity-finder search |
| `src/squads.js` | Squad finder screen |
| `src/squad-live.js` | Squad finder data on Supabase: Discord login, lobbies, requests, live updates (loaded only when configured) |
| `src/squad-demo.js` | Simulated lobbies and players for demo mode |
| `src/squad-common.js` | Ranks, roles, regions and shared helpers |
| `supabase/schema.sql` | Squad finder database: tables, access rules, limits |
| `src/main.js` | Screens, warmup routines, results |

Add `?nolock` to the URL to run without capturing the mouse (for automated testing). In dev mode, `window.__app` exposes the engine and runner.

## Ideas for next steps

- Package it as a desktop app (Tauri or Electron) with a tray icon and a "warm up" hotkey.
- More games (Fortnite, Rainbow Six Siege, Call of Duty, Marvel Rivals) once their yaw values are verified.
- Custom warmup routines, daily progress charts, and accounts to sync between PCs.
- Squad finder: browser notifications when someone asks to join or accepts you, a "blocked players" list to unblock, and verified ranks through Riot's official API (needs Riot's approval).
