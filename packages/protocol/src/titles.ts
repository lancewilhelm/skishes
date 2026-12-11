// Thread titles. A new thread is named after the start of its first message. When the host
// owner picks a title model, Skishes asks that model for a short title after the first answer.

/** The host owner's title settings, under Settings → Conversations. */
export interface TitleSettings {
  /**
   * The provider that writes thread titles, or null to name each thread after the start of its
   * first message.
   */
  harness: string | null;
  /** The model that writes them, or null for the provider's default. */
  model: string | null;
}

export type TitleSettingsPatch = Partial<TitleSettings>;

export const DEFAULT_TITLE_SETTINGS: TitleSettings = { harness: null, model: null };
