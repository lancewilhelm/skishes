import type { EffectiveAccess } from "./types.ts";

/** Where an agent's commands run, in words for a person. */
export function describeCommandPlace(access: EffectiveAccess): string {
  if (access.commands === "unavailable") return `Cannot run commands: ${access.unavailableReason ?? "no sandbox works on this host"}`;
  return access.commands === "host" ? "Directly on the host, as the host user" : "In Skishes' sandbox";
}

/** What network an agent's commands can reach, in words for a person. */
export function describeCommandNetwork(access: EffectiveAccess): string {
  if (access.commands === "unavailable") return "None";
  if (access.network === "direct") return "The host's own network, including the local network";
  if (access.network === "off") return "None";
  return access.lan.length
    ? `Public web through Skishes' proxy, plus ${access.lan.join(", ")}`
    : "Public web through Skishes' proxy";
}

/** Which folders an agent's commands can change, in words for a person. */
export function describeWritableFolders(access: EffectiveAccess): string {
  if (access.commands === "unavailable") return "None";
  if (access.commands === "host") return "Every folder that the host user can change";
  const extra = access.writableFolders.length ? `, plus ${access.writableFolders.join(", ")}` : "";
  return `The Skish's workspace and home folder${extra}`;
}

/** Which extra folders an agent may read but not change, in words for a person. */
export function describeReadOnlyFolders(access: EffectiveAccess): string {
  if (access.commands === "unavailable") return "None";
  // On the host, nothing stops a command from changing a granted folder, so say so.
  if (access.commands === "host") return `Not protected: commands on the host can change ${access.readOnlyFolders.length ? access.readOnlyFolders.join(", ") : "every folder that the host user can"}`;
  return access.readOnlyFolders.length ? access.readOnlyFolders.join(", ") : "None";
}

/** The effective access as labeled rows, for settings and approval cards. */
export function accessRows(access: EffectiveAccess): Array<{ label: string; value: string }> {
  return [
    { label: "Commands run", value: describeCommandPlace(access) },
    { label: "Network for commands", value: describeCommandNetwork(access) },
    { label: "Writable folders", value: describeWritableFolders(access) },
    // Shown only when the host owner granted some, so that most agents keep three rows.
    ...(access.readOnlyFolders.length ? [{ label: "Read-only folders", value: describeReadOnlyFolders(access) }] : []),
  ];
}

/** The effective access in one line, such as "In Skishes' sandbox; network: none". */
export function describeAccess(access: EffectiveAccess): string {
  if (access.commands === "unavailable") return describeCommandPlace(access);
  const readOnly = access.readOnlyFolders.length ? `; read-only: ${describeReadOnlyFolders(access)}` : "";
  return `${describeCommandPlace(access)}; network: ${describeCommandNetwork(access)}; writable: ${describeWritableFolders(access)}${readOnly}`;
}
