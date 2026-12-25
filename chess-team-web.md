# Chess Team Web: Build Spec (Version 1)

## 0. Instructions for the builder
- This is a new project built from scratch. Do not reuse any other code.
- Keep it simple. Build only what is in this file.
- Build in the phases in section 9. After each phase, stop, show how to test it and wait for my OK.
- If something is unclear, ask before guessing.
- Never put secret keys (Supabase service role key) in front-end code or in Git.

## 1. What it is
A small, mobile-first website for our chess team. Anyone (coach included) can see results. Players log in to play recorded games. The admin adds and removes players.

## 2. Tech
- Front end: plain HTML, CSS, JavaScript (ES modules). No framework, no build step.
- Backend: Supabase free tier (Postgres, Auth, Realtime, Edge Functions).
- Chess rules: `chess.js`, pinned version, in both the browser and the Edge Function.
- Board: a simple CSS grid with tap-to-move (tap piece, tap square) and a promotion picker.
- Hosting: GitHub Pages. Use hash routing (`#/game/123`).
- Language: English.

## 3. Look
- Colors: cyan, black, white and shades between. Dark background, cyan accents.
- Put all colors in CSS variables.
- Design for phones first. The board fits the screen width.

## 4. Roles and permissions

| Action | Visitor | Player | Admin |
|---|---|---|---|
| See standings, players, finished games | yes | yes | yes |
| Challenge, play, record | no | yes | no |
| Edit own display name, bio, password | no | yes | no |
| Add or remove players | no | no | yes |

- No public sign-up (disable it in Supabase).
- Login is username + password. Internally map the username to `<username>@team.example.com`.
- Usernames are unique, lowercase letters, numbers and `_`.
- The admin account is created once by hand. Document the steps in the README.

## 5. Screens
1. **Home** (public): team name, Log in button at the top, standings table (name, played, W, D, L, points), recent finished games.
2. **Player page** (public): display name, bio, record, list of games.
3. **Game page** (public): board replay with first / previous / next / last. Result-only games show just the result.
4. **Log in**.
5. **Admin**: list of players, Add player (username, display name, starting password), Remove player (with a confirm step).
6. **Play** (player): pick an opponent, pick a mode, send challenge. Shows incoming and outgoing challenges, results waiting for my confirmation, and my current game.
7. **My profile** (player): edit display name and bio, change password.

## 6. Game rules

### Challenge
- Pick an active player (not yourself) and a mode: **Online** or **On board**.
- The opponent accepts or declines from their own account. The sender can cancel.
- Colors are random, assigned on accept.
- A player can have only one active game at a time.
- No clock in version 1.

### Online mode
- Each player uses their own phone. Moves sync live with Supabase Realtime.
- You can move only on your turn.
- Buttons: Resign, Offer draw (the opponent accepts or declines).
- No undo.
- Closing the page does not end the game. It can be resumed from Play.
- Either player can ask to abort, and it needs the other's agreement. If the opponent never returns, the game can be aborted by the remaining player after 24 hours without a move. Aborted games don't count.

### On-board mode
- Players use a real board. The challenger's phone records for both.
- **Record moves:** tap each move into the phone. Undo is available.
- **Just save the result:** choose White wins, Black wins or Draw, with no moves.
- Buttons: White resigns, Black resigns, Draw.
- When the game ends, the opponent confirms the result on their own account. Only then is it public and counted. If they reject it, the challenger can correct and resend, or discard it.

### Ending
- Checkmate, stalemate, insufficient material, threefold repetition and the 50-move rule end the game automatically.
- Scoring: win 1, draw 0.5, loss 0.
- Standings order: points, then wins, then name.

## 7. Data

**profiles**: id (= auth user id), username, display_name, bio, role (`admin` or `player`), active, created_at

**games**: id, white_id, black_id, challenger_id, mode (`online` / `board`), status (`invited`, `active`, `awaiting_confirmation`, `finished`, `declined`, `cancelled`, `aborted`), result (`1-0`, `0-1`, `1/2-1/2`), end_reason, pgn, fen, draw_offer_by, abort_request_by, last_move_at, created_at, finished_at

Standings are a database view computed from `finished` games. Never store totals by hand.

## 8. Security (required)
- Turn on Row Level Security for every table.
- Visitors read only finished games and public profile fields (id, display_name, bio, active).
- Players also read games they are part of.
- Players may update only their own `display_name` and `bio` (column-level grants). They can never change `role`, `active` or `username`.
- The browser never writes to `games` directly. All game actions (challenge, accept, move, resign, draw, confirm, abort) go through one Edge Function that checks who is calling, whose turn it is, and validates moves with `chess.js`.
- The Edge Function rejects stale updates (two requests for the same move).
- Adding and removing players goes through an admin-only Edge Function, which uses the service role key.
- **Remove** means: set `active = false`, block login, cancel their open games. Their finished games stay. Removed players are hidden from standings and the opponent list.
- Show user text with `textContent`, never `innerHTML`.

## 9. Build phases
1. **Setup and public pages:** Supabase tables, security rules, theme, home, player and game pages with sample data.
2. **Accounts:** login, admin add/remove, profile editing.
3. **Challenges and on-board mode.**
4. **Online mode.**
5. **Polish and deploy:** phone testing, empty and error states, README with setup steps, then remove sample data.

## 10. Done when
- A visitor can see standings and replay a game without logging in.
- The admin can add a player, and that player can log in and edit their name.
- Two phones can play a full online game.
- An on-board game appears publicly only after the opponent confirms.
- A player cannot move for the opponent or edit results, even with browser developer tools.

## Not in version 1
Chess engine and game review (planned next), clocks, ratings, chat, tournaments, notifications.
