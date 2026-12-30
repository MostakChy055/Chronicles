> **Historical assessment:** This document describes the previous Python/SQLite prototype, not the current Rust/PostgreSQL implementation. For the current architecture see [technical documentation](technical-documentation.md). Its broader recommendations on measurement and migrations remain relevant.

# Database scalability and future requirements

## Assessment

**The current application is not yet proven to scale as its data or requirements grow.** SQLite is a reasonable starting point for a local, single-user application, but the surrounding implementation currently reads and rewrites the entire collection on every save. We have not measured capacity, response times, memory use, or concurrent workloads. We therefore cannot promise a particular number of events or users that it can handle.

SQLite is the database engine; `chronicle.db` is its file. Scalability depends on both the engine and how the application uses it. Replacing SQLite with PostgreSQL alone would not fix a design that transfers and rewrites every record for a one-event edit.

The implementation has some foundations for safe local storage: separate tables, primary and foreign keys, and transactional writes. Those choices help maintain consistency, but **they do not guarantee performance, safe simultaneous editing, or effortless adaptation to future requirements**. This document distinguishes what exists today from proposed work.

## What exists today

| Component | Current behavior | Consequence |
| --- | --- | --- |
| SQLite database | Stores years, events, connections and metadata in a local file. | A server process or database service is not needed, and the file persists across restarts. |
| Schema | Separate `years`, `events` and `connections` tables; events and connections refer to years. | Relationships are explicit, but connections currently join years rather than individual events. |
| Read | `GET /api/state` reads all rows, including image data, and returns the whole collection. | Startup, WebSocket refreshes, response size and browser memory grow with the total collection. |
| Save | `PUT /api/state` deletes and reinserts all years, events and connections within one transaction. | Editing one event still transfers and rewrites the whole collection. |
| Images | Stored as data URL text inside event rows and included in state JSON. | Image bytes travel with each full read and write; base64 increases size by roughly one third before JSON overhead. |
| Live updates | A successful save notifies connected browsers; each fetches the full state. | More connected tabs can multiply read and transfer work after each change. |
| Schema setup | `CREATE TABLE IF NOT EXISTS` runs at startup. | It can create missing tables but does not upgrade existing tables when their structure changes. |

The API rejects a `PUT` request above **20 MiB**, measured against the complete encoded JSON request. This is an application limit, not a SQLite database-size limit. If a collection becomes too large to fit in a save request, even changing one event can fail. The maximum number of events before that happens depends heavily on image and text sizes; no meaningful event count has been established.

## What has been ensured, and what has not

The following measures exist in the current implementation:

- **Referential integrity:** SQLite foreign keys are enabled on each connection. An event or connection must refer to an existing year, and a connection cannot join a year to itself. IDs and years have primary-key constraints. The schema does not enforce all date or field validation; much of that is currently in the browser.
- **Atomic replacement:** A full collection replacement runs in a SQLite transaction. If an insert fails, the transaction rolls back rather than leaving only part of the replacement. A small isolated test previously checked persistence and rollback.
- **Write serialization within one server process:** A Python lock surrounds each write and its notification; SQLite also controls access to its file. This prevents those writes from executing concurrently in that process, but does not check whether a browser's data is stale.
- **Persistence:** Data is stored on disk, rather than solely in browser storage. The application does not perform automated backups or test restores.

These measures have **not** established a scalability limit. There has been no representative performance benchmark, multi-user load test, migration test suite, automated recovery test, or full browser test. The application also does not have a versioned migration system, optimistic concurrency control, or comprehensive server-side validation.

`read_state()` uses an explicit read transaction so its separate SELECTs share one consistent SQLite snapshot. A temporary-database test verified the result while another connection committed a change between SELECTs. This fixes mixed-version reads; it does not resolve conflicting writes.

## Where growth will cause pressure

### More events and years

Each full read sends every event and each save rewrites every event, even if the user changes only a title. Rendering also repeatedly filters the event collection for each year. As the data grows, database work, JSON encoding, data transfer and browser work all increase. We have not measured which becomes noticeable first.

The database has primary-key indexes for its IDs and years, but there are no explicit indexes for looking up events by year or connections by either endpoint. The current full-table read does not benefit much from those targeted indexes. If the API is changed to fetch events for one year or connections for one endpoint, indexes such as `events(year, month, day)` and indexes on each connection endpoint should be considered and evaluated against actual queries with `EXPLAIN QUERY PLAN`. Indexes speed some reads but add storage and write cost.

### More or larger images

Each image is converted into base64 data URL text, stored in the database and transferred with every complete collection. For example, 12 MiB of raw image bytes would require roughly 16 MiB of base64 text, before data URL prefixes, other fields and JSON overhead. This is an illustration, not a measured threshold. Multiple tabs fetching the same images add further transfer and memory use.

A future design could store image bytes as SQLite BLOBs or as separate managed files and serve each image on demand. BLOBs keep data in one database backup; files reduce database size but require backup, deletion and recovery procedures that keep files and records in sync. Either design should validate file size and type, define image lifecycle rules, and be tested with backups. Separate storage does not by itself solve all scalability issues.

### Simultaneous edits

WebSocket notifications inform pages that a save happened, but they do not merge edits or prevent stale writes. For example, two tabs can both read version A. Tab one adds an event and saves version B. Before it processes the notification, tab two saves a different change based on version A. Because the API replaces the collection, tab two's save can remove tab one's event. A write lock only orders those two saves; it cannot tell that the second payload is outdated.

Per-record operations would reduce the scope of overwrites, and a version number on each record or collection could detect conflicts. The server should update only when the submitted version matches the stored version and return a conflict response otherwise. The UI would then need to offer a reload or merge. This is proposed work, not current behavior.

### More users or devices

The current server binds to the local machine and has no user accounts, authorization or secure shared deployment. SQLite allows multiple readers but has one writer at a time. Its suitability for a future shared application depends on write frequency, latency targets, deployment and operational needs; neither SQLite nor PostgreSQL should be selected solely by an assumed user count.

If requirements grow to include concurrent users, hosted access, more demanding write workloads or server-side operations, PostgreSQL may be a better fit. Such a move also requires authentication, authorization, networking, backups, operations, schema migration, and an appropriate application/API design. It is not currently implemented or justified by benchmark data.

## Adapting the schema as requirements evolve

A database can evolve, but it needs an explicit process to preserve existing data. `CREATE TABLE IF NOT EXISTS` does not add a new column to an existing table or transform saved data. The current application has no schema-version tracking or upgrade scripts, so safe evolution has not yet been ensured.

A practical migration process would:

1. Record a schema version and keep ordered migration scripts in the repository.
2. Back up existing data before upgrading; test the backup can be restored.
3. Apply each needed migration in a transaction where supported, updating the recorded version only after success. If a SQLite change requires rebuilding a table, preserve its data, constraints and indexes and check foreign keys afterward.
4. Test upgrades from representative older database versions, including images, partial dates and connections; test failure and recovery paths as well as a new installation.
5. Decide how old and new app versions coexist during an upgrade. The current whole-state replacement is particularly risky: an older client could omit fields introduced by a newer schema, so compatibility and conflict rules must be designed before allowing mixed versions.

Examples of future requirements and likely changes:

| Possible requirement | Likely impact | Decision to make before implementation |
| --- | --- | --- |
| Tags or categories | New tables for tags and event–tag relationships, plus queries and indexes. | Can an event have multiple tags, and are tags shared? |
| Links between individual events | New or revised connection model referencing event IDs, with migration of existing year links. | Must year-to-year links remain supported, and what happens when an event is deleted? |
| BCE dates, uncertain dates or ranges | Date representation, ordering, validation and UI changes. | Define calendar, precision, sort order and how ranges or uncertainty are represented. |
| Multiple images per event | Separate image records and an image-serving path. | Decide storage, ordering, size limits and backup/deletion behavior. |
| Multiple users and sharing | Ownership, access control, conflict handling and potentially deployment/database changes. | Define who can read or edit each collection and the availability requirements. |

These are design examples, not changes already made. SQLite supports schema changes and additional tables, but no database can automatically predict future requirements or eliminate the need for migrations.

## Recommended sequence

1. **Define expected use and safety goals.** Estimate typical and maximum event counts, image sizes, number of active devices or users, acceptable loading and save times, and backup/recovery expectations. These determine what must be measured and when to change architecture.
2. **Protect correctness first.** Keep consistent read snapshots; add server-side validation and version checks; test concurrent edits and restore from backup. Replace the full-collection write with targeted create/update/delete operations so independent edits do not replace unrelated data.
3. **Add schema migrations.** Version the schema and test upgrades on copies of real-shaped data before changing the model. Document and test the backup/restore procedure.
4. **Reduce unnecessary data movement.** Fetch events by year with pagination if needed; load images separately. Add indexes based on measured queries and inspect their plans.
5. **Measure before choosing a larger deployment.** Benchmark realistic data and concurrent operations against agreed targets. Consider PostgreSQL if the measured workload or required deployment makes a managed database server worthwhile; retain SQLite if it satisfies the actual goals.

## How scalability should be verified

Use a **temporary database and synthetic data**, not the user's `chronicle.db`. Specify representative event counts, year distributions, text lengths, image counts and image sizes; test both ordinary usage and a realistic high-end case. Document the machine, disk, Python and SQLite versions, configuration and dataset for repeatability.

Measure initial load, a year view, a single-event save, response bytes, database size, browser/server memory, and latency percentiles under a defined number of connected clients. Exercise concurrent edits, WebSocket reconnects, failed saves, restart and backup restoration. Verify correct data and conflict behavior as well as speed. Compare results to agreed targets and repeat after each relevant architectural change. No such benchmark results or capacity guarantees exist for the current implementation.
