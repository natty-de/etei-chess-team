# Chess Team Web: Version 2 Spec

## 0. Instructions for the builder
- This upgrades the existing, working v1 in this folder. Read the code first.
- Do not break v1 features or delete data. Add a new migration (`0002_...`), never edit `0001_init.sql`.
- Do all phases. Stop only when you need me (passwords, account setup, approvals), and say exactly what to click or type.
- The database and Edge Functions are shared with the live site, so keep changes backward compatible.
- Test locally. Do not push to GitHub Pages until I say so.
- Never put secrets in code, Git or chat. Add explicit grants and RLS for every new table.
- Keep the cyan / black / white theme and phone-first layout.

## 1. Board and speed (fix first)
- Use `chessground` (pinned version, its CSS and piece images served from this repo).
- Both drag-and-drop and tap-to-move, smooth animation, legal move dots, last move and check highlight, coordinates, flip, promotion picker.
- Move and capture sounds (freely licensed), with a mute button.
- **Optimistic moves:** show the move immediately, send it in the background, roll back with a message if the server rejects it.
- Ignore duplicate or older Realtime events. After a reconnect, reload the game.
- Run the Edge Function in the database region (`eu-west-1`) and remove unneeded sequential queries.
- `chessground` and Stockfish are GPL-3.0: add the license and credits to the repo.

## 2. Timer (online only)
- The challenger picks: No timer, 3+2, 5+0, 10+0, 15+10, or custom (1 to 180 minutes, 0 to 60 s increment). The opponent sees it before accepting.
- The server keeps the clocks (remaining time per side, turn start time). The browser only displays them.
- Clocks start after White's first move.
- When time runs out, either client asks the server to check; the server decides. It is a draw if the other side cannot possibly checkmate.
- A player returning to an expired game sees it finished correctly.

## 3. Export (everyone, including visitors)
- Game page: copy PGN, download `.pgn`, copy FEN of the shown position, copy the move list, download the board as PNG.
- Player page: download all games as one `.pgn`, or as `.csv`.
- PGN includes names, date, result, time control and end reason.
- Result-only games export headers and result.
- Escape names properly; prevent CSV formula injection.

## 4. Admin powers
The admin does not play and never appears in standings.
- Create a game between any two players: live online/on-board challenge already accepted, or a recorded game (moves or result only).
- Accept or cancel pending challenges for players.
- Admin-recorded games are public immediately.
- Edit any finished game: players, result, date, moves (on the board or by pasting PGN). Moves are validated.
- Delete a game (with a confirm step).
- Edited games show "edited by admin". Standings update automatically.
- Set a new password for any player.
- The one-active-game-per-player rule still applies.

Player-recorded on-board games still need the opponent's confirmation. No admin approval step.

## 5. Recovery email (optional)
- In My profile, a player (or admin) can add a Gmail address. Require the current password to add or change it.
- Send a confirmation link; only confirmed addresses are used.
- Store it in a private table no browser can read directly. The owner sees it through a function; it is never public.
- Login page: "Forgot password?" asks for the username. Always show the same message, whether or not the account or email exists.
- An Edge Function sends a single-use link (expires in 30 minutes, token stored hashed, rate limited) to `#/reset/<token>`, where a new password is set.
- Send through Gmail SMTP on **port 465** with an app password, stored as Supabase secrets. Walk me through creating it; I type it into my own terminal.
- Keep username login as it is.

## 6. Engine (Stockfish, in the browser)
- Use the single-threaded "lite" WASM build of the `stockfish` npm package, pinned, hosted in this repo, run in a Web Worker, loaded only on engine screens.
- **Play vs computer** (everyone): levels 1 to 8, choose color, undo, resign, export PGN. Not saved to the database, never counts in standings.
- **Game review** (everyone, finished games): eval bar, best-move arrow, step through moves, accuracy per player, and labels Best / Good / Inaccuracy / Mistake / Blunder based on the drop in win chance. Show progress and allow cancel.
- **Analysis board**: move freely from any position, paste PGN or FEN.
- While you have an active game, engine screens are locked for your account.

## 7. Order
1. Board and speed
2. Timer
3. Export
4. Admin powers
5. Engine
6. Recovery email

## 8. Done when
- A move appears instantly, by drag or tap, on a phone.
- Two devices show matching clocks, and running out of time ends the game.
- A visitor can download a PGN that opens in Lichess.
- The admin can record and edit a game and standings follow.
- A reset email arrives and the link works only once.
- A finished game can be reviewed on a phone.
- Players still cannot edit results or move for the opponent using developer tools.
- Give me a short test checklist at the end.
