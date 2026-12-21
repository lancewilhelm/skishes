import type { InputHTMLAttributes, Ref } from "react";
import { Icon } from "./Icon.tsx";

/**
 * The one search field: a text field with a search icon inside on the left and a clear button
 * that shows while there is text. `page` fills its row; `compact` fits a sidebar or a toolbar.
 */
export function SearchField({
  value,
  onChange,
  size = "page",
  className,
  ref,
  ...input
}: {
  value: string;
  onChange: (value: string) => void;
  size?: "page" | "compact";
  /** Places the field in its row, such as its width or margins. */
  className?: string;
  ref?: Ref<HTMLInputElement>;
} & Pick<
  InputHTMLAttributes<HTMLInputElement>,
  "placeholder" | "aria-label" | "autoFocus" | "disabled" | "enterKeyHint" | "onFocus" | "onKeyDown"
>) {
  return (
    <div className={`search-field ${size}${className ? ` ${className}` : ""}`}>
      <Icon name="search" size={15} />
      <input
        {...input}
        ref={ref}
        type="search"
        className="search-field-input"
        autoComplete="off"
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {value && !input.disabled && (
        <button
          type="button"
          className="search-field-clear"
          aria-label="Clear search"
          // Keeps the cursor in the field, so a phone keeps its keyboard open.
          onMouseDown={(event) => event.preventDefault()}
          onClick={(event) => {
            onChange("");
            event.currentTarget.parentElement?.querySelector("input")?.focus();
          }}
        >
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  );
}
