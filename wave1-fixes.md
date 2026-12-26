# Wave 1 Fixes (from my testing)

Keep all existing features. Work locally, do not push until I approve. Database changes must be additive.

## A. Broken things (fix first)
1. **Admin, Edit game:** the Paste PGN / Board / Result only tabs do nothing. Each must show only its own content, and Save must use the selected one.
2. **Admin, Create game:** same problem. "Result only" still shows the PGN field. Hide the timer for On board, and hide Min/Inc unless Custom is selected.
3. **Every button:** go through every screen as visitor, player and admin and check each button, tab and toggle does its job. List what was broken.
4. **Board colors are inverted:** a1 must be a DARK square and h1 a light one, for every board theme, flipped or not. The file letters are also misaligned (see bottom row). Test both.
5. **Review:** after "Analysis stopped", the Cancel button and full progress bar stay. Show a Resume or Restart button instead, and say if the summary is partial.

## B. Game options (gear icon)
6. **Analysis, review and vs computer:** a gear icon with on/off switches: eval bar, best-move arrow, engine, move labels/icons, sound, coordinates, legal-move dots, captured pieces.
7. **Games against players:** gear shows only chess.com-style play options: premoves, sound, coordinates, legal-move dots, piece animation, auto-queen, move confirmation. No engine features at all. A premove must be sent only if it is legal when the turn arrives.
- Remember choices per account (browser storage for visitors).

## C. Look and navigation
8. **Accent theme everywhere:** logo/site icon, favicon, captured pieces area, eval bar text, focus rings, toggles, tabs, and anything else still hard-coded. Changing the board theme affects only the board.
9. **Replay controls:** clean icons only (start, back, forward, end), no text, with accessible labels.
10. **Back arrow** at the top left of every inner page, returning to the previous page (Home if there is none).
11. **Profile page:** profile information only. Password, recovery email and themes live in Settings.

## D. Challenge notifications
12. While a player is on the site, a new challenge shows a small pop-up with Accept and Decline that disappears after about 8 seconds.
13. The Play icon shows a small pulsing dot while a challenge is pending, until it is accepted, declined, cancelled or expires. Challenges expire after 10 minutes. The dot also appears after reloading.

## E. Done when
- Test each item above and report pass or fail honestly. If you could not test something in a real browser, say so.
- Fix other bugs you find and list them.
