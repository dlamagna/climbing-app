-- Shared feedback (#146): the owner's database holds the feedback of every instance. Which instance an item
-- came from is set by configuration. Additive: existing rows keep NULL (typed on the owner's own app).
ALTER TABLE app_feedback ADD COLUMN source_instance TEXT; -- NULL = the owner's own app, else the instance id, e.g. 'u2'
ALTER TABLE app_feedback ADD COLUMN source_name TEXT;     -- display name of that instance, set by configuration
