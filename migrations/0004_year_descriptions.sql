-- Add a description and a version without modifying existing years or events.
ALTER TABLE years ADD COLUMN description text NOT NULL DEFAULT '';
ALTER TABLE years ADD COLUMN version bigint NOT NULL DEFAULT 1 CHECK (version > 0);
