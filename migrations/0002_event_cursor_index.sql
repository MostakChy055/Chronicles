-- Supports cursor-based ordering of events within one year, including partial dates.
CREATE INDEX events_year_cursor_idx ON events
    (year, (COALESCE(month, 13)), (COALESCE(day, 32)), title COLLATE "C", id);
