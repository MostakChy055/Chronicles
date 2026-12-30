# Chronicle

Chronicle is a local history timeline and interactive graph. The Daily review view chooses a year with events for each local day and reveals its events one at a time. The server is written in Rust and stores records in PostgreSQL; images are separate files.

## Open the installed application

Search for **Chronicle** in the application menu and open it. The launcher starts the private local PostgreSQL database and Rust server if needed, then opens the app in your browser. The server and database continue running after the browser window closes so a later launch is quick. Use the application menu's **Stop Chronicle** action, or run `python3 scripts/launch.py --stop`, to stop both.

The launcher uses the bundled PostgreSQL under `.runtime/postgres`, the compiled server under `target/debug`, and persistent data under `data/desktop/postgres` and `data/images`. Keep the project directory in place. The launcher logs to `data/desktop/launch.log` and shows an error dialog if it cannot start. It uses localhost ports 55439 and 18081.

To back up the desktop version, stop Chronicle first and copy `data/desktop/postgres`, `data/desktop/password`, and `data/images` together. Keep the backup private and verify that you can restore it. The password is required to access the desktop database.

## Developer run

Install Rust (including Cargo) and PostgreSQL, or Docker with the Compose plugin. Start a PostgreSQL database named `chronicle`. For a local development database with Docker:

```sh
docker compose up -d
export DATABASE_URL='postgres://chronicle:chronicle-local@127.0.0.1:5432/chronicle'
cargo run --locked
```

Open http://127.0.0.1:8000. Press Ctrl+C to stop the app. `docker compose stop` stops PostgreSQL without deleting its data. The example credentials are for local development only; do not expose that database to a network.

Without Docker, create a PostgreSQL database and set `DATABASE_URL` to its connection string before running `cargo run --locked`. The server applies its versioned migrations at startup. `PORT` changes the local HTTP port; `CHRONICLE_IMAGES` changes the image directory, which defaults to `data/images`. Run the server from the project root so static files and the image directory are found. The server listens only on `127.0.0.1` and is designed for local use, not public hosting.

## Data and backups

Event data and image metadata are in PostgreSQL. Image files are in `data/images` (or `CHRONICLE_IMAGES`). Back up **both** together; stopping the application and making a PostgreSQL backup with `pg_dump` and a copy of the image directory is the simplest way to get a matching backup. Test restores before relying on a backup. Do not delete the Docker volume if you want to keep the database. Images left behind after a crash between filesystem and database operations may need manual cleanup.
The old Python/SQLite prototype and `chronicle.db` are not used by the Rust server. The user confirmed there was no personal SQLite data to migrate; the old files have not been deleted.

See [technical documentation](docs/technical-documentation.md) for the architecture and limitations and [planned changes](docs/agreed-changes.md) for the status of the agreed work.


## UI
<img width="1797" height="1009" alt="image" src="https://github.com/user-attachments/assets/386e3b2b-cfde-4711-a8ef-cec03b18cc03" />
<img width="1797" height="1009" alt="image" src="https://github.com/user-attachments/assets/bad23e6c-1f66-4921-b85a-80f872a5eae7" />



