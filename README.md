# Springdale police dispatch map

An interactive map of calls from the Springdale (Arkansas) Police Department's public
[dispatch log](https://www.springdalear.gov/o/spd/page/dispatch-logs/), with Census
demographics by neighborhood.

- **Hover** a dot for the call number, date and type. **Click** it to list every call at that spot.
- **Search** by call number, street or dispatch type.
- **Filter** by category, dispatch type, date range, hour of day, day of week and location accuracy.
- **Show calls as** colored dots, a heatmap, or hotspot circles sized by call count.
- **Neighborhood demographics**: shade census tracts by race and ethnicity, income, poverty,
  renters, foreign-born share, age or density (US Census ACS 5-year estimates).

## How the data works

The city's page embeds a table that loads
`https://ww2.springdalear.gov/kiosks/pd/dispatch_logs.txt`, a JSON file holding only about the
last 24 hours of calls. History therefore only exists from the day collection starts.

`scripts/ingest.mjs` (run every 3 hours by GitHub Actions) downloads that feed, adds new calls to
`data/calls.json`, and geocodes new locations:

| Location in the log | How it is placed |
| --- | --- |
| `1300 Block W SUNSET AVE A` | US Census geocoder, then OpenStreetMap Nominatim |
| `W EMMA AVE/N SHILOH ST` | Where the two streets cross in OpenStreetMap street data (Overpass) |

Results are cached in `data/geocache.json`, so each location is looked up once. Each call keeps a
`prec` field (`block`, `intersection`, `approx`, `street`) that the map can filter on. To fix a bad
point, edit its entry in `data/geocache.json` and the next run applies it.

`scripts/demographics.mjs` builds `data/tracts.geojson` from the Census Bureau's ACS 5-year
estimates as published in Esri's public Living Atlas layers (no API key needed).

## Running it

```sh
node scripts/ingest.mjs          # pull new calls (Node 18+)
node scripts/demographics.mjs    # refresh census tracts
npx serve .                      # or any static server, then open http://localhost:3000
```

## Hosting

The site is static: enable GitHub Pages for this repository (Settings, Pages, deploy from the
`main` branch, root folder). The workflow in `.github/workflows/update.yml` commits new data, and
Pages republishes automatically.

## Caveats

Dispatch logs record calls for service, not crimes or arrests. Locations are block-level or
intersections and are approximate. ACS figures are survey estimates with margins of error.
