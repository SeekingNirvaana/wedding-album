-- Face groups for the admin: similar faces across all photos are grouped automatically, so the couple can
-- filter photos by person and give a name to people who never set up a face. Names are admin-only labels:
-- they do not change who can see which photo.
CREATE TABLE face_people (
  id          TEXT PRIMARY KEY,
  name        TEXT,                                -- set by an admin; NULL = unknown
  user_id     TEXT,                                -- set by an admin: this group is this person from the People list
  hidden      INTEGER NOT NULL DEFAULT 0,          -- 1 = ignored (strangers, staff, posters)
  merged_into TEXT,                                -- set when merged into another group
  q           TEXT NOT NULL DEFAULT '',            -- base64 int8[512] average face (cleared on the face-data deletion date)
  s           REAL NOT NULL DEFAULT 0,
  n           INTEGER NOT NULL DEFAULT 0,          -- faces averaged into q
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX face_people_updated ON face_people (updated_at);
CREATE INDEX face_people_name ON face_people (name);
ALTER TABLE faces ADD COLUMN person_id TEXT;
CREATE INDEX faces_person ON faces (person_id);
-- Filled in automatically when most faces in a group were recognised as someone who set up their face
ALTER TABLE face_people ADD COLUMN auto_group TEXT;
