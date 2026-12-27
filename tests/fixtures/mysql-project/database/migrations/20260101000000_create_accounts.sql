CREATE TABLE accounts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(255) NOT NULL,
  balance DECIMAL(12,2) NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL,
  UNIQUE KEY accounts_email (email)
) ENGINE=InnoDB;

CREATE TABLE notes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account_id BIGINT UNSIGNED NOT NULL,
  body TEXT NOT NULL,
  CONSTRAINT notes_account FOREIGN KEY (account_id) REFERENCES accounts (id)
) ENGINE=InnoDB;

CREATE TABLE note_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  note_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(16) NOT NULL
) ENGINE=InnoDB;

-- Excluded by the privacy policy: it exists after a restore, with no rows.
CREATE TABLE audit_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  detail TEXT NOT NULL
) ENGINE=InnoDB;

CREATE TRIGGER notes_record_insert AFTER INSERT ON notes FOR EACH ROW
  INSERT INTO note_events (note_id, action) VALUES (NEW.id, 'insert');
