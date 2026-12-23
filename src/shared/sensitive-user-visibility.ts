export type SensitiveViewer = {
  sub?: string | null;
  role?: string | null;
  auth_type?: string | null;
};

const ACCOUNTANT_ASST_RESTRICTED_ROLES = new Set([
  'master', 'ceo', 'cc_ref', 'admin', 'director', 'manager',
]);

export function canViewMasterAccount(viewer: SensitiveViewer): boolean {
  return viewer.auth_type === 'user' && viewer.role === 'master';
}

export function shouldHideMasterAccount(viewer: SensitiveViewer): boolean {
  return !canViewMasterAccount(viewer);
}

export function canAccountantAsstAccessTarget(targetRole: unknown): boolean {
  return !ACCOUNTANT_ASST_RESTRICTED_ROLES.has(String(targetRole || ''));
}

export function canViewLeaveFinancialFields(viewer: SensitiveViewer, targetRole: unknown): boolean {
  if (viewer.role === 'master' || viewer.role === 'accountant') return true;
  return viewer.role === 'accountant_asst' && canAccountantAsstAccessTarget(targetRole);
}

export function canAccessPayrollTarget(
  viewer: SensitiveViewer,
  targetRole: unknown,
  hasExplicitExtraAccess = false,
): boolean {
  const normalizedTargetRole = String(targetRole || '');
  if (normalizedTargetRole === 'master') return viewer.role === 'master';
  if (viewer.role === 'master' || viewer.role === 'ceo' || viewer.role === 'accountant') return true;
  if (viewer.role === 'accountant_asst') return canAccountantAsstAccessTarget(normalizedTargetRole);
  return hasExplicitExtraAccess;
}
