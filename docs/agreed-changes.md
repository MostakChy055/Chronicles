# Planned changes and design decisions

This document records the direction discussed before the Rust redesign. For the implemented behavior and remaining limitations, see [technical documentation](technical-documentation.md). Items below include both implemented work and future goals. The user has confirmed there is no personal data to migrate from the current SQLite database. Existing files should still not be deleted without a clear reason.

## Completed

- **Consistent reads:** `read_state()` now explicitly opens one SQLite read transaction for its SELECTs. All parts of the response therefore come from one snapshot. A temporary-database test verified that a concurrent commit did not mix old and new data. Database connections are explicitly closed after use.

## Agreed direction

### Save only what changed

- Replace full-collection writes with separate operations to create, edit and delete events and connections. A text edit must not resend unrelated events or images.
- Fetch only the data needed for the active screen, rather than loading the entire collection. Load additional years, event details and graph neighborhoods on demand.
- Use targeted WebSocket messages identifying what changed. Update or fetch the relevant visible data instead of refetching the whole collection after each change.
- Add conflict detection, such as record versions, so simultaneous edits cannot silently overwrite one another. Define how the UI reports and resolves a conflict.

**Reason:** the current full-snapshot design repeats work, transfers unrelated data, and permits stale changes to overwrite other edits.

### Images and lazy loading

- Store image files in a dedicated data directory, with references and metadata in the database. Send original file bytes separately from ordinary event changes; serve images when needed. There are no personal images to migrate from the existing database, according to the user.
- Load images only when needed, such as when their event cards are close to being displayed. Avoid loading event details or graph data before the user needs them, while allowing small amounts of anticipatory loading where justified by measurement.
- Plan safe upload, replacement and deletion, consistent file/database recovery, and backups that include both the database and image directory.

**Reason:** unchanged images should not be resent with event edits; loading on demand reduces initial transfer and memory usage. Base64 is lossless, but uses more space. Binary data in SQLite is a valid alternative; the directory approach reflects the preference expressed in the conversation.

### Interactive graph

- Replace the connections list as the primary relationship interface with an interactive graph: years as nodes, connections as edges, and multiple edges from a year to other years. Retain a timeline for chronological navigation.
- Support selecting a year to see its events and connected years, exploring the graph with pan and zoom, and creating or editing connections through the interface. Consider a focused neighborhood with expansion rather than loading a potentially large graph at once.
- Use existing products such as Obsidian's graph view as interaction references. Evaluate Cytoscape.js with a small prototype; it is a candidate, not a final selection. Check keyboard and touch access, appearance, graph editing and realistic performance before choosing.

**Reason:** a list does not satisfy the requested graph-like experience. An established graph library may provide useful rendering and interaction building blocks, but it must fit the actual UI.

### Database evolution and data safety

- Introduce ordered, versioned schema migrations. Preserve existing data and test future upgrades from previous versions using copies and verified backups. The current transition does not require migrating personal data. Do not assume `CREATE TABLE IF NOT EXISTS` upgrades a schema.
- Design the data model to allow future tags, event-level links, partial or BCE dates, multiple images and possibly multiple users. These are anticipated requirements, not finalized features or permission to invent their behavior.
- Prefer stable IDs, separate relationship/image tables where useful, explicit constraints, and additive migrations where practical. Define deletion behavior and data ownership before implementing those features.
- Preserve data across schema changes, but do not promise that unknown future changes will never require a data transformation. Migrations should map and validate old values, preserve originals when meaning is uncertain, and stop safely when conversion cannot be made confidently.

**Reason:** a versioned, tested evolution process protects real data better than trying to predict every future schema in advance.

### Database connections, concurrency and performance

- Evaluate a bounded connection pool or another reuse strategy by measuring connection and query costs on the intended workload. Do not share one SQLite connection concurrently across request threads without an explicitly safe ownership model. A pool alone does not create consistent read snapshots or remove SQLite's single-writer constraint.
- Replace the thread-per-request server with an asynchronous server architecture. The user prefers an approach other than wrapping SQLite operations in worker threads; evaluate PostgreSQL with an asynchronous network driver as an alternative. The choice of language and final stack remains open. Do not run blocking work on an event loop, and preserve transaction semantics when coordinating queries. Async runtimes and the database may still use threads or processes internally; the goal is to avoid a dedicated application thread per waiting request and SQLite thread-backed database access.
- Measure load and save times, memory, file sizes, concurrent edits and image handling with synthetic data in a separate test database. Set targets based on actual expected use before claiming a capacity or choosing PostgreSQL.

**Reason:** reuse and async can help specific workloads, but correctness, batching and smaller reads/writes must come first. SQLite is embedded; opening a connection is not the same as creating a network connection to a separate database server.

## Decisions still open

- Exact graph interactions, layout and library after a prototype and accessibility/performance checks.
- The final web framework and whether async is beneficial for the actual workload.
- Conflict-resolution experience, versioning granularity and handling of simultaneous edits.
- Image limits, thumbnail generation, file naming, backup procedure and cleanup/recovery rules.
- Semantics for tags, event links, deletion, historical dates, multiple images and possible sharing.
- Expected data sizes, user count and performance targets; whether to adopt PostgreSQL for the async redesign and the operational tradeoffs.

## Current transition

The user has confirmed they have not been using the application and there is no personal SQLite data to migrate. The existing SQLite database may contain example data; migration to PostgreSQL is not required for this transition. Future versions must nevertheless include migrations and backup/restore procedures to protect data created after the redesigned app is in use.
