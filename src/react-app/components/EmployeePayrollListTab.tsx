import { useEffect, useMemo, useState } from 'react';
import { Download, FileText, RefreshCw } from 'lucide-react';
import { api } from '../api';
import type { User } from '../types';
import { useAuthStore } from '../store';
import {
  actualTransferAmount,
  normalizeWithholdingSettlements,
  withholdingSettlementAccountTag,
  withholdingSettlementAdjustment,
  type WithholdingSettlementItem,
} from '../../shared/withholding-settlement';
import { calculateFreelancerSettlement } from '../../shared/freelancer-settlement';
import { salaryPaymentBasis } from '../../shared/salary-payment-basis';
import {
  calculateVideoProductionWithholding,
  isExternalVideoProductionAssignee,
} from '../../shared/video-production';
import { payrollContractAwardAmount } from '../lib/contractAwardUi';

type PayrollListRow = {
  user_id: string;
  branch: string;
  department: string;
  name: string;
  position: string;
  pay_type: string;
  base_pay: number;
  salary: number;
  position_allowance: number;
  performance_bonus: number;
  case_allowance: number;
  lawitgo_new_settlement: number;
  contract_award: number;
  extra_pay: number;
  deduction: number;
  total_pay: number;
  carryover_amount: number;
  withholding_settlements: WithholdingSettlementItem[];
  withholding_adjustment: number;
  actual_transfer: number;
};

function fmt(n: number): string { return (n || 0).toLocaleString('ko-KR'); }
function truncMoney(n: number): number { return Math.trunc((Number(n) || 0) / 10) * 10; }
function payrollMoney(n: number, month: string): number {
  return /^\d{4}-\d{2}$/.test(month) && month >= '2026-06'
    ? truncMoney(n)
    : Math.round(Number(n) || 0);
}
function vatSupplyAmount(n: number, month: string): number { return payrollMoney((Number(n) || 0) * 10 / 11, month); }
function parseMoney(value: unknown): number {
  return Number(String(value ?? '').replace(/[^0-9-]/g, '')) || 0;
}

function savedPayrollNetPay(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

const PAYROLL_EXTRA_IDS = ['2b6b3606-e425-4361-a115-9283cfef842f'];
const BRANCH_ORDER = ['의정부', '서초', '대전', '부산', '본사'];
const HQ_DISPLAY_DEPARTMENTS = ['명도팀', 'pd', '법률지원팀', '기획팀'];
const BOTTOM_DISPLAY_DEPARTMENTS = ['명도팀', 'pd', '법률지원팀'];

function canViewAllEmployeePayroll(user?: User | null): boolean {
  if (!user) return false;
  return ['master', 'ceo', 'accountant'].includes(user.role) || PAYROLL_EXTRA_IDS.includes(user.id);
}

function matchesDepartment(value: string, departments: string[]): boolean {
  const text = String(value || '').replace(/\s+/g, '').toLowerCase();
  return departments.some((department) => text.includes(department.replace(/\s+/g, '').toLowerCase()));
}

function isDisplayHqDepartment(value: string): boolean {
  return matchesDepartment(value, HQ_DISPLAY_DEPARTMENTS);
}

function bottomDepartmentSortIndex(value: string): number {
  return matchesDepartment(value, BOTTOM_DISPLAY_DEPARTMENTS) ? 1 : 0;
}

function displayBranchName(value: string, department = ''): string {
  if (isDisplayHqDepartment(department)) return '본사';
  const text = String(value || '').trim();
  if (!text) return '';
  if (text.includes('의정부')) return '의정부';
  if (text.includes('서초')) return '서초';
  if (text.includes('대전')) return '대전';
  if (text.includes('부산')) return '부산';
  if (text.includes('본사')) return '본사';
  return text;
}

function branchSortIndex(value: string): number {
  const idx = BRANCH_ORDER.indexOf(displayBranchName(value));
  return idx === -1 ? 999 : idx;
}

export default function EmployeePayrollListTab({ month, users }: { month: string; users: User[] }) {
  const { user: currentUser } = useAuthStore();
  const [loading, setLoading] = useState(false);
  const [rows, setRows] = useState<PayrollListRow[]>([]);

  const load = async () => {
    setLoading(true);
    try {
      const [year, monthText] = month.split('-');
      const monthNumber = Number(monthText);
      const isPayoutMonth = monthNumber % 2 === 0;
      let salaryCaseAllowanceByUser: Record<string, number> = {};

      if (isPayoutMonth) {
        try {
          const period = `${year}-${String(monthNumber - 1).padStart(2, '0')}_${String(monthNumber).padStart(2, '0')}`;
          const salaryBonusRes = await api.cases.bonusSummary(period, { salary_only_month: month });
          salaryCaseAllowanceByUser = Object.fromEntries(
            (salaryBonusRes.summary || []).map((item: any) => [item.consultant_user_id, item.bonus || 0])
          );
        } catch {
          salaryCaseAllowanceByUser = {};
        }
      }

      const loaded = await Promise.all(users.map(async (user) => {
        try {
          const payroll = await api.payroll.get(user.id, month);
          const s = payroll.summary || {};
          const accounting = payroll.accounting || {};

          let saved: any = {};
          let userLocked = false;
          try {
            const saveRes = await api.payroll.getSave(user.id, payroll.period_label || month);
            saved = saveRes.save ? JSON.parse(saveRes.save.data || '{}') : {};
            userLocked = !!saveRes.save?.locked;
          } catch {
            saved = {};
          }

          const salary = Number(s.salary || accounting.salary || 0);
          const positionAllowance = Number(s.position_allowance || accounting.position_allowance || 0);
          const { isNetSalary, basePay, insuranceDeduction } = salaryPaymentBasis({
            salary,
            position_allowance: positionAllowance,
            net_salary: s.net_salary,
          }, parseMoney(saved.deduction));
          const performanceBonus = Number(s.bonus || 0);
          const isCommission = accounting.pay_type === 'commission';
          const liveCaseAllowance = isCommission ? 0 : Number(salaryCaseAllowanceByUser[user.id] || 0);
          const savedCaseAllowance = Number(saved.caseAllowance?.bonus || saved.payroll_snapshot?.caseAllowance?.bonus || 0);
          // 잠긴(지급완료) 월만 안건 수당 유지 — 미잠금/신규는 0(제외).
          const caseAllowance = (isCommission || !userLocked) ? 0 : (savedCaseAllowance || liveCaseAllowance);
          const contractAward = payrollContractAwardAmount(payroll);
          const videoProductionIncome = Number(payroll.video_production?.total_amount || 0);
          const externalVideoProductionIncome = !isCommission && isExternalVideoProductionAssignee(payroll.user || user)
            ? videoProductionIncome
            : 0;
          const externalVideoProductionWithholding = calculateVideoProductionWithholding(externalVideoProductionIncome);
          const manualExtraPay = parseMoney(saved.extraPay);
          const commExtraRaw = Array.isArray(saved.commExtras)
            ? saved.commExtras.reduce((sum: number, item: any) => sum + parseMoney(item?.amount), 0)
            : 0;
          const manualDeduction = insuranceDeduction + parseMoney(saved.extraDeduction);
          const commDeductionRaw = Array.isArray(saved.commDeductions)
            ? saved.commDeductions.reduce((sum: number, item: any) => sum + parseMoney(item?.amount), 0)
            : 0;
          const deduction = manualDeduction
            + Number(s.unpaid_leave_deduction || 0)
            + Number(payroll.joining_settlement?.base_deduction || 0)
            + Number(payroll.termination_settlement?.base_deduction || 0)
            + Number(payroll.termination_settlement?.leave_deduction || 0)
            + commDeductionRaw;
          const terminationLeavePayout = Number(payroll.termination_settlement?.leave_payout || 0);
          // 잠긴 월만 신 안건수당 유지 — 미잠금/신규는 0.
          const lawitgoNewSettlement = userLocked
            ? (payroll.lawitgo_new_settlements || []).reduce((sum: number, item: any) => sum + (Number(item.amount) || 0), 0)
            : 0;

          let rowBasePay = basePay;
          let rowPerformanceBonus = performanceBonus;
          let rowCaseAllowance = caseAllowance;
          let rowContractAward = contractAward;
          let rowExtraPay = manualExtraPay + commExtraRaw + terminationLeavePayout + externalVideoProductionIncome;
          let rowDeduction = deduction + externalVideoProductionWithholding;
          const calculatedTotalPay = rowBasePay - rowDeduction + rowPerformanceBonus + rowCaseAllowance + rowContractAward + rowExtraPay + lawitgoNewSettlement;
          let totalPay = isNetSalary
            ? (userLocked ? savedPayrollNetPay(saved.net_pay ?? saved.payroll_snapshot?.manual?.net_pay) : null) ?? Math.round(calculatedTotalPay)
            : payrollMoney(calculatedTotalPay, month);

          if (isCommission) {
            const rate = Number(accounting.commission_rate || 0);
            const normalRecords = (payroll.records || []).filter((r: any) => r.type !== '매수신청대리');
            const normalSupply = normalRecords.reduce((sum: number, r: any) => sum + (Number(r.supply_amount) || vatSupplyAmount(r.amount, month)), 0);
            // 당월 부분환불액(공급가)만 차감. 당월 전액환불은 확정매출/records에 없어 자동 제외.
            const normalRefundSupply = normalRecords
              .reduce((sum: number, r: any) => sum + vatSupplyAmount(Number(r.refund_amount) || 0, month), 0);
            const netNormalSales = normalSupply - normalRefundSupply;
            const commissionAmount = truncMoney(netNormalSales * rate / 100);
            const proxyIncome = (payroll.records || [])
              .filter((r: any) => r.type === '매수신청대리')
              .reduce((sum: number, r: any) => {
                const payrollAmount = vatSupplyAmount(r.amount || 0, month) - (Number(r.proxy_cost) || 0);
                return sum + Math.max(payrollAmount, 0);
              }, 0);
            const extraDetails = Array.isArray(saved.commExtras)
              ? saved.commExtras.map((item: any) => {
                  const raw = parseMoney(item?.amount);
                  return {
                    raw,
                    afterRate: item?.skipRate ? raw : truncMoney(raw * rate / 100),
                    skipTax: !!item?.skipTax,
                  };
                })
              : [];
            const preTaxDeductions = Array.isArray(saved.commDeductions)
              ? saved.commDeductions
                  .filter((item: any) => item?.isFood || item?.skipTax)
                  .reduce((sum: number, item: any) => sum + parseMoney(item?.amount), 0)
              : 0;
            const otherDeductions = Array.isArray(saved.commDeductions)
              ? saved.commDeductions
                  .filter((item: any) => !item?.isFood && !item?.skipTax)
                  .reduce((sum: number, item: any) => sum + parseMoney(item?.amount), 0)
              : 0;
            const taxableExtraIncome = extraDetails
              .filter((item: any) => !item.skipTax)
              .reduce((sum: number, item: any) => sum + item.afterRate, 0);
            const taxExemptIncome = extraDetails
              .filter((item: any) => item.skipTax)
              .reduce((sum: number, item: any) => sum + item.afterRate, 0);
            const positionAllowanceIncome = month >= '2026-08' ? positionAllowance : 0;
            const settlement = calculateFreelancerSettlement({
              // 신 안건수당은 기존 정산수익 구성에 그대로 두고, 새 합산 대상은 계약포상만이다.
              settlementIncome: commissionAmount + proxyIncome + positionAllowanceIncome + lawitgoNewSettlement,
              contractAward,
              videoProductionIncome,
              taxableExtraIncome,
              taxExemptIncome,
              preTaxDeduction: preTaxDeductions,
              postTaxDeduction: otherDeductions,
            });
            rowBasePay = commissionAmount + proxyIncome + positionAllowanceIncome; // 신 안건수당은 별도 열에 표시
            rowPerformanceBonus = 0;
            rowCaseAllowance = caseAllowance;
            rowContractAward = settlement.contractAward;
            rowExtraPay = settlement.videoProductionIncome + settlement.taxableExtraIncome + settlement.taxExemptIncome;
            rowDeduction = settlement.preTaxDeduction + settlement.withholdingTax + settlement.postTaxDeduction;
            const lockedSavedNetPay = userLocked
              ? savedPayrollNetPay(saved.net_pay ?? saved.payroll_snapshot?.manual?.net_pay)
              : null;
            const legacyLockedNetPay = userLocked && lockedSavedNetPay === null
              ? calculateFreelancerSettlement({
                  settlementIncome: commissionAmount + proxyIncome + positionAllowanceIncome + lawitgoNewSettlement,
                  videoProductionIncome,
                  taxableExtraIncome,
                  taxExemptIncome,
                  preTaxDeduction: preTaxDeductions,
                  postTaxDeduction: otherDeductions,
                }).netPay
              : null;
            totalPay = payrollMoney(
              userLocked
                ? (lockedSavedNetPay ?? legacyLockedNetPay ?? settlement.netPay)
                : settlement.netPay,
              month,
            );
          }

          const withholdingSettlements = normalizeWithholdingSettlements(
            saved.withholdingSettlements ?? saved.payroll_snapshot?.manual?.withholdingSettlements,
          );
          const withholdingAdjustment = withholdingSettlementAdjustment(withholdingSettlements);
          // 개인 정산서와 동일하게 음수 정산은 당월 지급액 0원, 차액은 익월 이월로 표시한다.
          // 저장 net_pay는 위에서 음수 원값을 유지하므로 이월 원장 계산에는 영향이 없다.
          const displayedTotalPay = isCommission || isNetSalary ? Math.max(totalPay, 0) : totalPay;
          const carryoverAmount = isCommission || isNetSalary ? Math.max(-totalPay, 0) : 0;

          return {
            user_id: user.id,
            branch: displayBranchName(payroll.user?.branch || user.branch || '', payroll.user?.department || user.department || ''),
            department: payroll.user?.department || user.department || '',
            name: payroll.user?.name || user.name,
            position: payroll.user?.position_title || user.position_title || '',
            pay_type: isCommission ? '비율제' : isNetSalary ? '급여제 (세후 고정)' : '급여제',
            base_pay: rowBasePay,
            salary,
            position_allowance: positionAllowance,
            performance_bonus: rowPerformanceBonus,
            case_allowance: rowCaseAllowance,
            lawitgo_new_settlement: lawitgoNewSettlement,
            contract_award: rowContractAward,
            extra_pay: rowExtraPay,
            deduction: rowDeduction,
            total_pay: displayedTotalPay,
            carryover_amount: carryoverAmount,
            withholding_settlements: withholdingSettlements,
            withholding_adjustment: withholdingAdjustment,
            actual_transfer: actualTransferAmount(displayedTotalPay, withholdingSettlements),
          } satisfies PayrollListRow;
        } catch {
          return null;
        }
      }));

      setRows((loaded.filter(Boolean) as PayrollListRow[]).sort((a, b) => (
        bottomDepartmentSortIndex(a.department) - bottomDepartmentSortIndex(b.department)
        || branchSortIndex(a.branch) - branchSortIndex(b.branch)
        || a.branch.localeCompare(b.branch, 'ko')
        || a.department.localeCompare(b.department, 'ko')
        || a.name.localeCompare(b.name, 'ko')
      )));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [month, users]);

  const totals = useMemo(() => rows.reduce(
    (acc, row) => ({
      base_pay: acc.base_pay + row.base_pay,
      performance_bonus: acc.performance_bonus + row.performance_bonus,
      case_allowance: acc.case_allowance + row.case_allowance,
      lawitgo_new_settlement: acc.lawitgo_new_settlement + row.lawitgo_new_settlement,
      contract_award: acc.contract_award + row.contract_award,
      extra_pay: acc.extra_pay + row.extra_pay,
      deduction: acc.deduction + row.deduction,
      total_pay: acc.total_pay + row.total_pay,
      carryover_amount: acc.carryover_amount + row.carryover_amount,
      withholding_adjustment: acc.withholding_adjustment + row.withholding_adjustment,
      actual_transfer: acc.actual_transfer + row.actual_transfer,
    }),
    { base_pay: 0, performance_bonus: 0, case_allowance: 0, lawitgo_new_settlement: 0, contract_award: 0, extra_pay: 0, deduction: 0, total_pay: 0, carryover_amount: 0, withholding_adjustment: 0, actual_transfer: 0 }
  ), [rows]);

  const exportExcel = async () => {
    if (rows.length === 0) { alert('다운로드할 급여 내역이 없습니다.'); return; }

    const XLSX = await import('xlsx');
    const sheetRows = rows.map((row, i) => [
      i + 1,
      row.branch,
      row.name,
      row.position,
      row.pay_type,
      row.base_pay,
      row.performance_bonus,
      row.case_allowance,
      row.lawitgo_new_settlement,
      row.contract_award,
      row.extra_pay,
      row.deduction,
      row.total_pay,
      row.carryover_amount,
      row.withholding_adjustment,
      row.actual_transfer,
    ]);
    const sheetData = [
      ['전직원 급여 내역'],
      [`기준월: ${month}`, `작성일: ${new Date().toISOString().slice(0, 10)}`, `인원: ${rows.length}명`],
      [],
      ['No', '지사', '담당자', '직급', '정산유형', '급여', '성과금', '안건 수당', '신 안건수당', '계약포상', '기타지급', '공제', '당월 급여 실지급(A)', '익월 이월', '원천세 정산(B)', '실제 이체액(A+B)'],
      ...sheetRows,
      [],
      ['합계', '', '', '', '', totals.base_pay, totals.performance_bonus, totals.case_allowance, totals.lawitgo_new_settlement, totals.contract_award, totals.extra_pay, totals.deduction, totals.total_pay, totals.carryover_amount, totals.withholding_adjustment, totals.actual_transfer],
    ];

    const ws = XLSX.utils.aoa_to_sheet(sheetData);
    ws['!cols'] = [
      { wch: 6 }, { wch: 14 }, { wch: 12 }, { wch: 12 }, { wch: 10 },
      { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 22 }, { wch: 14 }, { wch: 14 }, { wch: 14 }, { wch: 20 }, { wch: 18 }, { wch: 18 }, { wch: 20 },
    ];
    const firstDataRow = 5;
    const totalRow = firstDataRow + sheetRows.length + 1;
    for (let r = firstDataRow; r <= totalRow; r += 1) {
      ['F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P'].forEach((col) => {
        const cell = ws[`${col}${r}`];
        if (cell) cell.z = '#,##0';
      });
    }

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, '전직원 급여');
    const settlementRows = rows.flatMap(row => row.withholding_settlements.map(item => [
      month,
      row.branch,
      row.name,
      row.position,
      item.category,
      item.type,
      item.amount < 0 ? '환급' : '추징',
      item.amount,
      -item.amount,
      withholdingSettlementAccountTag(item.amount),
      item.memo || '',
    ]));
    if (settlementRows.length > 0) {
      const settlementSheet = XLSX.utils.aoa_to_sheet([
        ['원천세 정산 내역'],
        [],
        [],
        ['기준월', '지사', '담당자', '직급', '구분', '세목', '처리', '세무대장 금액', '이체 조정(B)', '계정 태그', '메모'],
        ...settlementRows,
      ]);
      settlementSheet['!cols'] = [
        { wch: 11 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 14 },
        { wch: 9 }, { wch: 18 }, { wch: 18 }, { wch: 24 }, { wch: 24 },
      ];
      for (let rowNumber = 5; rowNumber < settlementRows.length + 5; rowNumber += 1) {
        ['H', 'I'].forEach(column => {
          const cell = settlementSheet[`${column}${rowNumber}`];
          if (cell) cell.z = '#,##0;[Red]-#,##0';
        });
      }
      XLSX.utils.book_append_sheet(wb, settlementSheet, '원천세 정산');
    }
    XLSX.writeFile(wb, `전직원_급여내역_${month}.xlsx`);
  };

  return (
    <div className="business-income-tab">
      {!canViewAllEmployeePayroll(currentUser) ? (
        <div className="bi-empty">전직원 급여 내역 열람 권한이 없습니다.</div>
      ) : (
      <>
      <div className="bi-head">
        <div className="bi-head-info">
          <FileText size={16} color="#1a73e8" />
          <strong>{month}</strong> 전직원 급여 내역
          <span className="bi-head-count">{rows.length}명</span>
        </div>
        <div className="bi-head-actions">
          <button className="btn btn-sm" onClick={load} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'drive-spin' : ''} /> 새로고침
          </button>
          <button className="btn btn-sm" onClick={exportExcel} disabled={loading || rows.length === 0} title="월별 전직원 급여 엑셀 다운로드">
            <Download size={13} /> 엑셀 저장
          </button>
        </div>
      </div>

      {loading ? (
        <div className="bi-empty">로딩중...</div>
      ) : rows.length === 0 ? (
        <div className="bi-empty">급여 내역이 없습니다.</div>
      ) : (
        <div className="bi-table-wrap">
          <table className="bi-table">
            <thead>
              <tr>
                <th style={{ width: 110 }}>지사</th>
                <th style={{ width: 110 }}>담당자</th>
                <th style={{ width: 110 }}>직급</th>
                <th style={{ width: 90 }}>유형</th>
                <th style={{ width: 120, textAlign: 'right' }}>급여</th>
                <th style={{ width: 120, textAlign: 'right' }}>성과금</th>
                <th style={{ width: 120, textAlign: 'right' }}>안건 수당</th>
                <th style={{ width: 150, textAlign: 'right' }}>신 안건수당</th>
                <th style={{ width: 120, textAlign: 'right' }}>계약포상</th>
                <th style={{ width: 120, textAlign: 'right' }}>기타/공제</th>
                <th style={{ width: 140, textAlign: 'right' }}>급여 실지급(A)</th>
                <th style={{ width: 140, textAlign: 'right' }}>원천세 정산(B)</th>
                <th style={{ width: 150, textAlign: 'right' }}>실제 이체액</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.user_id}>
                  <td>{row.branch || '-'}</td>
                  <td>{row.name}</td>
                  <td>{row.position || '-'}</td>
                  <td>{row.pay_type}</td>
                  <td style={{ textAlign: 'right' }}>{fmt(row.base_pay)}원</td>
                  <td style={{ textAlign: 'right' }}>{fmt(row.performance_bonus)}원</td>
                  <td style={{ textAlign: 'right' }}>{fmt(row.case_allowance)}원</td>
                  <td style={{ textAlign: 'right', color: row.lawitgo_new_settlement > 0 ? '#188038' : undefined }}>{fmt(row.lawitgo_new_settlement)}원</td>
                  <td style={{ textAlign: 'right' }}>{fmt(row.contract_award)}원</td>
                  <td style={{ textAlign: 'right' }}>{fmt(row.extra_pay - row.deduction)}원</td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>
                    {fmt(row.total_pay)}원
                    {row.carryover_amount > 0 && <small style={{ display: 'block', color: '#e65100', fontWeight: 400 }}>(이월 {fmt(row.carryover_amount)}원)</small>}
                  </td>
                  <td style={{ textAlign: 'right', color: row.withholding_adjustment >= 0 ? '#188038' : '#d93025' }}>
                    {row.withholding_adjustment > 0 ? '+' : ''}{fmt(row.withholding_adjustment)}원
                  </td>
                  <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(row.actual_transfer)}원</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="bi-total">
                <td colSpan={4} style={{ textAlign: 'right', fontWeight: 700 }}>합계</td>
                <td style={{ textAlign: 'right' }}>{fmt(totals.base_pay)}원</td>
                <td style={{ textAlign: 'right' }}>{fmt(totals.performance_bonus)}원</td>
                <td style={{ textAlign: 'right' }}>{fmt(totals.case_allowance)}원</td>
                <td style={{ textAlign: 'right', color: totals.lawitgo_new_settlement > 0 ? '#188038' : undefined }}>{fmt(totals.lawitgo_new_settlement)}원</td>
                <td style={{ textAlign: 'right' }}>{fmt(totals.contract_award)}원</td>
                <td style={{ textAlign: 'right' }}>{fmt(totals.extra_pay - totals.deduction)}원</td>
                <td style={{ textAlign: 'right', fontWeight: 700 }}>
                  {fmt(totals.total_pay)}원
                  {totals.carryover_amount > 0 && <small style={{ display: 'block', color: '#e65100', fontWeight: 400 }}>(이월 {fmt(totals.carryover_amount)}원)</small>}
                </td>
                <td style={{ textAlign: 'right', color: totals.withholding_adjustment >= 0 ? '#188038' : '#d93025' }}>
                  {totals.withholding_adjustment > 0 ? '+' : ''}{fmt(totals.withholding_adjustment)}원
                </td>
                <td style={{ textAlign: 'right', fontWeight: 700 }}>{fmt(totals.actual_transfer)}원</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      </>
      )}
    </div>
  );
}
