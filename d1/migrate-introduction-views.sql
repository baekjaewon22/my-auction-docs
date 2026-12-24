CREATE TABLE IF NOT EXISTS introduction_view_events (
  event_id TEXT PRIMARY KEY,
  page TEXT NOT NULL CHECK(page IN ('company', 'services')),
  view_date TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_introduction_view_events_date ON introduction_view_events(view_date);
CREATE TABLE IF NOT EXISTS introduction_view_daily (
  view_date TEXT NOT NULL,
  page TEXT NOT NULL CHECK(page IN ('company', 'services')),
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(view_date, page)
);
CREATE TRIGGER IF NOT EXISTS introduction_view_count AFTER INSERT ON introduction_view_events
BEGIN
  INSERT INTO introduction_view_daily(view_date, page, views) VALUES (NEW.view_date, NEW.page, 1)
  ON CONFLICT(view_date, page) DO UPDATE SET views = views + 1;
END;
