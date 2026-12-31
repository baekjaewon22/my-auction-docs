export function salaryPaymentBasis(
  summary: { salary?: number; position_allowance?: number; net_salary?: number | null } | undefined,
  insuranceDeduction: number,
) {
  const netSalary = summary?.net_salary ?? null;
  return {
    isNetSalary: netSalary !== null,
    basePay: netSalary ?? (Number(summary?.salary || 0) + Number(summary?.position_allowance || 0)),
    insuranceDeduction: netSalary === null ? insuranceDeduction : 0,
  };
}
