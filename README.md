# Family Cookbook

A private recipe book for our family. One HTML file, no server, no accounts.
Recipes are stored in each browser's local storage — nothing is uploaded anywhere.

## What it does

- **Cookbook** — saved recipes with photo, ingredients, steps, source link, tags, ratings,
  a "cooked it" counter and family notes. Search, sort, filter, print.
- **Weekly Picks** — 10 new ideas every week, pulled from [TheMealDB](https://www.themealdb.com)
  and filtered against our preferences. Save the good ones, dismiss the rest.
- **Add Recipe** — grab one from any website, fetch a link, or type it in by hand.
- **Preferences** — cuisines, dish types, dietary rules, ingredients to avoid or favour,
  how adventurous to be, and how long before a suggestion may repeat.

Use **Backup** / **Restore** to move recipes between devices or share them with family —
each browser keeps its own copy, so they don't sync on their own.

## Saving recipes from the web

### 🥄 Grab Recipe (works everywhere)

A browser won't let one page read another website, so the reliable way is to grab the recipe
from the page you're already on.

1. Open **Add Recipe** and show your bookmarks bar (`Ctrl+Shift+B`).
2. Drag the **🥄 Grab Recipe** button onto the bookmarks bar.
3. On any recipe page — including cooked.wiki — click it. It copies the recipe.
4. Back in the cookbook, paste into the box (`Ctrl+V`). It imports immediately.

Handles cooked.wiki pages, any site publishing recipe structured data, and falls back to
scraping the visible lists.

### Fetch a link

Paste a URL and let the app fetch it. Convenient, but most sites refuse to be read by another
page, so it falls back to public relays that are often slow or rate-limited. Set up your own
relay below to make this dependable.

## Optional: your own fetch relay

`cloudflare-worker.js` is a small Cloudflare Worker that fetches a page server-side and returns
it with the headers a browser needs. Free tier, no card, 100k requests/day.

1. Sign in at [dash.cloudflare.com](https://dash.cloudflare.com) → **Workers & Pages** → **Create**.
2. Start from the Hello World template and **Deploy** it.
3. **Edit code**, paste in everything from `cloudflare-worker.js`, and **Deploy** again.
4. Copy the `https://<name>.<subdomain>.workers.dev` address.
5. In the cookbook: **Preferences → Recipe fetch relay**, paste it, click **Test it**.

## Running it

Open `index.html` in any browser — that's it. It's also published with GitHub Pages so it can
be opened on phones and tablets.

Note that the published page is public, but recipes never are: they live only in the browser
that saved them, never in this repository.
