**The “surrounding implementation” means the application code around SQLite:** the JavaScript in your browser and the Python server that reads and writes the database.

Right now, when you edit one event, the app sends **all** your years, events, connections, and images to the server. The server then deletes the existing records and inserts the submitted collection again, all within one transaction.

For example, if you have 1,000 events and edit one title, the app sends and rewrites all 1,000 events. A more efficient design would send and update only the event you changed.

### How we could measure performance

We could create a **separate test database** with generated events and images, leaving your real data untouched. Then we could test increasingly large collections—for example, 100, 1,000, and 10,000 events—and measure:

- **Capacity:** How much data the app can save before it hits a limit or becomes too slow. Today, a complete save request cannot exceed 20 MiB.
- **Response time:** How long it takes to load the app, open a year, and save an event.
- **Memory use:** How much RAM the browser and server use while loading and editing.
- **Concurrent workload:** What happens when several browser tabs read and save at the same time, including whether any changes are lost.

We’d first need to agree on what counts as “too slow” and what sizes and usage patterns reflect how you intend to use the app.

### SQLite versus the `.db` file

Think of **SQLite as the tool that manages the data**, and **`chronicle.db` as the file containing the data**.

When the Python server asks SQLite to save an event, SQLite updates the file. When the server asks for events, SQLite reads the file and returns the results. The file remains on disk after the app closes; SQLite is the software used to access it.

### Why both the engine and application code matter

The engine determines what database operations are available and how they are carried out. The application decides **which operations to request**.

For example, SQLite can update a single event. But our current application asks it to replace the entire collection instead. Even a powerful database would do unnecessary work if the application kept making that request.

So, to improve scalability, we should first change the app to fetch and update only the data it needs, then measure whether SQLite meets the expected workload.



Yes. **Unchanged data gets sent too.** The browser holds a copy of the collection it fetched from the database. When you change an event, it updates that copy and sends the entire collection back—including unchanged events, connections, and images. The server then replaces the database records inside a transaction.

That was a simple first implementation, but it’s inefficient and can cause one tab’s changes to overwrite another’s. I wouldn’t recommend keeping it.

I suggest changing the API so each action sends only what changed:

- **Create an event:** send the new event to `POST /api/events`.
- **Edit an event:** send the edited fields to `PATCH /api/events/{id}`.
- **Delete an event:** send its ID to `DELETE /api/events/{id}`.
- **Create or delete a connection:** use separate connection endpoints.

The server would insert, update, or delete the relevant row instead of replacing the collection. We should also add a version number to events so the server can detect conflicting edits from two tabs.

### Images

Currently, the browser converts an image into text called a **base64 data URL**. The server stores that text in the `image` column of the event’s row. It is sent again with every full collection save, even when the image hasn’t changed.

I suggest storing images separately from the event’s ordinary fields and loading them only when needed. An event update that changes only the title or notes would then leave the image untouched. We can keep image bytes in SQLite initially, while providing separate endpoints to upload, retrieve, replace, or delete them.

### Connections between years

Currently, each connection is a separate row in the `connections` table, containing an ID, a starting year, an ending year, and an optional note. So if year A connects to both B and C, there are two rows:

| Connection | From | To |
| --- | --- | --- |
| 1 | A | B |
| 2 | A | C |

That structure already supports multiple connections per year. The current UI shows them as a list in the selected year’s detail panel and on the connections page. It does **not** yet show an interactive graph.

I’d keep the separate-row model for year-to-year connections: it allows each connection to have its own note and be added or deleted independently. For the UI, I’d show all connected years in the detail panel and add a graph view where A appears as a node with lines to B and C.

I don’t think the **current overall approach** is the best course of action: the relationship table is a reasonable foundation, but full-collection saves, images embedded in every request, and the lack of a graph view need improvement.



## Interaction 3:
You’re right to call this out. The current implementation does not match the interactive graph you requested, and sending the entire collection on each save is unnecessary. I would change both.

### Performance of separate endpoints

Separate endpoints let the app send and update only the affected record. For example, changing an event’s title would send its ID, new title, and version—not every event and image.

The main risks and my suggestions are:

- **Too many requests:** Fetching each event separately could make opening a year slow. Fetch a year’s event summaries in one request; load further details when opened.
- **Slow database searches:** As records grow, finding events for a year or connections for a node can take longer. Add indexes for those lookups and measure their effect.
- **Conflicting edits:** Two tabs could edit the same event. Give each event a version and reject an update based on an outdated version, so the user can resolve the conflict.
- **WebSocket updates fetching everything again:** Currently, a notification causes the browser to reload the whole collection. Instead, the notification should identify what changed; open views can fetch just that record or affected portion.
- **A large graph becoming crowded or slow:** Initially load a limited graph around the selected year, then fetch more connections as the user expands it. Measure performance before deciding whether a full graph needs further optimization.

### Base64 and image quality

An image file is a sequence of bytes. Base64 represents those same bytes using text characters. Converting an image to base64 and decoding it back **does not reduce its quality**. It does make the representation roughly one-third larger, and conversion takes processing time and memory.

I used it because it made it easy to put the image inside the same JSON request and database row as the event. That simplified the initial code, but it was a poor fit for the current full-collection save: unchanged images are repeatedly converted into larger payloads and transferred. The image is encoded when selected, not re-encoded from the original file on every save, but its encoded text is still resent.

### Storing images as files

Your directory approach makes sense for this local application. I’d use a dedicated directory such as `data/images/` and store an image ID or relative path in SQLite.

The flow would be:

1. **Upload:** When you select an image, the browser sends the original file bytes to an image-upload endpoint. The server saves the file in the image directory and records its reference in the database.
2. **Display:** When an event card needs the image, the browser requests it from an image endpoint, and the server returns the file bytes. The browser displays them directly; no base64 conversion is needed.
3. **Edit:** Changing an event’s text sends no image. The image is uploaded again only if you replace it.
4. **Delete:** The app removes the database reference and, when appropriate, the corresponding file.

The server should generate file names rather than trusting uploaded paths, and backups must include **both the database and the image directory**. The database stores the reference; the file contains the actual image.

For lazy loading, I’d avoid requesting event cards until their year is selected, and request their images only when the cards are about to appear on screen. The browser supports this with `loading="lazy"`; it may start loading shortly *before* an image enters view to reduce visible delay. [MDN: lazy loading](https://developer.mozilla.org/en-US/docs/Web/Performance/Guides/Lazy_loading)

One tradeoff is unavoidable: an image not loaded in advance may take a moment to appear when first needed. Local files should generally be quick, but actual time depends on file size and the machine. We can measure it, use a loading placeholder, and consider thumbnails if original images are large.

### The graph you wanted

I misunderstood your requirement: a list of connections is not the interactive graph you asked for.

A useful reference is [Obsidian’s graph view](https://obsidian.md/help/Plugins/Graph%2Bview): linked items appear as nodes and lines, and users can interact with a node to explore its connections.

For Chronicle, I’d adapt that idea to history:

- Each **year is a node**; each connection is a line between years.
- Selecting a year reveals its events and highlights its connections.
- Users can pan and zoom, expand connected years, and create or edit connections from the graph.
- The timeline remains available for chronological navigation, while the graph shows relationships.

For example, A connected to B and C would show three nodes with two lines. Selecting either line could show the explanation for that relationship.

### Is the current stack the best choice?

Not as it stands. It was chosen for a small, dependency-free local prototype, and I should not have treated it as a finished choice for your graph requirement.

- **SQLite:** Still a reasonable choice for a local app. The bigger immediate problems are the full-collection API and missing migrations, not an established SQLite capacity limit.
- **Python server:** Can serve local data and image files, but the current hand-built API and WebSocket implementation need more work. A maintained web framework would make the growing API easier to develop and test.
- **Plain JavaScript and CSS:** Can build the interface, but the current app has no graph engine. I’d evaluate **Cytoscape.js** for the interactive graph; it is designed for visualizing and interacting with nodes and edges. We should test it with realistic data before making performance promises. [Cytoscape.js](https://js.cytoscape.org/)

My recommendation is to keep SQLite for now, redesign the API and image storage, and introduce a graph library. We can revisit PostgreSQL if measured usage or requirements—such as a hosted, multi-user service—justify it. These are recommendations; the current app has not yet been changed to implement them.
### 1. What is the notification?

A **notification** is a small message the server sends through an open WebSocket connection. In this app, it currently says only:

```json
{"type": "state-changed"}
```

It means: “Something was saved.” It does **not** say what changed, and it is not a popup shown to you.

Right now, every open Chronicle tab that receives this message asks the server for the **entire collection again**. It does this because the message doesn’t identify the changed item. This happens in the background; the browser does not reload the entire webpage.

A more specific notification could say:

```json
{"type": "event-updated", "id": "event-123", "year": 1945}
```

A tab could then update that event or fetch just that event if it needs it. The saving tab already has the updated event, so it needn’t fetch it again just because it received the notification.

### 2. What is a view?

A **view** is a part of the interface that presents data to you. It doesn’t necessarily mean a separate webpage.

In Chronicle, examples are:

- The **timeline view**, showing years.
- The **year detail panel**, showing events for the selected year.
- The proposed **graph view**, showing years and their connections as nodes and lines.

For example, if an event in 1945 changes while you’re looking at the 1945 detail panel, that panel needs updating. If you’re looking at a different year, the app may not need to fetch that event immediately.

### 3. How are images usually handled?

There is no single rule used by every application. Common choices are:

- **Image files:** Store the original bytes in a directory or object-storage service, and store a reference in the database.
- **Database binary storage:** Store the original bytes in a binary column, often called a BLOB.
- **Base64 text:** Embed the image bytes as text, often in JSON or a data URL. Data URLs are a supported web format. [MDN: data URLs](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Schemes/data)

You’re right: **once we stop sending the full collection, the worst problem with our current base64 approach goes away.** Base64 also doesn’t reduce image quality. I was too categorical in calling the conversion itself a poor choice.

The remaining tradeoffs are that base64 takes roughly one-third more space than the original bytes, and the browser and server need to encode and decode it. Whether that matters for your collection should be measured; I haven’t measured it.

For this app, I still lean toward your **image directory** suggestion because it stores the original files directly and lets the browser fetch each image separately when needed. But storing binary images in SQLite is also reasonable: it keeps images and records together in one database backup. Both choices support lazy loading.

One practical difference:

- **Directory:** Back up the database *and* image directory together.
- **SQLite binary storage:** Images are included in the database backup.

We have discussed changing the full-collection API, but **that change has not yet been implemented**.

### 4. Why consider Cytoscape.js?

Cytoscape.js is built specifically for **networks of nodes and connections**, which matches years and their relationships. It provides several things we would otherwise have to build ourselves:

- A way to represent **nodes and edges** in JavaScript.
- Drawing nodes and the lines between them.
- **Pan, zoom, and drag** interactions.
- Events for selecting or interacting with graph elements.
- Layouts that calculate where nodes appear, plus the option to provide positions ourselves.
- Styling for nodes, lines, and labels. [Cytoscape.js documentation](https://js.cytoscape.org/)

For Chronicle, that means we can focus on behavior such as “select 1945, highlight its connected years, and open its events,” instead of first building the graph drawing and interaction machinery.

It is a **candidate**, not a proven best choice. We still need to check whether its appearance, touch and keyboard accessibility, connection-creation interaction, and performance fit your requirements. It also won’t automatically give us the exact UI you want—we would build that using the library.
You were right about the inconsistent read. I’ve fixed it: `read_state()` now reads all four tables within one database transaction, so the response comes from one consistent snapshot. I tested it by committing a change from another connection midway through the read.

I also created [planned changes](docs/agreed-changes.md), recording what we’ve agreed to, why, and what still needs a design decision. The larger API, image-storage, and graph changes are **not implemented yet**.

### 1. How Cytoscape.js works

Cytoscape.js holds a graph model in JavaScript: a collection of **nodes** and **edges**. For our app, nodes would represent years, and edges would represent connections.

We would provide data roughly like this:

```js
[
  { data: { id: "1944", label: "1944" } },
  { data: { id: "1945", label: "1945" } },
  { data: { id: "link-1", source: "1944", target: "1945" } }
]
```

Then the library:

1. Runs a **layout algorithm** to assign positions to the nodes. Different layouts use different algorithms; we can also supply positions ourselves.
2. Draws the nodes, lines, and labels using the browser’s **Canvas API**.
3. Tracks interactions such as dragging and clicking, determines which graph element was affected, and sends events to our JavaScript.
4. Redraws the graph as positions, zoom, or data change. [Cytoscape.js layouts](https://js.cytoscape.org/), [renderer explanation](https://blog.js.cytoscape.org/2025/01/13/webgl-preview/)

For example, when you click the 1945 node, our code would receive the node’s ID and request 1945’s events from the server.

We would write **JavaScript and data**, not Mermaid. Mermaid is a separate text syntax for describing diagrams; Cytoscape.js does not require it. I haven’t established that Cytoscape.js is *better* than its alternatives for Chronicle. It is a plausible candidate because its model and renderer match the problem, but we should prototype it and test interaction, accessibility, appearance, and performance before choosing it.

### 2. What server do we have?

We **do have a server**: `server.py`. Your browser sends requests to that Python process, and Python reads or writes the database.

The distinction is that we do not have a **separate database server process**:

```text
Browser → Python application server → SQLite library → chronicle.db
```

SQLite runs inside the Python process and accesses the file directly. PostgreSQL, by contrast, normally runs as a separate database server process that the application connects to.

My earlier wording was unclear: I meant **a separate database service is not needed**, not that Chronicle has no server.

### 3. One SELECT and a connection pool

A single `SELECT` can give one consistent result, but joining all four tables into one query could duplicate rows—for example, every event could be repeated for every connection in the same year. It would also complicate the response.

Several SELECTs are fine **if they share one read transaction**. That is the fix I made: SQLite gives those queries the same snapshot even if another connection commits a change between them.

A **connection pool** is different. It keeps a limited number of database connections available for reuse rather than opening one for every operation. It can reduce connection overhead, but it doesn’t itself guarantee a consistent snapshot.

I haven’t added a pool yet. SQLite is an embedded library, so opening its connection is not the same as opening a network connection to a PostgreSQL server. We should measure the cost and use a bounded, thread-safe reuse strategy if it helps. I also corrected connection handling so connections are explicitly closed after use; Python’s SQLite transaction context manager alone does not close them. [Python `sqlite3` documentation](https://docs.python.org/3/library/sqlite3.html)

### 4. Async and `gather()`

In Python, `asyncio.gather()` starts multiple asynchronous operations and waits for their results together. It is useful when operations spend time **waiting**, such as independent network requests.

For example, instead of waiting for image A to download and then starting image B, an async program can wait for both concurrently.

It does **not** automatically make every operation faster. In particular:

- Standard Python `sqlite3` calls are synchronous; running them directly in an async function can still block it.
- Queries that must see the **same database snapshot** need coordinated transaction handling. Running them independently with `gather()` could give inconsistent results.
- SQLite still permits only one writer at a time.

I’ve recorded async I/O as part of the redesign, particularly where network or file operations benefit from it. We should choose the framework and database access method together rather than adding `gather()` indiscriminately. [Python `asyncio` documentation](https://docs.python.org/3/library/asyncio-task.html)

### 5. Preparing the schema for future changes

I would not try to predict every future feature in one schema. Instead, I would make the database **safe to evolve**:

- Add **versioned migrations**: ordered changes that upgrade an existing database.
- Use stable IDs and separate tables for relationships and images where appropriate.
- Back up and test upgrades using copies of existing data.
- Preserve old values when their meaning cannot safely be converted, and stop a migration rather than silently discard information.
- Decide details before implementing them—for example, whether deleting an event should delete or preserve its connections.

This can greatly reduce the risk of losing data, but I can’t honestly guarantee that every unknown future requirement will fit without transforming existing data. The migration process is how we handle those changes safely.

### How a layout algorithm works

A layout algorithm decides **where each node goes on the screen**. It takes the nodes and their connections as input and assigns each node an `(x, y)` position.

One approach is a **force-directed layout**. Imagine:

- Each year is a small magnet pushing other years away.
- Each connection is a spring pulling its two years together.

The algorithm starts with positions, calculates the pushes and pulls, moves the nodes a little, and repeats. Eventually, connected years tend to sit near each other without all overlapping.

It’s a visual simulation; it doesn’t change the saved years or connections. Other layouts use different rules—for example, arranging years left to right by date. Cytoscape.js supports multiple layouts and also lets us provide our own positions. [Cytoscape.js: layouts](https://blog.js.cytoscape.org/2020/05/11/layouts/)

For this app, a force-directed graph may look attractive, but it might scatter years out of chronological order. We should test a layout that preserves a sense of time while still showing connections.

### How the Canvas API works

Canvas is an area of a webpage that JavaScript can draw into. Think of it as a digital sheet of paper.

JavaScript gives the browser drawing instructions such as:

1. Draw a line from these coordinates to those coordinates.
2. Draw a circle at this position.
3. Write “1945” next to the circle.

The browser turns those instructions into pixels. If you drag a node, the graph library updates its position and redraws the affected display. Cytoscape.js manages the drawing and interaction logic; we use its API to tell it what the graph contains and how it should behave.

Canvas itself is not the database: the graph’s data still comes from SQLite through the server.

### How `asyncio.gather()` helps

Suppose an operation needs information from two independent services. Each takes about one second, mostly spent waiting for a response.

- **One after another:** wait one second for A, then one second for B: about two seconds.
- **Together with `gather()`:** start both, then wait for both: about one second, plus overhead.

It helps because the program can start B while A is waiting. It doesn’t make either service do its work faster, and it only helps when the operations can safely run independently.

### The database and blocking

Your concern is valid, but I need to clarify my earlier statement: **the current server is not an async event-loop server.** It uses a thread per request, so one synchronous SQLite call does not automatically freeze the whole website. It can still make its own request wait, and enough slow requests or competing writes can cause delays. We have not measured them.

The problem I described would arise if we moved to an async server and then called blocking `sqlite3` directly on its event loop. We should avoid that design.

My proposed approach for the redesign is:

1. Use an async-capable server for HTTP and WebSocket handling.
2. Keep SQLite operations **off the event-loop thread**, using an async-facing database library such as `aiosqlite`, which runs SQLite work on worker threads. [SQLAlchemy: SQLite and aiosqlite](https://docs.sqlalchemy.org/en/20/dialects/sqlite.html)
3. Make queries smaller: fetch only the needed year, events, or graph neighborhood, and update only the changed record.
4. Measure responsiveness and concurrent operations with realistic data. If SQLite’s single-writer behavior or deployment needs become a measured limitation, evaluate PostgreSQL with an async driver.

This keeps the server able to handle other work while waiting for a database operation. It does **not** make SQLite queries instant or allow unlimited simultaneous writes. The full API and server redesign is still planned; it has not been implemented yet.

You’re right that a thread per request is a poor fit for the architecture you’ve asked for, especially with long-lived WebSocket connections. I should have acknowledged that preference instead of making measurement a condition for changing it.

### Event-loop thread: a simple example

An **event loop** is a scheduler that handles many tasks. It runs on a thread and switches to another task when the current one is waiting.

Imagine two requests:

1. Request A asks the database for an event.
2. While A waits for the answer, the event loop handles request B.
3. When A’s answer arrives, the event loop resumes A and sends its response.

If request A runs a **blocking** operation directly on the event-loop thread, the loop cannot move on to B until that operation finishes.

Running the blocking operation on a separate worker thread helps because the event-loop thread remains free to handle B. That is what I meant by “off the event-loop thread.” It does **not** make the database operation itself faster, and it still uses worker threads.

### An alternative that fits your preference

I would evaluate this design for Chronicle:

```text
Browser
   ↕ HTTP / WebSocket
Async application server
   ↕ asynchronous database connection
PostgreSQL server
```

The application server can handle other requests while it waits for PostgreSQL over a database connection. A **connection pool** would reuse a bounded number of database connections rather than create one for each request. For example, Rust’s `tokio-postgres` provides an asynchronous PostgreSQL client. [tokio-postgres documentation](https://docs.rs/tokio-postgres/latest/tokio_postgres/)

This avoids the current **application thread per request** design and does not rely on wrapping SQLite calls in worker threads. It does not mean there are no threads or processes anywhere: the async runtime and PostgreSQL have their own internal execution mechanisms. Nor does async eliminate slow queries or database contention.

The tradeoff is that PostgreSQL is a separate service to install, run, and back up. That is more operational work than a local SQLite file. We would also need a migration that preserves your existing data.

I’ve recorded your preference for this direction in [planned changes](docs/agreed-changes.md). We have **not switched stacks yet**.

### Why I chose Python

I chose Python because its standard library let me create the first local prototype without installing a framework or database service. That was convenient for getting something running, but I should have discussed the architecture with you rather than letting that convenience determine the design. There was no requirement that the server be Python.

Python is generally slower than compiled languages for **CPU-heavy application code**. For an application that spends much of its time waiting for database or network responses, language execution speed is only one part of total response time—but that doesn’t make Python the automatic best choice either.

| Choice | Advantages | Tradeoffs |
| --- | --- | --- |
| **Python** | Concise code; mature web and database libraries; quick to develop. | Slower for much CPU-heavy code; async requires care around blocking operations. |
| **TypeScript / Node.js** | One language across browser and server; event-driven networking and async database clients. | CPU-heavy JavaScript can block the event loop; TypeScript needs a build step. |
| **Rust** | Compiled performance, strong compile-time checks, and an async ecosystem. | More complex code and generally more development effort; async code still needs care around blocking work. |

For your preference, I’d consider **TypeScript with an async server and PostgreSQL** if ease of development and sharing a language with the frontend matter most. I’d consider **Rust with Tokio and PostgreSQL** if you particularly value Rust’s performance and compile-time guarantees and accept the additional complexity.

Either can support the async architecture you want. The choice should also account for which language you want to maintain; I wouldn’t claim one is categorically best without that context.

Let’s start with what happens when you open the events for a year.

```text
Browser → Application server → Database → Application server → Browser
```

1. Your **browser** asks for the events from 1945.
2. The **application server** receives that request and asks the database for those events.
3. The **database** finds the records and returns them.
4. The application server sends the result to your browser.

The server and database do different jobs. The server handles the app’s requests and rules. The database stores and retrieves the data.

### What does “waiting for the database” mean?

Finding data takes time. While the database is working, the application server doesn’t yet have the answer.

Now imagine two requests arrive:

- **Request A:** Show events from 1945.
- **Request B:** Show events from 1948.

With an asynchronous server, it can ask the database for A, and **while waiting for A’s answer**, begin handling B. When each answer arrives, the server continues that request.

It’s like placing an order at a restaurant: the waiter can take another order while the kitchen prepares the first one. The waiter doesn’t have to stand at the kitchen door waiting.

This doesn’t make the kitchen prepare either meal faster. Likewise, async doesn’t make a database query itself faster—it helps the server use its waiting time.

### What is a thread, and what is an event loop?

A **thread** is a path along which a program runs work. The current Chronicle server creates a thread to handle each incoming connection. The concern you raised is that many open connections can mean many threads to manage.

An **event loop** is a scheduler that can handle many waiting tasks on a thread. When one task is waiting for a database response, the event loop can work on another task. It returns to the first task when its response is ready.

The important condition is that the database driver must let the task wait without blocking the event loop. That’s why I suggested an **asynchronous database client**: it is designed to cooperate with the event loop while waiting for the database.

### What is a database connection?

A database connection is a communication channel between the application server and the database server.

With PostgreSQL, the application server sends queries through that channel and receives answers back:

```text
Application server ── database connection ── PostgreSQL
```

Creating and preparing a connection takes some work. If we create a new one for every request, we repeat that work.

A **connection pool** keeps a small, limited set of ready connections:

```text
                  ┌─ connection 1 ─┐
Application server├─ connection 2 ─┼─ PostgreSQL
                  └─ connection 3 ─┘
```

For example, if the pool has three connections:

1. Request A borrows connection 1 and sends its query.
2. Request B borrows connection 2.
3. When A finishes, connection 1 returns to the pool for another request.
4. If all three are busy, another request waits for one to become available.

That limit matters: PostgreSQL also has finite resources. Async lets the server handle waiting efficiently, but it doesn’t give the database unlimited capacity.

### What changes if we use PostgreSQL?

Today, Chronicle uses **SQLite**. SQLite is a library inside the Python application process, and its data is in the `chronicle.db` file. There is no separate SQLite server to start.

With **PostgreSQL**, there would be two server processes:

1. The **Chronicle application server**, which handles browser requests.
2. The **PostgreSQL server**, which manages the database.

That means PostgreSQL needs to be installed and running before Chronicle can use it. It also needs its own backup and maintenance setup. We would write a migration to copy your existing SQLite data into PostgreSQL and verify it before relying on the new database.

The idea I suggested is therefore: use an async application server to handle requests without one application thread per waiting request, and use an async client plus a bounded pool to communicate with PostgreSQL. It’s a possible design—not a change already made to your app.

# Interaction 4
I’d recommend **TypeScript with Node.js and PostgreSQL** for Chronicle. It fits the app’s main work—handling requests, waiting for database results, serving images, and updating an interactive browser UI—while being simpler to develop and maintain than Rust for this particular project.

Rust is a good choice too. I wouldn’t rule it out if you want to learn or use it, but Chronicle does not currently have an identified need that makes Rust’s extra complexity worthwhile.

I’ll explain the terms and the reasoning below.

### First: SQLite and the separate thread

Yes, with one correction about **what is currently implemented**:

- SQLite’s ordinary database operations are synchronous: when code calls SQLite, that call waits until the operation completes.
- In the **current Chronicle server**, the request is already being handled on its own thread. That thread calls SQLite and waits. There is no async event loop involved.
- In the **alternative I previously suggested**, an async server using `aiosqlite` would hand SQLite work to a worker thread so the event loop could continue handling other tasks. That was a proposal; I did **not** implement it. `aiosqlite` uses a background thread per connection. [SQLAlchemy’s SQLite documentation](https://docs.sqlalchemy.org/en/20/dialects/sqlite.html)

You’ve said you prefer a different approach. An async server communicating with PostgreSQL through an async database client is a suitable direction to consider.

I’ve also recorded your clarification: **there is no personal SQLite data to migrate**. We should still build migrations for future versions, once you begin using the redesigned app.

### What does “CPU-heavy” mean?

Yes: it means work that requires the processor—the **CPU**—to spend substantial time performing calculations.

Examples include:

- Resizing thousands of large images.
- Calculating positions for a huge graph.
- Analyzing a large amount of text.
- Performing complex mathematical calculations.

By contrast, when the server asks PostgreSQL for an event and waits for the answer, the application server may spend much of that time **waiting**, rather than calculating.

Python code that performs many calculations can be slower than equivalent Rust code. But an app’s total speed also depends on its database queries, disk access, network, images, and design. Choosing Rust won’t fix an API that unnecessarily transfers every image on every save.

### What does “async requires care around blocking operations” mean?

An async server uses an event loop to switch between tasks while they wait. That only works if a task **allows the loop to move on**.

For example:

1. Request A asks PostgreSQL for an event.
2. The async database client lets the event loop handle request B while A waits.
3. When PostgreSQL responds, the event loop resumes A.

But if A instead runs a long calculation directly on that event-loop thread, the loop may not get a chance to handle B until the calculation finishes.

That concern is not unique to Python. Node.js and Rust async servers also need to keep long-running work from holding up their async runtime. The specific tools for doing that differ. [Node.js: don’t block the event loop](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop)

### What are JavaScript, Node.js, and TypeScript?

- **JavaScript** is the language that currently runs Chronicle’s browser interface.
- **Node.js** is software that can run JavaScript outside the browser, including as an application server.
- **TypeScript** builds on JavaScript by adding *types*: information that helps catch some mistakes before the code runs.

For example, a type can say that an event’s year must be a number. If code accidentally tries to use `"nineteen forty-five"` as the year, TypeScript can flag the mismatch during development.

Types do not replace server-side validation. A server still needs to check data received from a browser because external input cannot simply be trusted.

### How does using one language help?

The browser side already needs JavaScript or something that becomes JavaScript. If we also use TypeScript/Node.js on the server, both sides use the same language family.

That helps because:

- A developer can use the same language concepts on both sides.
- The app can share certain definitions—for example, what fields an `Event` contains.
- Frontend and backend changes can be easier to understand together.

It does **not** mean the browser and server are the same program. They still run separately and communicate through requests. It also doesn’t guarantee good performance or correct code.

### What is event-driven networking?

An **event** is something that happened: a browser connected, a request arrived, or PostgreSQL returned a result.

In an event-driven server, the program responds to those events as they occur. For example:

```text
Browser request arrives → begin handling it
Database result arrives → continue the waiting request
WebSocket message arrives → process that message
```

Node.js is designed around this style of networking. An **async database client** is the library that communicates with the database without making the event loop sit idle while waiting for a response. For PostgreSQL, one Node.js option is `node-postgres`, which supports async/await and connection pooling. [Node.js overview](https://nodejs.org/en/about), [node-postgres](https://node-postgres.com/)

### Does a build step mean installing?

No. They are separate things:

- **Installing** puts tools and libraries on your computer.
- A **build step** processes your application’s source code so it can run in the intended environment.

A common TypeScript workflow looks like this:

```text
Write TypeScript → check/convert it → run the resulting JavaScript
```

For the browser interface, a build tool might also combine application files and prepare them for delivery. A build can run automatically during development, so we wouldn’t need to manually perform every step after every edit. [TypeScript tooling documentation](https://www.typescriptlang.org/docs/handbook/typescript-tooling-in-5-minutes.html)

Rust also has a build step: its compiler turns Rust source code into a runnable program.

### TypeScript/Node.js versus Rust for Chronicle

| Consideration | TypeScript / Node.js | Rust |
| --- | --- | --- |
| **Async requests** | Supports the request and WebSocket architecture we discussed. | Also supports it, using an async runtime such as Tokio. |
| **Interactive graph** | TypeScript works directly with browser graph libraries such as Cytoscape.js. | The browser graph would still normally use JavaScript or TypeScript; Rust would mainly be a separate server language. |
| **Development** | One language family across frontend and backend generally makes changes easier to follow. | More concepts and stricter rules to learn, especially around ownership and async code. |
| **CPU-heavy work** | Can do it, but long work should not run unchecked on the event loop. | Often a stronger fit for intensive computation, although async tasks can still block progress if they run too long without yielding. |
| **Database** | Can use PostgreSQL with an async client and a bounded connection pool. | Can do the same. |
| **Reliability** | Types catch some mistakes; tests and input validation remain essential. | The compiler enforces additional rules that prevent certain memory and concurrency mistakes. Tests and validation are still essential. |

My recommendation is **TypeScript/Node.js + PostgreSQL**, with the graph built in the browser. Chronicle’s expected work is primarily retrieving and updating records, sending notifications, and presenting an interactive graph—not intensive server-side computation. TypeScript keeps the frontend and backend easier to work on together while meeting your async preference.

If we later discover a genuinely CPU-intensive task, we can address that specific task without assuming the entire server must be Rust. Conversely, if you prefer Rust and want it as a project choice, it can absolutely serve this application; it just comes with more complexity to justify.

We have not implemented either stack yet.
Yes. We can use **Cytoscape.js in the browser** and write the **server in Rust**.

```text
Browser                              Server
┌───────────────────────┐           ┌──────────────────────┐
│ JavaScript/TypeScript │  requests │ Rust application     │
│ + Cytoscape.js graph  │ ◄──────► │ + PostgreSQL client  │
└───────────────────────┘           └──────────┬───────────┘
                                               │
                                         PostgreSQL
```

For example, Rust could send a list of years and connections to the browser. JavaScript would pass that data to Cytoscape.js, which draws the interactive graph. When you add a connection, JavaScript sends it back to the Rust server to save.

The distinction is that **Cytoscape.js itself is a JavaScript library**. Rust can provide its data and handle backend operations, but Cytoscape.js runs as JavaScript in the browser. Using Rust for the server does not prevent us from using it.
Yes. Chronicle currently fetches **every saved year** when the app opens and draws a timeline row for each one. It does not fetch every possible year—only years that have been added to the database.

It also fetches the entire year list again after several kinds of changes and when the WebSocket reconnects. For a small collection this may be quick, but it’s unnecessary work. **I recommend changing it to pagination.**

### How I’d paginate the timeline

The app could initially ask for, say, **20 saved years**, then fetch the next 20 as you scroll or click “Load more.” The page size is a starting point we can adjust.

The request would tell the server where to continue:

```text
Give me 20 years after 1945
```

The database would return only that portion, in order. This is called **cursor-based pagination**: the last year received acts as the marker for the next request. Since year is already a primary key, PostgreSQL already has an index it can use to find the next years efficiently.

I’d also add a **“Jump to year”** field. Otherwise, someone looking for 1945 might have to load many earlier years first. Jumping would load years around the requested year; it would not need to fetch everything before it.

### Other changes I recommend

- **Stop re-fetching all years after every change.** If an event title changes, the list of years usually hasn’t changed. A WebSocket message should identify the change so the app updates only the affected area.
- **Replace the full year dropdowns.** The graph and connection forms currently build dropdowns from the complete year list. With pagination, they should use a searchable year picker that fetches matching years as you type.
- **Keep event and image loading separate.** Events are already fetched for the selected year in pages of 50, and images are loaded when their cards are near the screen. We can improve event pagination: it currently uses an offset, which can skip or repeat records if events change between page requests.
- **Fix the graph’s connection limit.** It currently fetches at most 500 connections for a year without offering a way to load the rest. The graph should indicate when more connections exist and let you expand them in batches.
- **Avoid unnecessary counting.** The app currently asks PostgreSQL for total year, event, and connection counts along with the year list. We should refresh those counts only when relevant records change, rather than tying them to every year-list refresh.

One distinction: pagination reduces how much data we **fetch and display at once**. If you scroll through thousands of years, the page could eventually still contain thousands of rows. If that becomes a problem, we can add **virtual scrolling**, which keeps only rows near the visible area in the page while preserving the scrolling experience.

No changes have been made yet. I’d start with paginated years, jump-to-year, and searchable pickers, then update WebSocket refreshes so they don’t undo the benefit.