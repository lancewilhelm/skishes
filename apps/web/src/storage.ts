// Browser storage can be missing or refuse access, such as in a private window. These helpers
// treat that as an empty store, so a setting then lasts only until the page reloads.

type Area = "localStorage" | "sessionStorage";

/** Reads a key, or null when it is not set or storage is unavailable. */
export function readStorage(area: Area, key: string): string | null {
  try {
    return globalThis[area].getItem(key);
  } catch {
    return null;
  }
}

/** Saves a value, or removes the key for null. Returns false when storage is unavailable. */
export function writeStorage(area: Area, key: string, value: string | null): boolean {
  try {
    if (value === null) globalThis[area].removeItem(key);
    else globalThis[area].setItem(key, value);
    return true;
  } catch {
    return false;
  }
}
