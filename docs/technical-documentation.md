# Chronicle technical documentation

Chronicle is a local history timeline with a graph of connections between years. The original requirements are in [req.md](req.md). For setup and backups, see the [README](../README.md).

## Architecture

```text
Browser: HTML/CSS/JavaScript + Cytoscape.js
        │ HTTP requests and WebSocket notifications
        ▼
Rust server: Axum + Tokio, SQLx connection pool
        ├── PostgreSQL: years, events, connections, image metadata
        └── data/images/: original image files
```

The Rust application uses asynchronous HTTP, WebSockets, and PostgreSQL access. It has a pool of up to ten PostgreSQL connections. Tokio may use threads internally, including for filesystem operations; it does not create a dedicated application thread for every waiting request. The server is bound to localhost and is intended for a single local user. It does not implement accounts or public-service authentication.

`index.html`, `style.css` and `app.js` implement the browser interface. `src/main.rs` contains API handlers and database access. `migrations/` contains versioned SQLx migrations applied at server startup. Cytoscape.js is vendored in `vendor/` with its license, so graph rendering does not require a CDN. The CSS requests Google Fonts and has local fallback fonts.

## Data and requests

Years, events, connections and image metadata live in separate PostgreSQL tables. Each year has an optional description and a version for detecting conflicting edits. Events and connections have UUIDs and version numbers; foreign keys enforce their year references. Each connection links two distinct years. Images have a separate UUID and generated filename, and their original bytes are kept outside PostgreSQL in the configured image directory. The first migration creates indexes for events by year/date and connections by endpoint.

The browser loads a page of up to 20 years and the collection counts at startup. The timeline supports earlier/later pages and a jump to nearby years; graph and connection forms search saved years as needed. Events load for the selected year in pages of 50. The graph loads up to 50 connections for the selected year and can fetch more or expand another year. Events and images are not included in graph requests. Event images use browser lazy loading when their cards are near the viewport.

- `GET /api/years` returns a page and navigation flags; `after`, `before`, and `around` select a position, and `search` finds a numeric prefix. `POST /api/years` adds a year.
- `GET /api/years/{year}` returns a year’s description, version and total event count. `PATCH /api/years/{year}` saves a description using the last-seen version; a stale edit returns HTTP 409.
- `GET /api/stats`: collection counts.
- `POST /api/daily-review`: choose or retrieve the day’s review year using the browser’s local calendar date. The choice is stored in the additive `daily_reviews` table and only years with events are eligible. If the chosen year loses its final event, the next request selects another eligible year.
- `GET /api/events?year=1945`: fetch the first event page for a year; pass the returned `next_cursor` as JSON in the `after` query parameter for the next page. `GET /api/events/{id}` fetches one event.
- `POST /api/events`, `PATCH /api/events/{id}`, `DELETE /api/events/{id}?version=N`: create, edit, or delete one event.
- `GET /api/graph?year=1945`: retrieve a page of connections adjacent to a year; pass its `next_cursor` as `after` to continue.
- `POST /api/connections`, `PATCH /api/connections/{id}`, `DELETE /api/connections/{id}?version=N`: modify one connection.
- `POST /api/events/{id}/image?version=N`: upload one JPEG, PNG, GIF, or WebP file, at most 10 MiB, using multipart form data. `DELETE` on the same path removes it. `GET /api/images/{id}` returns the image bytes.
- `/api/updates`: WebSocket notifications with a change type and identifier. Open views refresh their relevant year or graph. On reconnect or missed messages, the active view reloads. These notifications do not contain image bytes.

Edits and deletes include the record version last read by the user. The server only updates a row if the version matches, and returns HTTP 409 if it has changed or was deleted. The user must reopen a conflicting edit; there is no automatic merge. Uploading or removing an image also changes its event's version. Creating an event in a new year inserts the year and event in the same database transaction.

Image upload is a separate request after saving an event. If upload fails, the event remains saved and the UI reports that the image failed. During upload, a new file is written before its reference is committed; on a failed transaction the server attempts to remove the file. Replaced or deleted files are removed after commit. Filesystem and PostgreSQL changes cannot be one atomic transaction, so a crash or file-removal error can leave orphan files; cleanup and recovery tooling are not yet provided. A backup must include both database and image directory.

## Year descriptions and comparison

The selected-year panel shows the total number of saved events and an Edit action for the optional description. Editing opens a dialog; the server saves only that year’s description and uses a version check to avoid silently overwriting another edit. A conflict leaves the user’s draft in the dialog. Migration `0004_year_descriptions.sql` adds the fields with defaults; it does not remove existing year, event, connection, image or review data.

The Compare years action opens a separate dialog with two columns and leaves the timeline layout unchanged. It initially suggests the year ten years earlier, if that number is valid; users can search for another saved year. Each column fetches that year’s description, event count and its own pages of events. Choosing an event opens its existing details dialog. A missing year is reported in its column. On narrow screens, the columns stack vertically.

## Daily review

For the implementation and test details, see [Daily review](daily-review.md).

The Daily review view selects one random year with saved events for the browser’s local calendar day. The server stores the choice so reopening the view or using another tab on the same local day keeps the same year. Consecutive days can select the same year by chance. When there are no events, the view explains how to start.

Events start hidden. Each press of the reveal button displays one more event in the right panel in the same date order as the normal year view. Event pages are requested only when needed. Reopening the review resets the revealed cards but keeps the same year for that day. Live updates refresh already revealed cards without revealing additional ones. The view checks for a new local day while open and when the browser tab becomes visible.

## Graph interaction

The connections screen renders years and lines in Cytoscape.js. Select a node to show that year's events, expand it to fetch its immediate neighbors, and select a line to edit or delete that connection. The year and connection selectors offer an alternative to directly selecting graph elements. The timeline remains available for chronological browsing. Graph data is loaded on demand; there is no full graph search or persisted node layout yet.

## Validation and limitations

The server validates years, dates, title length and accepted image signatures. It uses generated UUID filenames rather than user-supplied paths. Browser forms provide additional validation. The app has no user authentication and is not intended to be exposed publicly; local origin checks are not a complete multi-user security design.

The timeline uses keyset pagination, and year-search suggestions are limited to 20 matches. Counts are queried separately and refreshed after relevant changes. Event and graph pagination use continuation cursors; edits that change an event’s sort position while paging can still change which records appear. A newly selected neighborhood is fetched on demand. Graph layout and keyboard/screen-reader accessibility need further testing. WebSocket updates target event years or the active graph but some event updates refresh the selected year because a moved event can affect more than one year. Reconnect refreshes the active views.

Future schema changes require new migrations; migrations must preserve data and be tested on copies and backups. Tags, BCE dates, event-to-event links, multiple images and multi-user sharing are not implemented. No performance or capacity guarantees have been established.
