-- Extra photos for chosen guests, set by an admin. One row per guest per thing shared; rows from one
-- "share" action carry the same grant_id so they can be listed and taken back together.
-- kind: user   (target = a user id: every photo that person is in or uploaded)
--       person (target = a face_people id: every photo with that face group in it)
--       event  (target = event id, or "event:side" for one side only)
--       photo  (target = a photo id)
CREATE TABLE shares (
  user_id    TEXT NOT NULL,                        -- the guest who gets to see more
  kind       TEXT NOT NULL,
  target     TEXT NOT NULL,
  grant_id   TEXT NOT NULL,
  label      TEXT,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, target)
);
CREATE INDEX shares_grant ON shares (grant_id);
CREATE INDEX shares_target ON shares (kind, target);
