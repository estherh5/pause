/** What a log line may say about a failure: its name and its code, never its message. Drizzle puts a failed query's
 *  parameters in the message and Resend can repeat an address, so the message is where addresses and people's words are. */
export function errorLabel(err: unknown): string {
  const e = err as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null | undefined;
  if (typeof e?.name !== "string") return "unknown";
  const code = e.code ?? e.cause?.code;
  return typeof code === "string" || typeof code === "number" ? `${e.name} ${code}` : e.name;
}
