#!/usr/bin/env node
// Makes an authorization code that lets an author publish one book to availabooks.org (src/codes.js).
// Only AvailaBooks runs this: it needs the publisher's secret, in the environment as PUBLISH_CODE_SECRET
// (the same value as the repository secret of that name; keep a copy in a password manager).
//
//   PUBLISH_CODE_SECRET=… node publisher/scripts/issue-code.mjs owner/name [--days 30]
//
// The code works for that book, for any number of publishes, until the end of the last day (UTC).
// Give a short code (--days 1) to review each publish, or a longer one for an author you trust.

import { dayOf, endOfDay, issueCode } from "../src/codes.js";

const args = process.argv.slice(2);
const repository = args.find((a) => !a.startsWith("--"));
const daysAt = args.indexOf("--days");
const days = daysAt >= 0 ? Number(args[daysAt + 1]) : 30;
const secret = process.env.PUBLISH_CODE_SECRET;

if (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
  console.error("Usage: node publisher/scripts/issue-code.mjs owner/name [--days 30]");
  process.exit(2);
}
if (!Number.isInteger(days) || days < 1 || days > 3650) {
  console.error("--days must be a whole number from 1 to 3650.");
  process.exit(2);
}
if (!secret) {
  console.error("Set PUBLISH_CODE_SECRET to the publisher's secret first.");
  process.exit(2);
}

const lastDay = dayOf(Date.now()) + days - 1;
console.log(await issueCode(secret, repository, lastDay));
console.error(`For ${repository}, until ${endOfDay(lastDay).toISOString()}.`);
