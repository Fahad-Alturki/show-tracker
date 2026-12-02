# Show Tracker

A small app for keeping track of the TV shows you follow. Add a show, tick off episodes as you watch them, and see what is ready to watch and what airs next. It runs in the browser, installs like an app, and needs no build step. It is free. Anyone can open it and use it on their own device without an account; accounts are invite-only.

Live: https://fahad-alturki.github.io/show-tracker/

## Features

- Follow shows, with posters.
- Home shows what is ready to watch, then what is coming up.
- New-episode alerts, where the browser allows them.
- Optional invite-only accounts: sign in and your list syncs across devices on its own: when the app opens, when you switch back to it, about once a minute while it is on screen, and a second after each change. Signed out, it works as a device-only app.
- Works offline.

## How it works

A static PWA served by GitHub Pages. Episode data and posters come from the TVmaze API. Accounts and sync use Supabase Auth plus one row-level-secured table, `profiles`, with one row per user. Data model: `{shows: {id: ±time}, watched: {episodeId: ±time}}`, where a positive time means added or watched, a negative one removed or unwatched, and a merge keeps the newer entry for each id.

## One-time Supabase setup

Skip this and the app still works, device-only.

1. Create a free project at supabase.com.
2. SQL Editor: run `supabase/schema.sql`.
3. Authentication → Sign In / Providers: turn off "Allow new users to sign up" and "Confirm email", make sure anonymous sign-ins are off, and set the minimum password length to 12. Dashboard labels can move between Supabase versions; look for the same setting by name.
4. Authentication → Users → Add user, with Auto Confirm, for each person. Each starting password must be at least 12 characters.
5. Open Project Settings → API Keys and copy the Project URL and the publishable key (`sb_publishable_...`; never the secret key). Put them in `config.js` as `supabaseUrl` and `supabaseKey`, and add the project's origin (`https://<project>.supabase.co`) to `connect-src` in the CSP meta tag in `index.html`.

Inviting someone later is step 4, then send them the site link and their starting password (at least 12 characters). They can change it under Account. To remove someone, delete their row under Authentication → Users; their synced list goes with them.

## Security notes

- The publishable key is public by design. Row-level security is what protects the data: a signed-in user can reach only their own row, and signed-out requests get nothing.
- Never put the secret (service) key in the repo.
- The CSP is a meta tag (GitHub Pages cannot set headers). It allows scripts only from this site, no inline scripts, and connections only to TVmaze and your Supabase project.
- No third-party scripts. Fonts are self-hosted.
- Supabase stores passwords as one-way hashes.
- Turn on MFA (two-factor sign-in) for the GitHub and Supabase accounts.
- Never enable GitHub Pages on another repo of this account: all project sites share the fahad-alturki.github.io origin and could read the sign-in token. Move to a custom domain first if you need another site.

## Free plan

Supabase pauses a free project after about a week with little use. It sends a warning email first. A paused project can be resumed from the dashboard, and Supabase keeps paused projects restorable for a limited time (see their docs), so resume it before that runs out. Meanwhile the app keeps working on the device and catches up later.

## Local development

From the repo folder:

    python -m http.server 8080

Open http://127.0.0.1:8080/. To run the data-layer checks:

    node test.mjs

It prints `ok` when they pass.

Sync is checked against a local stand-in for Supabase: `node _dev/sync-check.mjs` prints `ok`, and `node _dev/mock-supabase.mjs` serves the app with working sign-in at http://127.0.0.1:8787/ and prints two test logins (new passwords on every start).

## Files

- `index.html`: the page, styles and CSP.
- `app.js`: the interface.
- `core.js`: data layer shared by the page and the service worker.
- `sync.js`: Supabase sign-in and sync over plain `fetch`.
- `config.js`: Supabase project URL and publishable key.
- `sw.js`: service worker: offline shell, background episode checks, notification clicks.
- `privacy.html`: the privacy page.
- `manifest.webmanifest`, `icon-*.png`, `apple-touch-icon.png`: install metadata and icons.
- `fonts/`: self-hosted Barlow Condensed and Inter.
- `supabase/schema.sql`: the table, its row-level security and its trigger.
- `test.mjs`: data-layer and service-worker checks.
- `_dev/`: the local Supabase stand-in and the sync checks (not published: GitHub Pages skips `_` folders).

Episode data and posters: TVmaze (CC BY-SA). See the [privacy page](https://fahad-alturki.github.io/show-tracker/privacy.html).
