export interface LoadingPageMore<C> {
  readonly kind: 'loading';
  readonly cursor: C;
}

export type PageMore<C> =
  { readonly kind: 'end' } | { readonly kind: 'ready'; readonly cursor: C } | LoadingPageMore<C>;

export function toPageMore<C>(next: C | null): PageMore<C> {
  return next === null
    ? { kind: 'end' }
    : {
        kind: 'ready',
        cursor: next,
      };
}

export function startLoadingMore<C>(more: PageMore<C>): PageMore<C> {
  return more.kind === 'ready'
    ? {
        kind: 'loading',
        cursor: more.cursor,
      }
    : more;
}

export function failLoadingMore<C>(more: PageMore<C>): PageMore<C> {
  return more.kind === 'loading'
    ? {
        kind: 'ready',
        cursor: more.cursor,
      }
    : more;
}
