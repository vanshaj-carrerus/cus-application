/**
 * Runs once when the server starts. In production a missing or weak secret should stop the server at boot with a clear message,
 * not surface later as a 500 on the first login or the first encrypted password.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const production = process.env.NODE_ENV === "production";
  const problems: string[] = [];
  const warnings: string[] = [];

  for (const name of ["MONGODB_URI", "AUTH_SECRET", "ENCRYPTION_KEY", "JOB_API_URL", "JOB_API_HOST", "JOB_API_KEY", "AI_API_URL", "AI_API_KEY"]) {
    if (!process.env[name]) problems.push(`${name} is not set`);
  }
  if (process.env.AUTH_SECRET && process.env.AUTH_SECRET.length < 32) problems.push("AUTH_SECRET must be at least 32 characters (try: openssl rand -base64 48)");
  if (process.env.ENCRYPTION_KEY && Buffer.from(process.env.ENCRYPTION_KEY, "base64").length !== 32) problems.push("ENCRYPTION_KEY must be 32 bytes, base64-encoded (try: openssl rand -base64 32)");

  if (!process.env.CAPTCHA_API_KEY) warnings.push("CAPTCHA_API_KEY is not set: CAPTCHAs will wait for a person");
  if (!(process.env.R2_ACCOUNT_ID && process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_BUCKET_NAME && process.env.NEXT_PUBLIC_R2_PUBLIC_URL)) {
    warnings.push("Cloudflare R2 is not fully configured: generating resumes will fail");
  }
  if (!(process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || process.env.MISTRAL_API_KEY || process.env.OPENROUTER_API_KEY)) {
    warnings.push("No GEMINI / GROQ / MISTRAL / OPENROUTER key is set: resume tailoring and form answering have no AI provider");
  }
  if (!(process.env.EMAIL_USER?.trim() && process.env.EMAIL_PASS?.trim())) {
    warnings.push("EMAIL_USER / EMAIL_PASS are not set: invites and password resets are not emailed; admins share the links themselves");
  }
  if (production && !process.env.APP_URL) {
    warnings.push("APP_URL is not set: links in invite emails use the address from each request's Host header");
  }

  for (const w of warnings) console.warn(`[startup] ${w}`);
  if (problems.length) {
    const message = `[startup] Configuration problems:\n  - ${problems.join("\n  - ")}`;
    if (production) throw new Error(message);
    console.warn(message);
  }
}
