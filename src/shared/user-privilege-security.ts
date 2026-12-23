export const USER_ROLE_LEVEL: Record<string, number> = {
  master: 1,
  ceo: 2,
  cc_ref: 2,
  admin: 3,
  accountant: 3,
  director: 4,
  accountant_asst: 4,
  manager: 4,
  member: 5,
  support: 5,
  resigned: 6,
};

export function userRoleLevel(role: string): number {
  return USER_ROLE_LEVEL[role] ?? 99;
}

export function canChangeUserRole(actorRole: string, targetRole: string): boolean {
  if (targetRole === 'master') return false;
  if (actorRole === 'master') return true;
  return userRoleLevel(targetRole) > userRoleLevel(actorRole);
}

export type UserProfileEditPolicyInput = {
  actorId: string;
  actorRole: string;
  targetId: string;
  targetRole: string;
  sameBranch: boolean;
  changesPassword: boolean;
  changesApiKey: boolean;
};

export function userProfileEditDenial(input: UserProfileEditPolicyInput): string | null {
  if (input.actorId === input.targetId) return null;
  if (input.targetRole === 'master') return 'master_self_only';
  if ((input.targetRole === 'ceo' || input.targetRole === 'cc_ref') && input.actorRole !== 'master') {
    return 'master_required_for_executive';
  }
  if (input.actorRole === 'accountant'
    && userRoleLevel(input.targetRole) <= userRoleLevel(input.actorRole)) {
    return 'lower_role_required';
  }
  if (input.changesPassword && input.actorRole !== 'master' && input.actorRole !== 'accountant') {
    return 'master_required_for_credentials';
  }
  if (input.changesApiKey && input.actorRole !== 'master') return 'master_required_for_credentials';
  if (input.actorRole === 'admin') {
    if (!input.sameBranch) return 'same_branch_required';
    if (userRoleLevel(input.targetRole) <= userRoleLevel(input.actorRole)) return 'lower_role_required';
  }
  return null;
}
