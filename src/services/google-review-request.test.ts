import assert from "node:assert/strict";
import test from "node:test";
import { GOOGLE_REVIEW_DELAY_HOURS, googleReviewEmail, normaliseGoogleReviewUrl } from "./google-review-request";

test("review link must be a plain https address; empty means not configured", () => {
  assert.equal(normaliseGoogleReviewUrl(""), null);
  assert.equal(normaliseGoogleReviewUrl(" https://g.page/r/abc/review "), "https://g.page/r/abc/review");
  assert.throws(() => normaliseGoogleReviewUrl("http://g.page/r/abc"), TypeError);
  assert.throws(() => normaliseGoogleReviewUrl("https://user:pw@g.page/r/abc"), TypeError);
  assert.throws(() => normaliseGoogleReviewUrl("not a url"), TypeError);
});

test("review e-mail names the booking and carries the configured link", () => {
  const { subject, text } = googleReviewEmail("RMB-000050", "https://g.page/r/abc/review");
  assert.match(subject, /RMB-000050/);
  assert.match(text, /https:\/\/g\.page\/r\/abc\/review/);
  assert.equal(GOOGLE_REVIEW_DELAY_HOURS, 24);
});
