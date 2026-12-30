-- One selected year per calendar day, separate from existing event data.
CREATE TABLE daily_reviews (
    review_date date PRIMARY KEY,
    year integer NOT NULL REFERENCES years(year)
);
