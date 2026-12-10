-- Remember which detected face matched, so the couple can see each person's face in the People list
ALTER TABLE access ADD COLUMN face_id INTEGER;
