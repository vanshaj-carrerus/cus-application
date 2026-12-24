import nodemailer, { type Transporter } from "nodemailer";

/**
 * Outgoing email over SMTP (nodemailer). Settings come from the environment:
 *   SMTP_HOST, SMTP_PORT (default 587), SMTP_SECURE ("true" for port 465), SMTP_USER, SMTP_PASS, SMTP_FROM ("Name <address>").
 * Without SMTP_HOST and SMTP_FROM nothing is sent, and callers fall back to showing the admin a link to share by hand.
 */

export const isMailConfigured = () => !!(process.env.SMTP_HOST?.trim() && process.env.SMTP_FROM?.trim());

const g = globalThis as unknown as { __mailTransport?: { key: string; transport: Transporter } };

function transport(): Transporter {
  const port = Number(process.env.SMTP_PORT) || 587;
  const key = [process.env.SMTP_HOST, port, process.env.SMTP_SECURE, process.env.SMTP_USER].join("|");
  if (g.__mailTransport?.key !== key) {
    g.__mailTransport = {
      key,
      transport: nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port,
        secure: process.env.SMTP_SECURE === "true" || port === 465,
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS ?? "" } : undefined,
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
  if (!isMailConfigured()) throw new Error("Email isn't set up on this server (SMTP_HOST and SMTP_FROM)");
  await transport().sendMail({ from: process.env.SMTP_FROM, ...mail });
}
