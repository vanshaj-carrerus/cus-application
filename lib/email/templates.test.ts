import { test } from "node:test";
import assert from "node:assert/strict";
import { formatExpiry, inviteEmail, passwordResetEmail, resetCodeEmail } from "./templates";

const expiresAt = new Date("2026-12-30T15:45:00Z");

test("expiry dates format without throwing", () => {
  assert.match(formatExpiry(expiresAt), /Dec 30, 2026.*3:45.*UTC/);
});

test("invite email: subject, link, note, and escaped names", () => {
  const mail = inviteEmail({
    inviteeName: "Nia <b>New</b>",
    inviterName: "Sam & Co",
    roleLabel: "Admin",
    url: "https://app.example.com/accept-invite?token=abc&x=1",
    expiresAt,
    message: "Welcome <script>alert(1)</script>",
  });
  assert.equal(mail.subject, "Sam & Co invited you to RecruitAI");
  assert.match(mail.text, /as an Admin/);
  assert.match(mail.text, /https:\/\/app\.example\.com\/accept-invite\?token=abc&x=1/);
  assert.match(mail.text, /Welcome <script>/, "plain text keeps the note as written");
  assert.ok(!mail.html.includes("<script>"), "the note is escaped in HTML");
  assert.ok(!mail.html.includes("<b>New</b>"), "names are escaped in HTML");
  assert.match(mail.html, /Sam &amp; Co/);
  assert.match(mail.html, /href="https:\/\/app\.example\.com\/accept-invite\?token=abc&amp;x=1"/);
});

test("password reset email", () => {
  const mail = passwordResetEmail({ name: "Hal", requestedBy: "Ada Admin", url: "https://x.test/accept-invite?token=t", expiresAt });
  assert.equal(mail.subject, "Choose a new password for RecruitAI");
  assert.match(mail.text, /Ada Admin sent you a link/);
  assert.match(mail.html, /Choose a new password/);
});

test("reset code email: shows the code, escapes the name, has no link, and keeps the code out of the subject", () => {
  const mail = resetCodeEmail({ name: "Hal <i>", code: "012345", minutes: 10 });
  assert.match(mail.text, /012345/);
  assert.match(mail.html, /012345/);
  assert.ok(!mail.subject.includes("012345"));
  assert.ok(!mail.html.includes("<i>"));
  assert.ok(!mail.html.includes("<a "));
});
