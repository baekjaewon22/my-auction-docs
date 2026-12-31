type RuntimeImportMeta = ImportMeta & {
  env?: {
    VITE_API_ORIGIN?: string;
  };
};

export function normalizeRuntimeOrigin(value: unknown): string {
  const origin = String(value || '').trim().replace(/\/+$/, '');
  if (!origin) return '';
  if (!/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(origin)) {
    throw new Error('VITE_API_ORIGIN must be an HTTPS origin without a path.');
  }
  return origin;
}

export function configuredRuntimeOrigin(): string {
  return normalizeRuntimeOrigin((import.meta as RuntimeImportMeta).env?.VITE_API_ORIGIN);
}

export function runtimeUrl(path: string, origin = configuredRuntimeOrigin()): string {
  if (/^(?:https?:|blob:|data:)/i.test(path)) return path;
  if (!origin) return path;
  const absolutePath = path.startsWith('/') ? path : `/${path}`;
  return `${origin}${absolutePath}`;
}
