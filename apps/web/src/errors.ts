/** An error's own message. For anything else, `fallback`, or the value as text. */
export function errorMessage(error: unknown, fallback?: string): string {
  return error instanceof Error ? error.message : (fallback ?? String(error));
}
