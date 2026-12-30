# Daily review: implementation and testing

Daily review picks a year that has at least one saved event. It shows the year first, then reveals one event per click in the right panel. This document explains how it works and what was tested.

## What happens when you open it

1. You select **Daily review** in the left navigation.
2. The browser hides any events previously shown in the right panel and calculates the current date using your computer’s local date and time zone.
3. The browser asks the Rust server for that date’s review year.
4. The server returns the year already chosen for that date, or randomly chooses an eligible year and saves the choice in PostgreSQL.
5. The year appears in the review screen and the right panel. No event cards are shown yet.
6. The first click on **Reveal first event** requests events for that year and displays the first one. Each later click displays one additional event. Previously revealed events remain visible.

Events use the same order as the normal year view: known months and days come first, in date order; partial dates follow the ordering rules in the existing event API. When all events have been revealed, the button says **All events revealed** and is disabled.

The year is chosen **when the review is requested**, not by a background job at midnight. Opening the review again on the same local date shows the same year but resets the revealed cards. A random choice can happen to pick the same year on consecutive days.

## Where the code lives

| File | Responsibility |
| --- | --- |
| [index.html](../index.html) | Daily review navigation option, review screen and reveal button. |
| [style.css](../style.css) | Review card styling, consistent with the rest of Chronicle. |
| [app.js](../app.js) | Local date, screen transitions, reveal state, event requests and live-update handling. |
| [src/main.rs](../src/main.rs) | The `POST /api/daily-review` handler and the existing paginated event endpoint. |
| [migrations/0003_daily_review.sql](../migrations/0003_daily_review.sql) | Creates the table that stores each day’s chosen year. |

## Choosing and remembering a year

The browser sends a request such as:

```http
POST /api/daily-review
Content-Type: application/json

{"date":"2026-12-27"}
```

The server checks that the date has the expected format. It then uses a database transaction to:

1. Look for a saved choice for that date whose year still has events.
2. If there is no valid choice, build a list of distinct years from the `events` table and choose one at random.
3. Save that date and year in `daily_reviews`, then return the choice.

The response contains the date and the chosen year. If there are no events, `year` is `null`; the interface asks the user to add an event and disables the reveal button.

The table has one row per review date. Its primary key prevents two rows for the same date, and its foreign key points to an existing year. The insert uses PostgreSQL conflict handling so requests from multiple tabs arriving at the same time settle on the same valid choice. Adding a new eligible year later that day does not change an existing choice. If the chosen year loses its **last** event, the next review request selects another eligible year, or returns `null` if none remain.

The date comes from the browser, rather than from a fixed server time zone. A computer with an incorrect date, or a time-zone change, therefore changes which calendar date the app requests. The app checks for a new local day once a minute while the review is open and when the tab becomes visible again.

## How one-at-a-time reveal works

The right panel reuses Chronicle’s existing event cards and event details dialog. In review mode, the `events` array contains only cards the user has revealed.

When the reveal button is pressed:

1. The app requests a page from `GET /api/events?year=...` if its in-memory queue is empty. The first request happens only after the first reveal click.
2. The existing API returns **up to 50 events** and a continuation cursor if there are more. These events may be held in the browser’s temporary memory, but they are not all inserted into the page.
3. The app takes one event from the queue, adds it to the revealed list and redraws the right panel.
4. When the queue is exhausted and another cursor exists, a later click fetches the next page. Event images are requested for displayed cards using the existing lazy-loading behavior.

A busy flag disables repeated clicks while a request is in progress. Request and review counters help discard responses that arrive after the user has left the screen or the review has changed.

## Changes while the review is open

The server sends WebSocket messages when events change. For the review year, the browser refreshes the events that have **already been revealed** and clears its queue so it can fetch current data later. It does not reveal additional cards as a result of a refresh. If an event was deleted or moved to another year, it is removed from the revealed list.

If all events for the chosen year have been removed, the review asks the server for the day’s choice again; the server can choose another eligible year. Like other paginated views, changes to event dates or titles while paging can affect the order in which remaining events are encountered.

## Effect on existing data

The migration adds a separate `daily_reviews` table. It does not modify or delete existing event, year, connection or image records. Review selection adds or updates a **daily choice** in that new table. Revealing an event is a read operation and does not mark or edit the event in the database.

Existing event editing and deletion controls are still available after an event is revealed; using those controls intentionally changes the selected event as before. General backup instructions are in the [README](../README.md).

## How it was tested

The following checks were run during implementation. The integration test used a **separate temporary PostgreSQL cluster and test server**, not your Chronicle database. Its test records were created for that test.

### Database and API integration test

A Python script started a temporary PostgreSQL cluster and the Rust server, then made HTTP requests to the API. It checked:

- An empty event collection returns no review year.
- A saved year without an event is not selected.
- Twelve concurrent requests for the same date all receive the same eligible year.
- Adding an event to another year does not change the existing choice for that date.
- Removing the chosen year’s last event causes another eligible year to be selected.
- A request for a different date can create its own choice.

The test passed. The temporary script was created under `/tmp` for that run; it is not currently part of the repository’s automated test suite.

### Interface logic check

A JavaScript check ran under GJS using **mocked page elements and mocked server responses**. It checked that:

- Entering Daily review starts with an empty revealed-event list and makes no event-list request before the first reveal.
- The first and second clicks reveal one event each in the expected order.
- Refreshing revealed records does not expose another event.
- Revealing 52 test events crosses the 50-event page boundary without duplicates.
- The button is disabled after the final event, and the empty-collection state is handled.

This check passed. It exercises the JavaScript logic, but it is **not a full browser interaction test**. It does not prove the visual layout, clipboard behavior, real image rendering, screen-reader experience, midnight rollover, or WebSocket behavior across real browser tabs. The mock tests were also temporary and are not currently in the repository’s automated test suite.

The Rust server was compiled successfully. Chronicle was restarted after implementation so the additive migration could run. No load or performance benchmark was performed for this feature.
