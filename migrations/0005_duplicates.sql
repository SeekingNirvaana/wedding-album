-- Visual fingerprints for automatic duplicate removal
ALTER TABLE photos ADD COLUMN d64 TEXT;    -- 64-bit difference hash (hex)
ALTER TABLE photos ADD COLUMN d256 TEXT;   -- 256-bit difference hash (hex), used to confirm
ALTER TABLE photos ADD COLUMN ar REAL;     -- aspect ratio
ALTER TABLE photos ADD COLUMN b0 TEXT;     -- the 64-bit hash in four 16-bit bands for fast lookup
ALTER TABLE photos ADD COLUMN b1 TEXT;
ALTER TABLE photos ADD COLUMN b2 TEXT;
ALTER TABLE photos ADD COLUMN b3 TEXT;
CREATE INDEX photos_b0 ON photos (b0);
CREATE INDEX photos_b1 ON photos (b1);
CREATE INDEX photos_b2 ON photos (b2);
CREATE INDEX photos_b3 ON photos (b3);
