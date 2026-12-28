import nodemailer, { type Transporter } from "nodemailer";

/**
 * Outgoing email through Gmail (nodemailer). Settings come from the environment:
 *   EMAIL_USER (the Gmail address), EMAIL_PASS (a Google app password), EMAIL_FROM (optional sender, "Name <address>").
 * Without EMAIL_USER and EMAIL_PASS nothing is sent, and callers fall back to showing the admin a link to share by hand.
 */

const emailUser = () => process.env.EMAIL_USER?.trim() ?? "";
// Google shows app passwords in groups of four; the spaces are not part of the password.
const emailPass = () => process.env.EMAIL_PASS?.replace(/\s+/g, "") ?? "";

export const isMailConfigured = () => !!(emailUser() && emailPass());

const g = globalThis as unknown as { __mailTransport?: { key: string; transport: Transporter } };

function transport(): Transporter {
  const user = emailUser();
  const pass = emailPass();
  const key = [user, pass].join("|");
  if (g.__mailTransport?.key !== key) {
    g.__mailTransport = {
      key,
      transport: nodemailer.createTransport({
        service: "gmail",
        auth: { user, pass },
        connectionTimeout: 15_000,
        greetingTimeout: 10_000,
        socketTimeout: 30_000,
      }),
    };
  }
  return g.__mailTransport.transport;
}

export interface OutgoingMail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

export async function sendMail(mail: OutgoingMail): Promise<void> {
  if (!isMailConfigured()) throw new Error("Email isn't set up on this server (EMAIL_USER and EMAIL_PASS)");
  const from = process.env.EMAIL_FROM?.trim() || { name: process.env.APP_NAME?.trim() || "RecruitAI", address: emailUser() };
  await transport().sendMail({ from, ...mail });
}
