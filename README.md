# Stashy 🐿️

Your personal tweet stash. Save tweets from X/Twitter, browse them beautifully.

## Features

- **Save tweets** via Chrome extension
- **Rich previews** — media, quote tweets, link cards
- **Search & filter** by text, author, or tags
- **Multiple views** — Twitter-style, Facebook-style, Substack-style

## Stack

- **Frontend**: Next.js 14, React, Tailwind CSS
- **Database**: Supabase (PostgreSQL)
- **Auth**: Clerk (optional)
- **Payments**: Stripe (optional)

## X Bookmarks Sync Semantics

- Stashy treats X bookmarks as an **import source**, not a live mirror.
- Sync only imports bookmarks that currently exist on X and are newer than the last checkpoint.
- If a bookmark is later removed on X, Stashy does **not** delete the previously imported row from Supabase.
- As a result, the total bookmarks stored in Stashy may be higher than the current bookmark count shown on X.
- Sync status counts describe how many bookmarks were fetched and processed during that import run; they are **not** the canonical total bookmark count for the account.

## Getting Started

```bash
npm install
npm run dev
```

Set your environment variables:

```
NEXT_PUBLIC_SUPABASE_URL=your-supabase-url
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_URL=your-supabase-url
SUPABASE_SERVICE_KEY=your-service-role-key
# or use the newer server-only key name instead:
SUPABASE_SECRET_KEY=your-secret-key
```

Open [http://localhost:3000](http://localhost:3000) to see your stash.

## Chrome Extension

Companion extension for saving tweets: [clerk-chrome-extension](https://github.com/0xmcc/clerk-chrome-extension) (branch: `feature/tweet-saver`)

---

Built with 🐿️ by the Stashy team
