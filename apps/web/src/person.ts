/** The first letter of a person's name, for their round avatar. */
export function personInitial(name: string): string {
  return (name.trim()[0] ?? "?").toUpperCase();
}
