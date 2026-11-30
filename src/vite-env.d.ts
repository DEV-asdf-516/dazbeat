/// <reference types="vite/client" />

interface ViteTypeOptions {
  strictImportMetaEnv: unknown;
}

interface ImportMetaEnv {
  readonly VITE_POCKETBASE_URL?: string;
  readonly VITE_PRIVACY_POLICY_URL?: string;
}

declare const __APP_VERSION__: string;
declare const __PUBLIC_ASSET_VERSIONS__: Readonly<Record<string, string>>;

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
