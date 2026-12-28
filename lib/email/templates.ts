/**
 * The emails the account system sends. Each returns a subject, an HTML body (inline styles, for mail clients) and a plain-text
 * body. Everything that comes from a person (names, the personal note) is escaped.
 */

export const appName = () => process.env.APP_NAME?.trim() || "RecruitAI";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

// Spelled out field by field: dateStyle/timeStyle can't be combined with timeZoneName (toLocaleString throws).
export const formatExpiry = (date: Date) =>
  date.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: process.env.APP_TIMEZONE || "UTC",
    timeZoneName: "short",
  });

function layout(opts: { heading: string; paragraphs: string[]; note?: string; code?: string; link?: { label: string; url: string }; footer: string }): string {
  const paragraphs = opts.paragraphs.map((p) => `<p style="margin:0 0 14px;font-size:15px;line-height:22px;color:#334155">${p}</p>`).join("");
  const note = opts.note
    ? `<div style="margin:0 0 18px;padding:12px 14px;border-left:3px solid #cbd5e1;background:#f8fafc;font-size:14px;line-height:21px;color:#475569;white-space:pre-line">${opts.note}</div>`
    : "";
  const code = opts.code
    ? `<div style="margin:6px 0 22px;padding:14px 0;border-radius:8px;background:#f1f5f9;text-align:center;font-size:30px;font-weight:700;letter-spacing:8px;color:#0f172a">${escapeHtml(opts.code)}</div>`
    : "";
  const link = opts.link
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:6px 0 22px"><tr><td style="border-radius:8px;background:#0f172a">
<a href="${escapeHtml(opts.link.url)}" style="display:inline-block;padding:11px 20px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none">${opts.link.label}</a>
</td></tr></table>
<p style="margin:0 0 6px;font-size:12px;line-height:18px;color:#64748b">If the button doesn't work, paste this address into your browser:</p>
<p style="margin:0 0 22px;font-size:12px;line-height:18px;word-break:break-all"><a href="${escapeHtml(opts.link.url)}" style="color:#334155">${escapeHtml(opts.link.url)}</a></p>`
    : "";
  return `<!doctype html>
<html><body style="margin:0;padding:0;background:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f1f5f9;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px">
<tr><td style="padding:28px 28px 8px">
<div style="font-size:13px;font-weight:600;letter-spacing:.02em;color:#64748b">${escapeHtml(appName())}</div>
<h1 style="margin:10px 0 18px;font-size:20px;line-height:28px;color:#0f172a">${opts.heading}</h1>
${paragraphs}${note}${code}${link}
</td></tr>
<tr><td style="padding:16px 28px 24px;border-top:1px solid #e2e8f0;font-size:12px;line-height:18px;color:#94a3b8">${opts.footer}</td></tr>
</table></td></tr></table></body></html>`;
}

export function inviteEmail(opts: { inviteeName?: string; inviterName: string; roleLabel: string; url: string; expiresAt: Date; message?: string }) {
  const app = appName();
  const hello = opts.inviteeName ? `Hi ${opts.inviteeName},` : "Hi,";
  const intro = `${opts.inviterName} invited you to join ${app} as ${/^[aeiou]/i.test(opts.roleLabel) ? "an" : "a"} ${opts.roleLabel}.`;
  const action = "Choose a password to set up your account.";
  const expiry = `The link works once and expires on ${formatExpiry(opts.expiresAt)}.`;
  const footer = "If you weren't expecting this invitation, you can ignore this email. No account is created until the link is used.";
  return {
    subject: `${opts.inviterName} invited you to ${app}`,
    html: layout({
      heading: `You're invited to ${escapeHtml(app)}`,
      paragraphs: [escapeHtml(hello), escapeHtml(intro), `${escapeHtml(action)} ${escapeHtml(expiry)}`],
      note: opts.message ? escapeHtml(opts.message) : undefined,
      link: { label: "Accept invitation", url: opts.url },
      footer: escapeHtml(footer),
    }),
    text: [hello, "", intro, ...(opts.message ? ["", `Note from ${opts.inviterName}:`, opts.message] : []), "", `${action} ${expiry}`, "", opts.url, "", footer].join("\n"),
  };
}

export function passwordResetEmail(opts: { name: string; requestedBy: string; url: string; expiresAt: Date }) {
  const app = appName();
  const hello = `Hi ${opts.name},`;
  const intro = `${opts.requestedBy} sent you a link to choose a new password for your ${app} account.`;
  const expiry = `The link works once and expires on ${formatExpiry(opts.expiresAt)}. Your current password keeps working until you choose a new one.`;
  const footer = "If you didn't expect this, you can ignore this email, or tell your admin.";
  return {
    subject: `Choose a new password for ${app}`,
    html: layout({
      heading: "Choose a new password",
      paragraphs: [escapeHtml(hello), escapeHtml(intro), escapeHtml(expiry)],
      link: { label: "Choose a new password", url: opts.url },
      footer: escapeHtml(footer),
    }),
    text: [hello, "", intro, "", expiry, "", opts.url, "", footer].join("\n"),
  };
}

/** The code for "Forgot password". It isn't in the subject, so it doesn't show on a locked phone. */
export function resetCodeEmail(opts: { name: string; code: string; minutes: number }) {
  const app = appName();
  const hello = `Hi ${opts.name},`;
  const intro = `Enter this code to choose a new password for your ${app} account. It works for ${opts.minutes} minutes.`;
  const footer = "If you didn't ask for this, ignore this email: your password hasn't changed. Never share this code with anyone.";
  return {
    subject: `Your ${app} password reset code`,
    html: layout({ heading: "Your password reset code", paragraphs: [escapeHtml(hello), escapeHtml(intro)], code: opts.code, footer: escapeHtml(footer) }),
    text: [hello, "", intro, "", opts.code, "", footer].join("\n"),
  };
}
