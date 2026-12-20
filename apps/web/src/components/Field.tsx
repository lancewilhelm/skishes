import type { InputHTMLAttributes } from "react";

/** A labeled input in the settings forms. */
export function Field({ label, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="secret-field">
      <span className="secret-field-label">{label}</span>
      <input {...input} />
    </label>
  );
}
