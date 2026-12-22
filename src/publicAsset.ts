import { requireDefined } from './invariant.js';

export function publicAssetUrl(path: string): string {
  const version = requireDefined(__PUBLIC_ASSET_VERSIONS__[path], 'Unknown public asset', path);
  return `${path}?v=${version}`;
}
