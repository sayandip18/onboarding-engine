-- Phase 5: versioned question sets and the adaptive intake.

-- The version live when the student first opened the questions. Later publishes do not move them.
ALTER TABLE students ADD COLUMN question_set_version integer REFERENCES question_sets(version);

-- One live version at a time.
CREATE UNIQUE INDEX question_sets_one_published ON question_sets ((true)) WHERE status = 'published';

-- Published versions are immutable: students are pinned to them and their answers refer to them.
CREATE FUNCTION question_sets_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status <> 'draft' AND (NEW.json IS DISTINCT FROM OLD.json OR NEW.version <> OLD.version OR NEW.status = 'draft') THEN
    RAISE EXCEPTION 'question set v% is published and cannot be changed', OLD.version;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER question_sets_immutable BEFORE UPDATE ON question_sets
  FOR EACH ROW EXECUTE FUNCTION question_sets_immutable();

ALTER TABLE lifecycle_events DROP CONSTRAINT lifecycle_events_event_check;
ALTER TABLE lifecycle_events ADD CONSTRAINT lifecycle_events_event_check
  CHECK (event IN ('formSubmitted','apkDownloaded','appInstalled','firstLogin','intakeCompleted'));
