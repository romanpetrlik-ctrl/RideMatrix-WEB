import assert from "node:assert/strict";
import test from "node:test";
import { parseContactsCsv, parseCsvRows } from "./crm-contacts";

test("CSV parsing keeps quoted commas and doubled quotes inside a field", () => {
  assert.deepEqual(parseCsvRows('Name,Email\r\n"Smith, Jo",jo@example.test\n"A ""B"""  , x@example.test'), [
    ["Name", "Email"],
    ["Smith, Jo", "jo@example.test"],
    ['A "B"', "x@example.test"]
  ]);
});

test("contacts accept a full name or first name and surname, lower-case the e-mail and store phones in E.164", () => {
  const parsed = parseContactsCsv([
    "Name,Email,Phone",
    "Jo Smith,JO@Example.TEST,07911 123456",
    "Ann Marie Lee,ann@example.test,"
  ].join("\n"));
  assert.deepEqual(parsed.missingColumns, []);
  assert.deepEqual(parsed.rows, [
    { givenName: "Jo", surname: "Smith", email: "jo@example.test", phone: "+447911123456" },
    { givenName: "Ann", surname: "Marie Lee", email: "ann@example.test", phone: null }
  ]);
  const split = parseContactsCsv("First name,Surname,E-mail\nPat,Dore,pat@example.test");
  assert.deepEqual(split.rows, [{ givenName: "Pat", surname: "Dore", email: "pat@example.test", phone: null }]);
});

test("invalid e-mails are reported and skipped, and an unreadable phone keeps the row without a phone", () => {
  const parsed = parseContactsCsv("Name,Email,Phone\nNo Mail,not-an-email,07911123456\nKeep Me,keep@example.test,12\n");
  assert.deepEqual(parsed.rows, [{ givenName: "Keep", surname: "Me", email: "keep@example.test", phone: null }]);
  assert.equal(parsed.problems.length, 2);
  assert.match(parsed.problems[0], /Line 2: invalid e-mail/);
  assert.match(parsed.problems[1], /Line 3: phone "12" is not a valid number/);
});

test("a file without an e-mail or name column is rejected with the missing columns", () => {
  assert.deepEqual(parseContactsCsv("Name,Phone\nJo,07911123456").missingColumns, ["Email"]);
  assert.deepEqual(parseContactsCsv("Email\nx@example.test").missingColumns, ["Name"]);
});

test("a spreadsheet export with wrapped cells and a Contact column imports clean name, e-mail and phone", () => {
  const csv = `"Name","Email","Contact","Created","Last Login","Status"
"=""julie matthews""","=""juliedawn2@gmail.com""","=""+447531515431""","=""03-12-2026 12:00""","","=""Active"""`;
  const parsed = parseContactsCsv(csv);
  assert.deepEqual(parsed.missingColumns, []);
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual(parsed.rows, [
    { givenName: "julie", surname: "matthews", email: "juliedawn2@gmail.com", phone: "+447531515431" }
  ]);
});
