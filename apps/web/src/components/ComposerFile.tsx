import { useLayoutEffect, useState } from "react";
import { formatFileSize } from "./Attachments.tsx";
import { Icon } from "./Icon.tsx";

/** A file that waits in the message box. A picture shows itself, and any other file shows its name. */
export function ComposerFile({ file, onRemove }: { file: File; onRemove: () => void }) {
  const [preview, setPreview] = useState<string | null>(null);

  // A layout effect, so that a picture never shows as a plain file first.
  useLayoutEffect(() => {
    if (!file.type.startsWith("image/")) return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => {
      URL.revokeObjectURL(url);
      setPreview(null);
    };
  }, [file]);

  return (
    <span
      className={`composer-file${preview ? " picture" : ""}`}
      title={preview ? `${file.name} (${formatFileSize(file.size)})` : undefined}
    >
      {preview ? (
        // The browser cannot draw every picture format, so one that fails shows as a plain file.
        <img src={preview} alt={file.name} onError={() => setPreview(null)} />
      ) : (
        <>
          <Icon name="file" size={14} />
          <span className="composer-file-name" title={file.name}>
            {file.name}
          </span>
          <span className="composer-file-size">{formatFileSize(file.size)}</span>
        </>
      )}
      <button type="button" className="composer-file-remove" onClick={onRemove} aria-label={`Remove ${file.name}`}>
        <Icon name="close" size={12} />
      </button>
    </span>
  );
}
