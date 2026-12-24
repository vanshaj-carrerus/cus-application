import { createHash, randomBytes } from "node:crypto";

/** A random one-time token for links (256 bits), safe to put in a URL. */
export const newLinkToken = () => randomBytes(32).toString("base64url");

/** What gets stored instead of a token: knowing the hash doesn't let anyone use the link. */
export const hashLinkToken = (token: string) => createHash("sha256").update(token).digest("hex");
