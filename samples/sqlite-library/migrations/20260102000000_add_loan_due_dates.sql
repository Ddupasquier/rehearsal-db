-- The pending migration: give every loan a due date 14 days after it was borrowed.
ALTER TABLE loans ADD COLUMN due_on TEXT;

UPDATE loans SET due_on = date(borrowed_on, '+14 days');

CREATE INDEX loans_due_on ON loans (due_on);
