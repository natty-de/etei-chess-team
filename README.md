# Chess Team Web

A small, mobile-first website for a chess team. Built with plain HTML, CSS, ES modules, Supabase (Postgres, Auth, Realtime, Edge Functions), and pinned `chess.js@1.4.0`. No framework, no build step.

## Files
- `index.html`, `css/styles.css`, `js/` — static frontend (GitHub Pages ready, hash routing).
- `supabase/migrations/0001_init.sql` — tables, indexes, RLS policies, column-level grants, `get_my_profile` RPC, `active_players` and `standings` views, and Realtime publication.
- `supabase/functions/game/index.ts` — Edge Function handling all game actions (challenge, accept, decline, cancel, move, undo, resign, draw offers, abort requests, 24h timeout abort, on-board confirmation, discard) with `chess.js@1.4.0` validation and optimistic concurrency checks.
- `supabase/functions/admin/index.ts` — Admin-only Edge Function (list, add, remove players).
- `supabase/seed.sql` — optional sample games for testing Phase 1.

---

## 1. Set up Supabase

1. Create a new project on [Supabase](https://supabase.com/) (free tier).
2. Open **SQL Editor** and run the full contents of [`supabase/migrations/0001_init.sql`](./supabase/migrations/0001_init.sql).
3. Disable public sign-up:
   - Go to **Authentication → Providers → Email** (or **Authentication → Sign In / Providers**).
   - Turn **off** "Allow new users to sign up" (public sign-ups).
   - Turn **off** "Confirm email" if you ever inspect users, though the `admin` function creates pre-confirmed users.

## 2. Deploy Edge Functions

Install the Supabase CLI, log in, link your project, and deploy both functions:

```bash
supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase functions deploy game --no-verify-jwt
supabase functions deploy admin --no-verify-jwt
```

(`--no-verify-jwt` matches `supabase/config.toml`; both functions explicitly verify the caller's JWT with `auth.getUser(token)` and check `profiles.active` and `profiles.role`.)

`SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` are injected automatically by Supabase into deployed Edge Functions. Optionally set `EMAIL_DOMAIN` if you change `team.example.com`:

```bash
supabase secrets set EMAIL_DOMAIN=team.example.com
```

> **Never** put `SUPABASE_SERVICE_ROLE_KEY` in `js/config.js`, any frontend file, or Git.

## 3. Create the Admin Account (once by hand)

1. In Supabase Dashboard, go to **Authentication → Users → Add user → Create new user**.
2. Enter:
   - **Email:** `admin@team.example.com` (replace `admin` with your chosen lowercase username, using only letters, numbers, and `_`).
   - **Password:** a strong password.
   - Check **Auto Confirm User**.
3. Copy the new user's **UUID** from the users table.
4. Open **SQL Editor** and run (replacing `PASTE_USER_UUID_HERE` and `admin`):

```sql
insert into public.profiles (id, username, display_name, bio, role, active)
values (
  'PASTE_USER_UUID_HERE',
  'admin',
  'Team Admin',
  '',
  'admin',
  true
);
```

5. You can now log in on the site with username `admin` and that password to add and remove players.

## 4. Configure the Frontend

Edit [`js/config.js`](./js/config.js) with your Supabase **Project URL** and **anon/publishable key** (from **Project Settings → API**):

```js
export const CONFIG = {
  TEAM_NAME: "Your Team Name",
  SUPABASE_URL: "https://YOUR_PROJECT_REF.supabase.co",
  SUPABASE_ANON_KEY: "YOUR_SUPABASE_ANON_KEY",
  EMAIL_DOMAIN: "team.example.com",
  CHESS_JS_VERSION: "1.4.0",
};
```

## 5. Optional Sample Data (and cleanup)

To preview standings and game replay with sample games:

1. Log in as admin and add three players: `alice`, `bob`, `charlie`.
2. Run [`supabase/seed.sql`](./supabase/seed.sql) in the SQL Editor.
3. **Before going live**, delete the sample games (SQL comment at the bottom of `supabase/seed.sql`) or remove those test player accounts in Admin.

## 6. Run Locally

Serve the repository folder over HTTP (ES modules do not load from `file://`):

```bash
python -m http.server 8000
```

Open `http://localhost:8000` in your browser (or your phone on the same Wi-Fi using your computer's local IP).

## 7. Deploy to GitHub Pages

1. Push the repository to GitHub (make sure no `.env` or secret keys are committed).
2. Go to **Settings → Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**, pick `main`, folder `/ (root)`, and click **Save**.
4. Because the app uses hash routing (`#/game/123`), deep links and refreshes work on GitHub Pages with no extra server config.

## Security Summary
- Row Level Security is enabled on `profiles` and `games`.
- Visitors can only read `finished` games and public profile columns (`id`, `display_name`, `bio`, `active`).
- Active players can only update their own `display_name` and `bio` (column-level grants).
- The browser cannot write directly to `games`; all game mutations go through the `game` Edge Function with JWT verification, role/turn checks, `chess.js` move validation, and atomic stale-update checks (`expected_fen` / `status`).
- Adding and removing players goes through the admin-only `admin` Edge Function.
- Removed players have `active = false`, auth login banned, and open games cancelled; finished games remain intact while removed players are hidden from standings and the opponent list.
- All dynamic text is rendered via `textContent` / safe DOM nodes, never `innerHTML`.
