/** "PENDING_APPROVAL" as people read it: "Pending approval". */
export function statusLabel(status: string) {
  const words = status.replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
