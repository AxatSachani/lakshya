# Contributing to Lakshya

Thanks for helping! Lakshya is open source (Apache-2.0). Anyone can fork it, open issues and
send pull requests. **Only the maintainer (@AxatSachani) can approve and merge into `main`.**

## Project rules

These apply to every change, whoever writes it:

1. **Real money is involved.** Auto-trade can place live Angel One orders. Paper mode stays
   the default, every live order passes the gate, the circuit breakers and the lot-size check,
   and the kill switch keeps working. A change near order placement needs a test or a
   written paper-mode check in the PR.
2. **Local only.** The API listens on `127.0.0.1` and refuses requests for other host names and
   cross-site writes (`ui/src/local_only.js`). Don't weaken that, and don't add endpoints that
   bypass it.
3. **No look-ahead.** An idea, signal or statistic may only use data available at its own time.
   Outcomes (T1/T2/SL) are labelled afterwards and never feed back into the idea itself.
4. **Migrations are append-only.** Never edit an applied file in `archive/migrations/`; add the
   next number, and make it safe to re-run (`IF NOT EXISTS`).
5. **No secrets or personal data** in code, fixtures, logs, screenshots or commits: no API keys,
   client codes, TOTP secrets, Telegram chat ids, balances or positions.
6. **Not investment advice.** UI text describes signals; it never tells anyone to trade.

## How a change gets in

1. **Open or pick an issue first** for anything bigger than a typo, so we agree on the approach
   before you write code. Comment that you're taking it.
2. **Fork** the repository and create a branch from `main`:
   `feat/short-name`, `fix/short-name`, `docs/short-name` or `chore/short-name`.
3. **Make one focused change.** Keep unrelated formatting or refactors out of it.
4. **Run the checks locally** (below). CI runs the same ones.
5. **Open a pull request** against `main` and fill in the template. Link the issue
   (`Closes #123`). Add before/after screenshots for anything visual.
6. **Review:** the maintainer reviews every PR (CODEOWNERS). Push follow-up commits to the same
   branch and resolve every review thread.
7. **Merge:** when the checks are green and the review is approved, the maintainer
   squash-merges. Nobody else can merge, push to `main`, force-push or delete it.

### Commit messages

Short, imperative summary (≤ 72 characters), then a blank line and the *why* if it isn't
obvious. The PR is squash-merged, so its title becomes the commit on `main`.

## Local setup and checks

See the README's [Getting started](README.md#getting-started) for the full setup. For checks:

```sh
for p in angel-one archive ui ui/v2; do (cd $p && npm ci); done
git ls-files 'angel-one/*.js' 'archive/*.js' 'engine/*.js' 'ui/src/*.js' | xargs -n1 node --check
node --test ui/src/local_only.test.js
cd ui/v2 && npm run build
```

CI on every PR runs those, `npm audit` for every package, all migrations against an empty
Postgres, and a secret scan (gitleaks). All of them must pass.

`cd ui/v2 && npm run check` (svelte-check) currently reports type errors that predate the open
source release; fixing them is a good first contribution, and the check joins CI once it's clean.

### Code style

- Plain ES modules on Node 22+; no build step for the server, engine or scripts.
- Dashboard: Svelte 5 + TypeScript + Tailwind. Pure logic (calculations, formatting) goes in
  `ui/v2/src/lib/*.ts`, not in components.
- Follow `.editorconfig`-style basics: 2-space indent, LF, a final newline.
- A new dependency needs a reason in the PR description.

## Security

Never report security problems in public issues. See [SECURITY.md](SECURITY.md).

## Code of conduct

Be kind. See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## License

By contributing you agree that your contribution is licensed under the project's
[Apache License 2.0](LICENSE).
