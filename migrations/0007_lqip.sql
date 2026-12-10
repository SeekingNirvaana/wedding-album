-- Tiny blurred preview (about 24px, WebP data URI) sent with the photo list so a photo shows instantly
ALTER TABLE photos ADD COLUMN lqip TEXT;
