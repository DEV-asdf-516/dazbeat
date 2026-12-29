export type TabAppearance = 'disabled' | 'selected' | 'emphasized' | 'normal';

export interface TextTabItem<T extends string> {
  readonly key: T;
  readonly label: string;
}
