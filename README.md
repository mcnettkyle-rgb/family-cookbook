# Family Cookbook

A recipe discovery app and printable recipe book for our family. One HTML file,
no server, no accounts, no sync — everything lives in one browser on one device.

## What it does

- **Discover** — search across every recipe source at once and filter by cuisine,
  dish type, diet, how long it takes, and how much effort it is. Results are ranked
  by what the people eating tonight actually like.
- **Surprise Me** — a random shortlist built from those same tastes, skipping
  anything already in the cookbook. Roll again for a fresh set.
- **Cookbook** — saved recipes with photos, ingredients, method, source link,
  ratings, a "cooked it" counter, and family notes.
- **Family** — a profile per person, no login. Thumbs up and down while browsing
  teaches each person's tastes; the Family tab shows what it has learned.
- **Recipe book** — turn saved recipes into a printable PDF (see below).

## Who's eating

Pick who's at the table and the ranking blends just those people's tastes.

Allergies and hard dietary rules work differently from preferences: they are the
**union** of everyone eating. If one person can't have nuts, nobody is shown a nut
dish, and no amount of thumbs-up can override it. Soft preferences — loved
ingredients, favourite cuisines, learned tastes — are blended and only affect
ranking.

## Making the recipe book

**Cookbook → Make recipe book.** Choose everything / favourites only / one person's
favourites, pick large photos, small photos or none, and group by course, cuisine or
A–Z. It builds a cover, a table of contents and one recipe per page, then opens a
preview. **Save as PDF** opens your browser's print dialog — choose "Save as PDF" as
the destination.

Photos are pulled live from the recipe sources, so stay online while it builds; the
app waits for every image before opening the preview. Each recipe keeps its source
URL as a clickable link in the PDF, printed underneath as text so it still works on
paper.

## Recipe sources

Configured in **Settings** (⚙). Keys are stored in this browser only and are never
part of the published page. They are also excluded from backups.

| Source | Key needed | What you get |
| --- | --- | --- |
| TheMealDB | none | Free and unlimited, but only 472 recipes — and no American, French or Indian at all |
| [Spoonacular](https://spoonacular.com/food-api) | free, no card | Real cook times and full instructions. 50 points/day, so results are cached and each recipe costs a point only once |
| [Edamam](https://developer.edamam.com) | free | ~2.3M recipes with real times, but no cooking steps — those link out to the original site |

**Test sources** in Settings checks each one and reports what came back.

### Time and effort

Spoonacular and Edamam publish cook times; TheMealDB doesn't, so the app estimates
one by reading the clock out of the instructions. Estimated times are shown with a
`~`. No source publishes a difficulty rating, so effort (1–5) is always derived from
ingredient count, step count, technique words and hands-on time. Long, hands-off
recipes like slow-cooker dishes count as slow, not hard.

## Saving recipes from the web

A browser won't let this page read another website, so grab the recipe from the page
you're already on:

1. **Add → 🥄 Grab Recipe**, drag the button onto your bookmarks bar (`Ctrl+Shift+B`).
2. On any recipe page — including cooked.wiki — click it. It copies the recipe.
3. Back here, paste into the box. It imports immediately.

Handles cooked.wiki, any site publishing recipe structured data, and falls back to
scraping the visible lists. You can also enter a recipe by hand.

## Backing up

**Settings → Backup** downloads everything as JSON — recipes, people and ratings.
Since there is no sync, this is the only copy: back it up somewhere safe. **Restore**
merges a backup back in, skipping duplicates.

## Running it

Open `index.html` in any browser. It's also published with GitHub Pages, but it's
built for one device — recipes and tastes stay in whichever browser saved them.

`cloudflare-worker.js` is optional and no longer required by the app. It's kept for
the link-fetching relay if that's ever wanted again.
