import { decryptToken, encryptToken } from '../drive-oauth.ts';

const PREFIX = 'enc:v1:';

function encryptionSecret(env: Env): string {
  const secret = String((env as any).CREDENTIAL_ENCRYPTION_KEY || (env as any).GOOGLE_CLIENT_SECRET || '').trim();
  if (!secret) throw new Error('Credential encryption secret is not configured.');
  return secret;
}

export function isEncryptedCredential(value: unknown): boolean {
  return String(value || '').startsWith(PREFIX);
}

export async function encryptCredential(value: string, env: Env): Promise<string> {
  if (!value) return '';
  if (isEncryptedCredential(value)) return value;
  const encrypted = await encryptToken(value, encryptionSecret(env));
  return `${PREFIX}${encrypted.iv}:${encrypted.ct}`;
}

export async function decryptCredential(value: string, env: Env): Promise<{ value: string; legacyPlaintext: boolean }> {
  if (!value) return { value: '', legacyPlaintext: false };
  if (!isEncryptedCredential(value)) return { value, legacyPlaintext: true };
  const [, , iv, ct] = value.split(':', 4);
  if (!iv || !ct) throw new Error('Encrypted credential format is invalid.');
  return { value: await decryptToken(ct, iv, encryptionSecret(env)), legacyPlaintext: false };
}
