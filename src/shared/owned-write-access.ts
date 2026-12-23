const ELEVATED_OWNED_WRITE_ROLES = new Set([
  'master',
  'ceo',
  'cc_ref',
  'admin',
  'accountant',
  'accountant_asst',
]);

export type OwnedWriteActor = {
  sub?: string | null;
  role?: string | null;
};

export function canManageOwnedBusinessWrite(actor: OwnedWriteActor, ownerId: unknown): boolean {
  const actorId = String(actor.sub || '');
  const normalizedOwnerId = String(ownerId || '');
  if (!actorId || !normalizedOwnerId) return false;
  return actorId === normalizedOwnerId || ELEVATED_OWNED_WRITE_ROLES.has(String(actor.role || ''));
}
