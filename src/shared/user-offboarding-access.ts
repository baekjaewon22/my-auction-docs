const ACCOUNTANT_OFFBOARDABLE_ROLES = new Set([
  'director',
  'manager',
  'member',
  'support',
  'freelancer',
  'resigned',
]);

export function canAccountantOffboardRole(role: string): boolean {
  return ACCOUNTANT_OFFBOARDABLE_ROLES.has(String(role || ''));
}
