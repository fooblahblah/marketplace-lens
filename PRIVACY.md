# Privacy Policy — Marketplace Lens

_Last updated: 2026-12-22_

Marketplace Lens is a browser extension that filters Facebook Marketplace
listings locally in your browser. This policy explains exactly what it does and
does not do with data.

## What we collect and send to the developer

**Nothing.** Marketplace Lens has no backend server and no analytics. The
developer never receives your settings, your browsing, your location, or any
other data.

## What is stored, and where

Your filter preferences — including your chosen center location (a ZIP code or
"City, ST" you type) and its resolved coordinates — are saved using the
browser's `chrome.storage.sync` API. This data lives in your own browser and,
if you have Chrome/Brave sync enabled, in your own Google account. It is never
transmitted to the developer.

To keep hidden listings hidden between visits, the extension also keeps two
lists in `chrome.storage.local` (this browser only, never synced): the
Marketplace listing IDs and titles of listings you dismiss with the × button,
and the IDs of listings your filters rejected. You can clear either list from
the settings panel at any time.

For My picks (below), the same storage also keeps the shape of Facebook's
search request as last seen on a search page of yours (its query ID and
options, which include the search area Facebook used; no login tokens), and
the time you last opened My picks.

## Network requests the extension makes

To enforce a strict mile radius, the extension converts place names into
coordinates ("geocoding"). For this, and only this, it sends limited text to
two free, no-account third-party services:

- **Open-Meteo Geocoding API** (`geocoding-api.open-meteo.com`) — receives the
  city/state text of listings and of your chosen center.
- **Zippopotam.us** (`api.zippopotam.us`) — receives a US ZIP code when you set
  your center as a ZIP.

These requests contain only place names or ZIP codes. They do **not** include
your identity, your Facebook account, your browsing history, or any listing
details beyond the location string. Results are cached locally to minimize
requests. Use of these services is subject to their own privacy policies.

**My picks.** On Marketplace's home page, when you open My picks, click
Check again or scroll to the end of it, the extension sends Facebook's own search request from the page
for each line of "What I'm looking for" (at most 8), built like the one the page sends
when you type into Marketplace's search box: to facebook.com, with your
Facebook session. Nothing is sent anywhere else, nothing is sent on a timer or in the
background, and your session's tokens are never stored or passed on.

The extension also reads and modifies the content of Facebook Marketplace pages
you visit (to hide listings and to set Facebook's own filter URL parameters).
This processing happens entirely in your browser; nothing from those pages is
sent to the developer.

## Optional image filter

If you turn on the image filter, the extension scores listing thumbnails on
**your own computer**, with an image model running in your browser on your
graphics chip. To do that it:

- loads each listing's thumbnail from Facebook's image servers
  (`*.fbcdn.net`), the same pictures the Marketplace page itself shows;
- downloads the image model once from **Hugging Face** (`huggingface.co`,
  372 MB, plus 283 MB the first time a description you type, or reading
  listing titles, needs the text model). These
  are plain file downloads; nothing about you or your browsing is sent.

The photos, their scores, the listings you dismiss with × (used as examples)
and your descriptions stay in this browser (IndexedDB and
`chrome.storage.local`). Nothing goes to the developer or any other third
party.

## What we do NOT do

- No selling or sharing of personal data.
- No advertising or ad injection.
- No tracking or fingerprinting.
- No collection of facial images or personal identifiers. (The optional image
  filter processes listing thumbnails only on your own computer.)
- No remotely-hosted code.

## Permissions

- **Access to facebook.com** — to read, hide, and re-query Marketplace listings.
- **Access to Facebook's image servers (fbcdn.net)** — so the image filter can
  load listing thumbnails.
- **Offscreen document** — to run the image filter's model in the background.
- **Access to the geocoding services above** — for distance filtering.
- **Storage** — to save your filter preferences.
- **Clipboard (write)** — for the "Copy debug report" button (Debug mode only).

## Contact

Questions or concerns: open an issue at
`https://github.com/realbcole/marketplace-lens/issues`.

## Changes

Material changes to this policy will be reflected here with an updated date.
