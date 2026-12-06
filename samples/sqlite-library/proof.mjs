// The sample's application proof. Rehearsal runs it against the rehearsed copy,
// never the sample database, and passes that copy's path in DATABASE_PATH.
import { DatabaseSync } from "node:sqlite";

const path = process.env.DATABASE_PATH;
if (!path)
  throw new Error(
    "DATABASE_PATH is not set. Run this proof through Rehearsal.",
  );

const database = new DatabaseSync(path, { readOnly: true });
const count = (sql) => database.prepare(sql).get().count;
try {
  const loans = count("SELECT count(*) AS count FROM loans");
  const withoutDueDate = count(
    "SELECT count(*) AS count FROM loans WHERE due_on IS NOT date(borrowed_on, '+14 days')",
  );
  const unsanitized = count(
    "SELECT count(*) AS count FROM members WHERE email NOT LIKE '%@example.test'",
  );
  const brokenReferences = database
    .prepare("PRAGMA foreign_key_check")
    .all().length;
  if (loans === 0 || withoutDueDate || unsanitized || brokenReferences) {
    console.error(
      `Proof failed: ${withoutDueDate} of ${loans} loans lack the right due date, ${unsanitized} member emails are unsanitized, ${brokenReferences} references are broken.`,
    );
    process.exitCode = 1;
  } else {
    console.log(
      `All ${loans} loans are due 14 days after borrowing; member emails are sanitized.`,
    );
  }
} finally {
  database.close();
}
