CREATE TABLE years (year integer PRIMARY KEY CHECK (year BETWEEN 1 AND 9999));
CREATE TABLE events (
 id uuid PRIMARY KEY, year integer NOT NULL REFERENCES years(year),
 month integer CHECK (month BETWEEN 1 AND 12), day integer CHECK (day BETWEEN 1 AND 31),
 title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 120), notes text NOT NULL DEFAULT '',
 version bigint NOT NULL DEFAULT 1 CHECK (version > 0), CHECK (day IS NULL OR month IS NOT NULL)
);
CREATE INDEX events_year_date_idx ON events(year, month, day);
CREATE TABLE connections (
 id uuid PRIMARY KEY, from_year integer NOT NULL REFERENCES years(year),
 to_year integer NOT NULL REFERENCES years(year), note text NOT NULL DEFAULT '',
 version bigint NOT NULL DEFAULT 1 CHECK (version > 0), CHECK (from_year <> to_year)
);
CREATE INDEX connections_from_idx ON connections(from_year);
CREATE INDEX connections_to_idx ON connections(to_year);
CREATE TABLE images (
 id uuid PRIMARY KEY, event_id uuid NOT NULL UNIQUE REFERENCES events(id) ON DELETE CASCADE,
 filename text NOT NULL UNIQUE, content_type text NOT NULL, size_bytes bigint NOT NULL CHECK (size_bytes > 0)
);
