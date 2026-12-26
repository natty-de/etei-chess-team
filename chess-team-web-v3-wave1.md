# Chess Team Web: Version 3, Wave 1 (Fixes and Look)

## 0. Instructions for the builder
- v2 is live. Read the code first and do not break existing features or data.
- Build only Wave 1. Chat, the players/online page and the AI coach come later.
- Work locally. Do not push to GitHub until I approve.
- The database and Edge Functions are shared with the live site: new migration (`0003_...`), additive and backward compatible, with RLS and explicit grants.
- No secrets in code, Git or chat. Stop only when you need me.

## 1. Fixes
- **No page scrolling on moves.** Scroll only inside the move list (set its `scrollTop`; do not use `scrollIntoView`). Applies to live games, review, analysis and vs computer.
- **Captured pieces:** by each player's name, show the pieces they captured, grouped by type, with `+N` next to the side ahead in material (1, 3, 3, 5, 9). Must be right after promotions, en passant and when stepping through history.
- **Same look in every browser:** set `color-scheme`, define every color explicitly, bundle fonts, style form controls. Check Chrome, Firefox, Edge, Safari/iOS and Android, including forced or system dark mode.

## 2. Navigation
- The main menu becomes icons (Home, Play, Computer, Analysis, and so on), with accessible labels and a highlighted current page. Use original or openly licensed SVG icons.
- A profile icon opens a side bar with **Profile**, **Settings** and Log out. Visitors get Settings (theme only) and Log in.
- The side bar closes on outside tap, Escape and navigation.

## 3. Settings
- Password change (logged in) and recovery email.
- **Board theme:** at least 6 board color sets, with preview.
- **Accent theme:** replace cyan with a preset or a custom color. Keep text readable on any choice.
- Saved to the account so it follows the player to any device. Visitors: saved in the browser. A reset button restores cyan.

## 4. Game history
- On a player's page, each row shows the **opponent's name** (no "vs"), the date, and an icon: green `+` win, red `−` loss, grey `=` draw, each with an accessible label.
- Home's recent games shows both names with the same icons instead of `1-0`.
- Exports keep standard PGN results.

## 5. Game-over pop-up
- Appears when a live, on-board or computer game ends: result, reason, both players, accuracy and move-label counts, **Game Review** button, close button.
- Analysis runs with a progress bar and does not block the buttons.
- Respect the rule that the engine is locked while the user has another active game.

## 6. Play during review
- On the review board, the user can move pieces from any position to try a line.
- The engine keeps analyzing: eval bar, best-move arrow and a label for the tried move.
- Show "Exploring" with a **Back to game** button. The saved game never changes.

## 7. Accurate move labels
- Labels must be repeatable: the same game gives the same labels every time, on reload too.
- Use a fixed node budget or depth (target depth 16 or higher), clear engine state between positions, MultiPV at least 2, and no time-based limits.
- Re-check any Brilliant, Great, Mistake, Miss or Blunder candidate at higher depth before assigning it.
- Never label from an unfinished search. Forced (only legal) moves are never Brilliant or Great.
- Brilliant requires a real sacrifice, verified by following the best line, not just a hanging piece.
- Run in a Web Worker with progress and cancel. Cache results. Measure review time on a phone and tell me.
- Build a test set of at least 30 positions with expected labels (both colors, sacrifices, mates, stalemate, promotions, quiet moves). Report real pass and fail results, and do not change expected answers just to make tests pass.

## 8. Done when
- Moving never scrolls the page.
- Captured pieces and `+N` are correct.
- Theme choices survive logging in on another device.
- Reviewing the same game twice gives identical labels.
- Give me a short test checklist.
