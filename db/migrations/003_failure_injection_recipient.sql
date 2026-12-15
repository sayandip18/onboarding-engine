-- Scope failure injection to a recipient (e.g. break the parent's channels but not the CRO's),
-- so "the CRO is notified through the channel that still works" can be demonstrated.
ALTER TABLE failure_injection
  ADD COLUMN recipient text CHECK (recipient IN ('parent','student','cro'));
