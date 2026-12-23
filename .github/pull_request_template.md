## What and why

<!-- One focused change per PR. Link the issue: "Closes #123". -->

## How I checked it

- [ ] `node --test ui/src/local_only.test.js` and a `node --check` of the files I touched pass
- [ ] `cd ui/v2 && npm run build` passes (dashboard changes)
- [ ] Ran it locally and looked at the change (paper mode for anything near auto-trade)
- [ ] Screenshots for UI changes (before / after), with no balances, positions or ids in them

## Project rules (CONTRIBUTING.md): tick what applies

- [ ] Auto-trade: paper mode stays the default, live orders still pass the gate, circuit breakers and lot-size check
- [ ] The API stays localhost-only and refuses cross-site writes (`ui/src/local_only.js`)
- [ ] Schema change: a new numbered file in `archive/migrations/` (applied migrations are never edited)
- [ ] No secrets, client codes, chat ids, tokens or personal trading data in code, fixtures, logs or screenshots
