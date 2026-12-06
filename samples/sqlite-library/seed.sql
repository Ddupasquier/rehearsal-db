-- Synthetic records: no real people, books or loans.
INSERT INTO members (id, name, email) VALUES
  (1, 'Avery Example', 'avery@example.com'),
  (2, 'Blake Sample', 'blake@example.com'),
  (3, 'Casey Placeholder', 'casey@example.com');

INSERT INTO books (id, title, author) VALUES
  (1, 'A Practice Run', 'R. Hearsal'),
  (2, 'Notes on Migrations', 'S. Chema'),
  (3, 'The Disposable Copy', 'B. Aseline'),
  (4, 'Rows Remember', 'D. Ata');

INSERT INTO loans (id, book_id, member_id, borrowed_on, returned_on) VALUES
  (1, 1, 1, '2026-01-05', '2026-01-12'),
  (2, 2, 1, '2026-02-10', NULL),
  (3, 3, 2, '2026-02-14', '2026-02-27'),
  (4, 4, 3, '2026-03-01', NULL),
  (5, 1, 3, '2026-03-03', NULL);
