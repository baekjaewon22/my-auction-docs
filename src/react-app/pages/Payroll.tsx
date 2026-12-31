import { useEffect, useState, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuthStore } from '../store';
import type { User } from '../types';
import { useBranches } from '../hooks/useBranches';
import Select from '../components/Select';
import BusinessIncomeTab from '../components/BusinessIncomeTab';
import EmployeeBonusTab from '../components/EmployeeBonusTab';
import EmployeePayrollListTab from '../components/EmployeePayrollListTab';
import { Receipt, Camera } from 'lucide-react';
import withholdingCalculatorHtml from '../assets/freelancer-withholding-calculator.html?raw';
import { normalizeBranchName, sameBranchName } from '../lib/branchAliases';
import { findUserOption, groupUserOptions } from '../lib/userSelectOptions';
import {
  isContractAwardMonth,
  payrollContractAwardAmount,
  payrollContractAwardPeriodLabel,
} from '../lib/contractAwardUi';
import { refundApprovalMonth } from '../../shared/refund-recovery';
import {
  buildRequiredPayrollDeductions,
  canonicalizePayrollDeductions,
} from '../../shared/payroll-deductions';
import { salaryPaymentBasis } from '../../shared/salary-payment-basis';
import {
  actualTransferAmount,
  normalizeWithholdingSettlements,
  withholdingSettlementAdjustment,
  type WithholdingSettlementCategory,
  type WithholdingSettlementItem,
} from '../../shared/withholding-settlement';
import { calculateFreelancerSalesIncome, calculateFreelancerSettlement } from '../../shared/freelancer-settlement';
import {
  calculateVideoProductionWithholding,
  isExternalVideoProductionAssignee,
} from '../../shared/video-production';
import {
  canEditPayrollInternalMemo,
  canViewPayrollInternalMemo,
} from '../../shared/payroll-internal-memo-access';

function fmtWon(n: number): string { return n.toLocaleString('ko-KR') + '원'; }
function truncMoney(n: number): number { return Math.trunc((Number(n) || 0) / 10) * 10; }
function payrollMoney(n: number, month: string): number {
  return /^\d{4}-\d{2}$/.test(month) && month >= '2026-06'
    ? truncMoney(n)
    : Math.round(Number(n) || 0);
}
const CASE_ALLOWANCE_LIVE_FROM = '2026-06';
function shouldUseLiveCaseAllowance(month: string): boolean {
  return /^\d{4}-\d{2}$/.test(month) && month >= CASE_ALLOWANCE_LIVE_FROM;
}
function vatSupplyAmount(n: number, month: string): number { return payrollMoney((Number(n) || 0) * 10 / 11, month); }
function toMoneyDisplay(val: string): string {
  const num = val.replace(/[^0-9]/g, '');
  return num ? Number(num).toLocaleString('ko-KR') : '';
}
function fromMoneyDisplay(val: string): string {
  return val.replace(/[^0-9]/g, '');
}

function savedPayrollNetPay(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? amount : null;
}

function formatInternalMemoUpdatedAt(value: string): string {
  if (!value) return '';
  const hasTimeZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value);
  const normalized = value.includes('T') ? value : value.replace(' ', 'T');
  const date = new Date(hasTimeZone ? normalized : `${normalized}Z`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

type WithholdingSettlementDraft = {
  type: string;
  category: WithholdingSettlementCategory;
  direction: 'refund' | 'collection';
  amount: string;
  memo: string;
};

type WithholdingCalculatorResult = {
  R: number; G: number; C: number; W: number; B: number; T: number;
  income: number; local: number; T0: number; A: number; F: number; P: number;
  S: number; E: number; SYS_TAX: number; L: number;
  payrollDeduction: number; payrollTax: number; payrollExtra: number; payrollCheck: number;
};

const WITHHOLDING_CALCULATOR_MEMO_START = '[프리랜서 원천세 조정 계산기]';
const WITHHOLDING_CALCULATOR_MEMO_END = '[/프리랜서 원천세 조정 계산기]';

function buildWithholdingCalculatorMemo(name: string, month: string, result: WithholdingCalculatorResult): string {
  const money = (value: number) => `${Math.trunc(value).toLocaleString('ko-KR')}원`;
  return [
    WITHHOLDING_CALCULATOR_MEMO_START,
    `대상: ${name} · ${month.replace('-', '년 ')}월`,
    `입력 기준: 세전급여 G ${money(result.G)} / 근로자 4대보험 E ${money(result.E)} / 회사 4대보험 C ${money(result.C)} / 합계 S ${money(result.S)}${result.L ? ` / 근소세 L ${money(result.L)}` : ' / 근소세 없음'}`,
    `추가 정산 항목: tax / 원천징수 면제 ✓ / 비율 면제 ✓ / ${money(result.payrollExtra)} 추가`,
    `추가 공제 항목: tax 근소세 / 세전 공제(비과세 처리) / ${money(result.payrollDeduction)} 공제`,
    `전산 산식: R ${money(result.R)} - SYS_TAX ${money(result.SYS_TAX)} + A ${money(result.A)} - S ${money(result.S)}${result.L ? ` - L ${money(result.L)}` : ''} = F ${money(result.F)}`,
    `급여정산서 검산: R ${money(result.R)} + tax ${money(result.payrollExtra)} - tax 근소세 ${money(result.payrollDeduction)} - 재계산 원천세 ${money(result.payrollTax)} = ${money(result.payrollCheck)}`,
    `원천세 신고: 지급액 B ${money(result.B)} / 소득세 ${money(result.income)} / 지방소득세 ${money(result.local)} / 합계 T ${money(result.T)}`,
    `참고: 회사부담 4대보험 C ${money(result.C)} / 급여 실지급 W ${money(result.W)} / 프리랜서분 P ${money(result.P)}`,
    WITHHOLDING_CALCULATOR_MEMO_END,
  ].join('\n');
}

function mergeWithholdingCalculatorMemo(current: string, block: string): string {
  const start = current.indexOf(WITHHOLDING_CALCULATOR_MEMO_START);
  const end = current.indexOf(WITHHOLDING_CALCULATOR_MEMO_END);
  if (start >= 0 && end >= start) {
    return `${current.slice(0, start)}${block}${current.slice(end + WITHHOLDING_CALCULATOR_MEMO_END.length)}`.trim();
  }
  return [current.trim(), block].filter(Boolean).join('\n\n');
}

function withholdingCalculatorPrefill(data: any, month: string): { revenue: number; systemTax: number } | null {
  if (!data || data.accounting?.pay_type !== 'commission') return null;
  const rate = Number(data.accounting?.commission_rate) || 0;
  const salesIncome = calculateFreelancerSalesIncome(data.records || [], rate, month);
  // 계산기의 R은 급여정산서 "담당자 정산 > 수입 금액(매출 × 비율)"과 정확히 맞춘다.
  // 매수신청대리·직급수당·성과금·영상제작비 등 별도 지급 항목은 포함하지 않는다.
  const revenue = salesIncome.commissionIncome;
  const settlement = calculateFreelancerSettlement({
    settlementIncome: revenue,
  });
  return { revenue, systemTax: settlement.withholdingTax };
}

function signedWon(amount: number): string {
  const value = Math.trunc(Number(amount) || 0);
  return `${value >= 0 ? '+' : '-'}${Math.abs(value).toLocaleString('ko-KR')}원`;
}

function WithholdingSettlementBlock({ items, payrollNetPay }: {
  items: WithholdingSettlementItem[];
  payrollNetPay: number;
}) {
  if (items.length === 0) return null;
  const adjustment = withholdingSettlementAdjustment(items);
  const actualTransfer = actualTransferAmount(payrollNetPay, items);

  return (
    <section className="withholding-settlement-output" aria-label="원천세 정산" data-audience="employee-output">
      <div className="withholding-settlement-heading">
        <strong>원천세 정산</strong>
        <span>이미 납부한 소득세·지방소득세의 정산 환급분입니다.</span>
      </div>
      <div className="withholding-settlement-rows">
        {items.map((item, index) => {
          const paymentAdjustment = -item.amount;
          return (
            <div className="withholding-settlement-row" key={`${item.category}-${item.type}-${index}`}>
              <span>
                {item.category} {item.type} {item.amount < 0 ? '환급' : '추징'}
                {item.memo && <small>{item.memo}</small>}
              </span>
              <strong className={paymentAdjustment >= 0 ? 'positive' : 'negative'}>{signedWon(paymentAdjustment)}</strong>
            </div>
          );
        })}
        <div className="withholding-settlement-row subtotal">
          <span>정산 합계 (B)</span>
          <strong className={adjustment >= 0 ? 'positive' : 'negative'}>{signedWon(adjustment)}</strong>
        </div>
        <div className="withholding-settlement-transfer">
          <span>▶ 실제 이체액 (A + B)</span>
          <strong>{actualTransfer.toLocaleString('ko-KR')}원</strong>
        </div>
      </div>
    </section>
  );
}

function defaultPayrollMonth(): string {
  const kst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  let year = kst.getUTCFullYear();
  let monthIndex = kst.getUTCMonth();
  const day = kst.getUTCDate();
  if (day <= 15) {
    monthIndex -= 1;
    if (monthIndex < 0) {
      monthIndex = 11;
      year -= 1;
    }
  }
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
}

type PayrollTab = 'payroll' | 'summary' | 'branch' | 'business_income' | 'employee_bonus' | 'employee_payroll_list';

const PAYROLL_BRANCH_SELECTOR = [
  { label: '의정부본사', value: '의정부본사', meta: '본사 정산' },
  { label: '서초지사', value: '서초지사', meta: '지사 정산' },
  { label: '대전지사', value: '대전지사', meta: '지사 정산' },
  { label: '부산지사', value: '부산지사', meta: '지사 정산' },
  { label: '본사관리', value: '본사관리', meta: '관리 조직' },
  { label: '전체', value: '', meta: '전체 지사' },
];
const PAYROLL_EXTRA_IDS = ['2b6b3606-e425-4361-a115-9283cfef842f'];

export default function Payroll({ initialTab = 'payroll', requireBranchSelection = false }: { initialTab?: PayrollTab; requireBranchSelection?: boolean }) {
  const { user: currentUser } = useAuthStore();
  const canAccessBusinessIncome = !!currentUser && ['master', 'ceo', 'accountant'].includes(currentUser.role);
  const canEditPayroll = !!currentUser && ['master', 'ceo', 'accountant', 'accountant_asst'].includes(currentUser.role);
  const canLockPayroll = !!currentUser && ['master', 'accountant'].includes(currentUser.role);
  const canUnlockPayroll = !!currentUser && ['master', 'accountant'].includes(currentUser.role);
  const canResolveRefundRecovery = canUnlockPayroll;
  const canViewInternalMemo = canViewPayrollInternalMemo(currentUser);
  const canUseWithholdingCalculator = !!currentUser && ['master', 'ceo', 'accountant'].includes(currentUser.role);
  const canEditInternalMemo = canEditPayrollInternalMemo(currentUser);
  const [searchParams, setSearchParams] = useSearchParams();
  const { branches: BRANCHES } = useBranches();
  const [users, setUsers] = useState<User[]>([]);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [selectedMonth, setSelectedMonth] = useState(defaultPayrollMonth);
  const [filterBranch, setFilterBranch] = useState('');
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState<PayrollTab>(
    initialTab === 'business_income' && !canAccessBusinessIncome ? 'payroll' : initialTab,
  );

  // 회계 수동 입력 필드
  const [deduction, setDeduction] = useState('0');
  const [extraPay, setExtraPay] = useState('0');
  const [extraLabel, setExtraLabel] = useState('');
  const [extraDeduction, setExtraDeduction] = useState('0');
  const [extraDeductionLabel, setExtraDeductionLabel] = useState('');
  const [cardUsage, setCardUsage] = useState(0);
  // 추가 정산/공제 (동적 배열 — 급여제/비율제 공통)
  // 비율제: skipTax=원천세면제, skipRate=비율면제
  const [commExtras, setCommExtras] = useState<{ label: string; amount: string; skipTax?: boolean; skipRate?: boolean }[]>([]);
  const [commDeductions, setCommDeductions] = useState<{ label: string; amount: string; isFood?: boolean; skipTax?: boolean; sourceId?: string }[]>([]);
  const [withholdingSettlementDrafts, setWithholdingSettlementDrafts] = useState<WithholdingSettlementDraft[]>([]);
  const [isLocked, setIsLocked] = useState(false);
  const [lockedNetPay, setLockedNetPay] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [refundRecoveryResolved, setRefundRecoveryResolved] = useState(false);
  const [internalMemo, setInternalMemo] = useState('');
  const [savedInternalMemo, setSavedInternalMemo] = useState('');
  const [internalMemoMeta, setInternalMemoMeta] = useState<{ updated_at: string; updated_by_name: string } | null>(null);
  const [internalMemoLoading, setInternalMemoLoading] = useState(false);
  const [internalMemoSaving, setInternalMemoSaving] = useState(false);
  const [internalMemoLoadError, setInternalMemoLoadError] = useState('');
  const [internalMemoSaveError, setInternalMemoSaveError] = useState('');
  const [internalMemoNotice, setInternalMemoNotice] = useState('');
  const [internalMemoReloadKey, setInternalMemoReloadKey] = useState(0);
  const [withholdingCalculatorOpen, setWithholdingCalculatorOpen] = useState(false);
  const [withholdingCalculatorMinimized, setWithholdingCalculatorMinimized] = useState(false);
  // 안건 수당 (외부 사건 수신 — 2개월 단위 짝수월에만 지급)
  const [caseAllowance, setCaseAllowance] = useState<{ total_fee_raw: number; total_fee_adjusted: number; case_count: number; bonus: number; period_label: string; case_allowance_excluded?: boolean; case_allowance_exclusion_reason?: string | null } | null>(null);

  // 지사별 합산
  const [branchData, setBranchData] = useState<any[]>([]);
  const [branchLoading, setBranchLoading] = useState(false);

  const commissionNetRef = useRef(0);
  const internalMemoRequestRef = useRef(0);
  const withholdingCalculatorFrameRef = useRef<HTMLIFrameElement>(null);
  const printRef = useRef<HTMLDivElement>(null);
  const summaryRef = useRef<HTMLDivElement>(null);
  const branchRef = useRef<HTMLDivElement>(null);
  const loadedPayrollMatchesSelection = !!data
    && String(data.user?.id || '') === selectedUserId
    && String(data.month || '') === selectedMonth;

  useEffect(() => {
    api.users.list().then(res => setUsers(res.users)).catch(() => {});
  }, []);

  useEffect(() => {
    setTab(initialTab === 'business_income' && !canAccessBusinessIncome ? 'payroll' : initialTab);
  }, [canAccessBusinessIncome, initialTab]);

  useEffect(() => {
    const requestId = ++internalMemoRequestRef.current;
    setInternalMemo('');
    setSavedInternalMemo('');
    setInternalMemoMeta(null);
    setInternalMemoLoadError('');
    setInternalMemoSaveError('');
    setInternalMemoNotice('');
    setInternalMemoSaving(false);

    if (!canViewInternalMemo || !selectedUserId || !loadedPayrollMatchesSelection) {
      setInternalMemoLoading(false);
      return;
    }

    setInternalMemoLoading(true);
    api.payroll.getInternalMemo(selectedUserId, selectedMonth)
      .then(({ memo }) => {
        if (requestId !== internalMemoRequestRef.current) return;
        const content = memo?.content || '';
        setInternalMemo(content);
        setSavedInternalMemo(content);
        setInternalMemoMeta(memo ? {
          updated_at: memo.updated_at,
          updated_by_name: memo.updated_by_name,
        } : null);
      })
      .catch((error: unknown) => {
        if (requestId !== internalMemoRequestRef.current) return;
        setInternalMemoLoadError(error instanceof Error ? error.message : '내부 메모를 불러오지 못했습니다.');
      })
      .finally(() => {
        if (requestId === internalMemoRequestRef.current) setInternalMemoLoading(false);
      });
  }, [canViewInternalMemo, internalMemoReloadKey, loadedPayrollMatchesSelection, selectedMonth, selectedUserId]);

  useEffect(() => {
    if (!requireBranchSelection) return;
    const branchParam = searchParams.get('branch');
    if (branchParam === null) return;
    const nextBranch = branchParam === '__all' ? '' : normalizeBranchName(branchParam) || branchParam;
    setFilterBranch(nextBranch);
    setSelectedUserId('');
    setData(null);
  }, [requireBranchSelection, searchParams]);

  const refundRecoveryId = searchParams.get('refund_recovery') || '';
  const refundRecoveryUserId = searchParams.get('user_id') || '';
  const refundRecoveryMonth = refundApprovalMonth(searchParams.get('month'));

  useEffect(() => {
    if (!refundRecoveryId || !refundRecoveryUserId || !refundRecoveryMonth || users.length === 0) return;
    if (!users.some(u => u.id === refundRecoveryUserId)) return;
    setFilterBranch('');
    setSelectedMonth(refundRecoveryMonth);
    setSelectedUserId(refundRecoveryUserId);
    setTab('payroll');
  }, [refundRecoveryId, refundRecoveryMonth, refundRecoveryUserId, users]);

  const loadPayroll = async () => {
    if (!selectedUserId) return;
    setLoading(true);
    try {
      const [res, cardRes] = await Promise.all([
        api.payroll.get(selectedUserId, selectedMonth),
        api.card.userTotal(selectedUserId, selectedMonth),
      ]);
      setData(res);
      setCardUsage(cardRes.total || 0);
      setDeduction('0');
      setExtraPay('0');
      setExtraLabel('');
      setExtraDeduction('0');
      setExtraDeductionLabel('');
      setCommExtras([]);
      setCommDeductions([]);
      setWithholdingSettlementDrafts([]);
      setIsLocked(!!res.payroll_save?.locked);
      setLockedNetPay(res.payroll_save?.locked
        ? savedPayrollNetPay(res.payroll_snapshot?.manual?.net_pay)
        : null);
      // 저장 데이터 로드
      const period = res.period_label || selectedMonth;
      let snapshotCaseAllowance = res.payroll_snapshot?.caseAllowance || null;
      let loadedIsLocked = !!res.payroll_save?.locked;
      try {
        const saveRes = await api.payroll.getSave(selectedUserId, period);
        if (saveRes.save) {
          const sd = JSON.parse(saveRes.save.data || '{}');
          snapshotCaseAllowance = sd.payroll_snapshot?.caseAllowance || snapshotCaseAllowance;
          setDeduction(sd.deduction ?? '0');
          setExtraPay(sd.extraPay ?? '0');
          setExtraLabel(sd.extraLabel ?? '');
          setExtraDeduction(sd.extraDeduction ?? '0');
          setExtraDeductionLabel(sd.extraDeductionLabel ?? '');
          setCommExtras(Array.isArray(sd.commExtras) ? sd.commExtras : []);
          setCommDeductions(Array.isArray(sd.commDeductions) ? sd.commDeductions : []);
          const savedSettlements = normalizeWithholdingSettlements(
            sd.withholdingSettlements ?? sd.payroll_snapshot?.manual?.withholdingSettlements,
          );
          setWithholdingSettlementDrafts(savedSettlements.map(item => ({
            type: item.type,
            category: item.category,
            direction: item.amount < 0 ? 'refund' : 'collection',
            amount: String(Math.abs(item.amount)),
            memo: item.memo || '',
          })));
          setIsLocked(!!saveRes.save.locked);
          loadedIsLocked = !!saveRes.save.locked;
          setLockedNetPay(saveRes.save.locked
            ? savedPayrollNetPay(sd.net_pay ?? sd.payroll_snapshot?.manual?.net_pay)
            : null);
        }
      } catch { /* 저장 없음 */ }

      // 잠긴 스냅샷은 그대로 두고, 확정 취소된 정산에만 최신 자동 세후공제를 병합한다.
      if (!loadedIsLocked) {
        const requiredDeductions = buildRequiredPayrollDeductions({
          refundRecoveries: res.refund_recoveries || [],
          carryoverDeduction: res.carryover_deduction || null,
        });
        setCommDeductions(prev => canonicalizePayrollDeductions(prev, requiredDeductions));
      }

      // 안건 수당 — 짝수월에만 (예: 4월 → 3~4월 합계)
      try {
        if (snapshotCaseAllowance && (!shouldUseLiveCaseAllowance(selectedMonth) || Number(snapshotCaseAllowance.bonus || 0) > 0)) {
          setCaseAllowance(snapshotCaseAllowance);
        } else if (res.is_payout_month) {
          const [y, mStr] = selectedMonth.split('-');
          const m = parseInt(mStr, 10);
          const mdPeriod = `${y}-${String(m - 1).padStart(2, '0')}_${String(m).padStart(2, '0')}`;
          const bonusRes = await api.cases.bonusSummary(
            mdPeriod,
            res.is_commission ? undefined : { salary_only_month: selectedMonth },
          );
          const mine = bonusRes.summary.find((x: any) => x.consultant_user_id === selectedUserId);
          setCaseAllowance({
            total_fee_raw: mine?.total_fee_raw || 0,
            total_fee_adjusted: mine?.total_fee_adjusted || mine?.total_fee || 0,
            case_count: mine?.cnt || 0,
            bonus: mine?.bonus || 0,
            period_label: bonusRes.period_label,
            case_allowance_excluded: !!mine?.case_allowance_excluded,
            case_allowance_exclusion_reason: mine?.case_allowance_exclusion_reason || null,
          });
        } else {
          setCaseAllowance(null);
        }
      } catch { setCaseAllowance(null); }
    } catch (err: any) { alert(err.message); }
    finally { setLoading(false); }
  };

  const handleSavePayroll = async () => {
    if (!canEditPayroll || !data || !selectedUserId) return;
    setSaving(true);
    try {
      const period = data.period_label || selectedMonth;
      const withholdingSettlements = withholdingSettlementDrafts.flatMap((item): WithholdingSettlementItem[] => {
        const amount = Math.trunc(Number(item.amount.replace(/[^0-9]/g, '')) || 0);
        if (amount <= 0) return [];
        return [{
          type: item.type.trim() || '소득세',
          category: item.category,
          amount: item.direction === 'refund' ? -amount : amount,
          ...(item.memo.trim() ? { memo: item.memo.trim() } : {}),
        }];
      });
      const isCommissionPay = (data?.accounting?.pay_type || 'salary') === 'commission';
      const netPayForSettle = isCommissionPay ? commissionNetRef.current : salaryNetPay;
      const manualData = { deduction, extraPay, extraLabel, extraDeduction, extraDeductionLabel, commExtras, commDeductions, withholdingSettlements, caseAllowance, net_pay: netPayForSettle, settle_month: selectedMonth };
      await api.payroll.save({
        user_id: selectedUserId,
        period,
        pay_type: data.accounting?.pay_type || 'salary',
        data: {
          ...manualData,
          payroll_snapshot: {
            version: 1,
            saved_at: new Date().toISOString(),
            period,
            month: selectedMonth,
            response: data,
            caseAllowance,
            manual: manualData,
          },
        },
      });
      alert('저장되었습니다.');
    } catch (err: any) { alert(err.message); }
    finally { setSaving(false); }
  };

  const handleSaveInternalMemo = async () => {
    if (
      !canEditInternalMemo
      || !selectedUserId
      || !loadedPayrollMatchesSelection
      || internalMemoSaving
      || internalMemoLoading
      || !!internalMemoLoadError
      || internalMemo.length > 2000
    ) return;

    const requestId = ++internalMemoRequestRef.current;
    setInternalMemoSaving(true);
    setInternalMemoSaveError('');
    setInternalMemoNotice('');
    try {
      const { memo } = await api.payroll.saveInternalMemo({
        user_id: selectedUserId,
        period: selectedMonth,
        content: internalMemo,
      });
      if (requestId !== internalMemoRequestRef.current) return;
      const content = memo?.content || '';
      setInternalMemo(content);
      setSavedInternalMemo(content);
      setInternalMemoMeta(memo ? {
        updated_at: memo.updated_at,
        updated_by_name: memo.updated_by_name,
      } : null);
      setInternalMemoNotice(memo ? '내부 메모를 저장했습니다.' : '내부 메모를 비웠습니다.');
    } catch (error: unknown) {
      if (requestId !== internalMemoRequestRef.current) return;
      setInternalMemoSaveError(error instanceof Error ? error.message : '내부 메모를 저장하지 못했습니다.');
    } finally {
      if (requestId === internalMemoRequestRef.current) setInternalMemoSaving(false);
    }
  };

  useEffect(() => {
    if (!withholdingCalculatorOpen) return;
    const handleCalculatorApply = async (event: MessageEvent) => {
      if (event.source !== withholdingCalculatorFrameRef.current?.contentWindow) return;
      if (event.data?.type !== 'payroll-withholding-calculator:apply') return;
      if (!canEditInternalMemo) {
        alert('현재 권한은 내부 정산메모를 수정할 수 없습니다.');
        return;
      }
      if (!selectedUserId || !loadedPayrollMatchesSelection || !data?.user?.name) {
        alert('적용할 담당자의 급여정산서를 먼저 불러와 주세요.');
        return;
      }
      const expectedContextKey = `${selectedUserId}:${selectedMonth}`;
      if (event.data.contextKey !== expectedContextKey) {
        alert('다른 담당자 또는 정산월에서 계산한 결과입니다. 계산기를 닫고 현재 급여정산서에서 다시 열어 주세요.');
        return;
      }
      if (internalMemoLoading || internalMemoSaving || internalMemoLoadError) {
        alert('내부 정산메모를 불러온 뒤 다시 적용해 주세요.');
        return;
      }
      const result = event.data.result as WithholdingCalculatorResult;
      const currentPrefill = withholdingCalculatorPrefill(data, selectedMonth);
      if (!currentPrefill || result.R !== currentPrefill.revenue || result.SYS_TAX !== currentPrefill.systemTax) {
        alert('현재 급여정산서의 수입금액 또는 전산 원천세와 계산 결과가 다릅니다. 급여자료를 다시 불러와 주세요.');
        return;
      }
      const block = buildWithholdingCalculatorMemo(String(data.user.name), selectedMonth, result);
      const content = mergeWithholdingCalculatorMemo(internalMemo, block);
      if (content.length > 2000) {
        alert('기존 내부 정산메모와 합치면 2,000자를 초과합니다. 기존 메모를 정리한 뒤 다시 적용해 주세요.');
        return;
      }
      setInternalMemoSaving(true);
      setInternalMemoSaveError('');
      setInternalMemoNotice('');
      try {
        const { memo } = await api.payroll.saveInternalMemo({ user_id: selectedUserId, period: selectedMonth, content });
        const savedContent = memo?.content || content;
        setInternalMemo(savedContent);
        setSavedInternalMemo(savedContent);
        setInternalMemoMeta(memo ? { updated_at: memo.updated_at, updated_by_name: memo.updated_by_name } : null);
        setInternalMemoNotice('계산 산식을 내부 정산메모에 적용하고 저장했습니다.');
        setWithholdingCalculatorOpen(false);
        setWithholdingCalculatorMinimized(false);
        setTimeout(() => document.getElementById('payroll-internal-memo-title')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 0);
      } catch (error: unknown) {
        setInternalMemoSaveError(error instanceof Error ? error.message : '내부 정산메모 적용에 실패했습니다.');
      } finally {
        setInternalMemoSaving(false);
      }
    };
    window.addEventListener('message', handleCalculatorApply);
    return () => window.removeEventListener('message', handleCalculatorApply);
  }, [canEditInternalMemo, data?.user?.name, internalMemo, internalMemoLoadError, internalMemoLoading, internalMemoSaving, loadedPayrollMatchesSelection, selectedMonth, selectedUserId, withholdingCalculatorOpen]);

  const handleLockPayroll = async () => {
    if (!canLockPayroll || !data || !selectedUserId) return;
    const period = data.period_label || selectedMonth;
    if (!confirm('이 급여정산을 확정하시겠습니까? 확정 후에는 수정할 수 없습니다.')) return;
    try {
      await api.payroll.lock({ user_id: selectedUserId, period });
      setIsLocked(true);
      alert('급여정산이 확정되었습니다.');
      await loadPayroll();
    } catch (err: any) { alert(err.message); }
  };

  const handleUnlockPayroll = async () => {
    if (!canUnlockPayroll || !data || !selectedUserId) return;
    const period = data.period_label || selectedMonth;
    if (!confirm('이 급여정산의 확정을 취소하시겠습니까?')) return;
    try {
      await api.payroll.unlock({ user_id: selectedUserId, period });
      setIsLocked(false);
      alert('확정취소되었습니다.');
      await loadPayroll();
    } catch (err: any) { alert(err.message); }
  };

  const handleCompleteRefundRecovery = async () => {
    if (!canResolveRefundRecovery || !refundRecoveryId || !refundRecoveryMonth) return;
    if (!confirm('환불 회수 공제 또는 성과금 재계산이 정산표에 반영되었는지 마지막으로 확인해 주세요.\n\n이 급여정산을 환불 회수 처리완료로 기록하시겠습니까?')) return;
    try {
      await api.sales.resolveRefundRecovery(refundRecoveryId, refundRecoveryMonth);
      setRefundRecoveryResolved(true);
      alert('환불 회수 처리가 완료되어 대시보드 알림에서 제거됩니다.');
    } catch (err: any) {
      alert(err.message);
    }
  };

  useEffect(() => { if (selectedUserId) loadPayroll(); }, [selectedUserId, selectedMonth]);

  const loadBranch = async () => {
    setBranchLoading(true);
    try {
      const res = await api.payroll.branchSummary(selectedMonth, filterBranch || undefined);
      setBranchData(res.branches || []);
    } catch { setBranchData([]); }
    finally { setBranchLoading(false); }
  };

  useEffect(() => { if (tab === 'branch') loadBranch(); }, [tab, selectedMonth]);

  const handleCopyPng = async (ref: React.RefObject<HTMLDivElement | null>) => {
    if (!ref.current) return;
    try {
      const { default: html2canvas } = await import('html2canvas' as any);
      const canvas = await (html2canvas as any)(ref.current, {
        scale: 2, backgroundColor: '#ffffff', useCORS: true,
      });
      canvas.toBlob(async (blob: Blob | null) => {
        if (!blob) { alert('이미지 생성 실패'); return; }
        try {
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          alert('클립보드에 복사되었습니다.');
        } catch {
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `급여정산_${data?.user?.name}_${selectedMonth}.png`;
          a.click();
          URL.revokeObjectURL(url);
        }
      }, 'image/png');
    } catch {
      alert('PNG 변환에 실패했습니다.');
    }
  };

  // 지사 필터 적용 (퇴사자는 퇴사월 이전 정산월에서만 표시)
  // 총무보조(accountant_asst)는 팀장·관리자급·이사·대표자 열람 제한
  const effectiveFilterBranch = filterBranch;
  const branchFiltered = (effectiveFilterBranch ? users.filter(u => sameBranchName(u.branch, effectiveFilterBranch)) : users)
    .filter(u => u.role !== 'master');
  const activeUsers = branchFiltered.filter(u => (u.role as string) !== 'resigned');
  const resignedUsers = branchFiltered.filter(u => {
    if ((u.role as string) !== 'resigned') return false;
    // resigned_at(퇴사일)의 월까지 급여 정산 대상에 표시
    const resignedMonth = (u.resigned_at || u.updated_at || '').slice(0, 7);
    return resignedMonth && selectedMonth <= resignedMonth;
  });
  const filteredUsers = [...activeUsers, ...resignedUsers];
  const isAllBranchView = !effectiveFilterBranch;
  const canViewAllEmployeePayroll = !!currentUser
    && (['master', 'ceo', 'accountant'].includes(currentUser.role) || PAYROLL_EXTRA_IDS.includes(currentUser.id));
  const userOpts = groupUserOptions(filteredUsers, u => ` (${u.department || ''} · ${u.branch || ''})`);
  const branchOptionValues = Array.from(new Set([
    ...BRANCHES,
    ...PAYROLL_BRANCH_SELECTOR.map(item => item.value).filter(Boolean),
  ]));
  const branchOpts = branchOptionValues.map(b => ({ value: b, label: b }));
  const visibleBranchCards = PAYROLL_BRANCH_SELECTOR;

  const s = data?.summary;
  // 잠긴(지급완료) 월만 신 안건수당 유지 — 미잠금/신규는 제외(이미 지급된 과거는 건드리지 않음).
  const lawitgoNewSettlements: any[] = (isLocked && Array.isArray(data?.lawitgo_new_settlements)) ? data.lawitgo_new_settlements : [];
  const lawitgoNewSettlementTotal = lawitgoNewSettlements.reduce((sum, item) => sum + (Number(item.amount) || 0), 0);

  // 공제/기타 반영 계산
  const insuranceDeduction = Number(deduction) || 0;
  const { isNetSalary, basePay, insuranceDeduction: deductionNum } = salaryPaymentBasis(s, insuranceDeduction);
  const extraPayNum = Number(extraPay) || 0;
  const extraDeductionNum = Number(extraDeduction) || 0;
  const unpaidDeduction = s?.unpaid_leave_deduction || 0;
  const unpaidLeaveAbsence = s?.unpaid_leave_absence_settlement || null;
  const joining = data?.joining_settlement || null;
  const joiningBaseDeduction = joining?.base_deduction || 0;
  const termination = data?.termination_settlement || null;
  const terminationBaseDeduction = termination?.base_deduction || 0;
  const terminationLeavePayout = termination?.leave_payout || 0;
  const terminationLeaveDeduction = termination?.leave_deduction || 0;
  const caseAllowanceIncludedInBonusBasis = s?.bonus_case_allowance_included_in_bonus_basis !== false;
  const afterDeduction = basePay - joiningBaseDeduction - terminationBaseDeduction - deductionNum - unpaidDeduction - extraDeductionNum - terminationLeaveDeduction;
  // 잠긴 월만 안건 수당 실지급 합산 — 미잠금/신규는 0(제외).
  const caseAllowanceValue = isLocked ? (caseAllowance?.bonus || 0) : 0;
  const contractAwardAmount = payrollContractAwardAmount(data);
  const contractAwardPeriodLabel = payrollContractAwardPeriodLabel(data);
  const videoProductionIncome = Number(data?.video_production?.total_amount || 0);
  const externalVideoProductionIncome = data?.accounting?.pay_type !== 'commission' && isExternalVideoProductionAssignee(data?.user)
    ? videoProductionIncome
    : 0;
  const externalVideoProductionWithholding = calculateVideoProductionWithholding(externalVideoProductionIncome);
  const totalPayBeforeRounding = s ? afterDeduction + s.bonus + extraPayNum + terminationLeavePayout + caseAllowanceValue + contractAwardAmount + lawitgoNewSettlementTotal + externalVideoProductionIncome : 0;
  const totalPay = isNetSalary ? Math.round(totalPayBeforeRounding) : payrollMoney(totalPayBeforeRounding, selectedMonth);
  const commExtraTotal = commExtras.reduce((sum, item) => sum + (Number(item.amount.replace(/[^0-9]/g, '')) || 0), 0);
  const commDeductionTotal = commDeductions.reduce((sum, item) => sum + (Number(item.amount.replace(/[^0-9]/g, '')) || 0), 0);
  const calculatedSalaryNetPay = totalPay + commExtraTotal - commDeductionTotal - externalVideoProductionWithholding;
  const salaryNetPay = isNetSalary
    ? (isLocked ? lockedNetPay : null) ?? Math.round(calculatedSalaryNetPay)
    : payrollMoney(calculatedSalaryNetPay, selectedMonth);
  const withholdingSettlementItems = withholdingSettlementDrafts.flatMap((item): WithholdingSettlementItem[] => {
    const amount = Math.trunc(Number(item.amount.replace(/[^0-9]/g, '')) || 0);
    if (amount <= 0) return [];
    return [{
      type: item.type.trim() || '소득세',
      category: item.category,
      amount: item.direction === 'refund' ? -amount : amount,
      ...(item.memo.trim() ? { memo: item.memo.trim() } : {}),
    }];
  });

  if (requireBranchSelection && searchParams.get('branch') === null) {
    return (
      <div className="page payroll-page payroll-branch-page">
        <div className="page-header">
          <div>
            <h2><Receipt size={24} style={{ marginRight: 8, verticalAlign: 'middle' }} /> 급여정산</h2>
            <p className="payroll-branch-subtitle">정산할 지사를 선택하세요.</p>
          </div>
        </div>

        <div className="payroll-branch-grid">
          {visibleBranchCards.map((item) => (
            <button
              key={item.label}
              type="button"
              className="payroll-branch-card"
              onClick={() => setSearchParams({ branch: item.value || '__all' })}
            >
              <span className="payroll-branch-title">{item.label}</span>
              <span className="payroll-branch-meta">{item.meta}</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="page payroll-page">
      <div className="page-header">
        <h2><Receipt size={24} style={{ marginRight: 8, verticalAlign: 'middle' }} /> 급여정산</h2>
      </div>

      {refundRecoveryId && (
        <div style={{ marginBottom: 14, padding: '14px 16px', borderRadius: 10, border: '1px solid #ffcc80', background: refundRecoveryResolved ? '#e8f5e9' : '#fff8e1', color: refundRecoveryResolved ? '#137333' : '#8d4e00' }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>
            {refundRecoveryResolved ? '환불 회수 처리완료' : '환불 회수 정산 진행 중'}
          </div>
          <div style={{ fontSize: '0.82rem', lineHeight: 1.5 }}>
            대시보드에서 연결된 환불 건입니다. 공제 또는 성과금 재계산을 반영한 뒤 `정산 저장 → 확정 → 처리완료` 순서로 진행해 주세요.
          </div>
          {!refundRecoveryResolved && canResolveRefundRecovery && (
            <button
              className="btn btn-sm btn-success"
              style={{ marginTop: 10 }}
              disabled={!isLocked}
              title={!isLocked ? '정산 저장 후 확정해야 처리완료할 수 있습니다.' : '환불 회수 처리완료'}
              onClick={handleCompleteRefundRecovery}
            >
              {isLocked ? '환불 회수 처리완료' : '정산 확정 후 처리 가능'}
            </button>
          )}
        </div>
      )}

      {/* 필터 */}
      <div className="payroll-control-panel">
        <div style={{ minWidth: 120 }}>
          <label className="form-label">지사</label>
          <Select size="sm" options={[{ value: '', label: '전체 지사' }, ...branchOpts]}
            value={branchOpts.find(o => o.value === filterBranch) || { value: '', label: '전체 지사' }}
            onChange={(o: any) => { setFilterBranch(o?.value || ''); setSelectedUserId(''); setData(null); }}
            placeholder="지사" isClearable />
        </div>
        <div style={{ minWidth: 260 }}>
          <label className="form-label">담당자</label>
          <Select options={userOpts}
            value={findUserOption(userOpts, selectedUserId)}
            onChange={(o: any) => setSelectedUserId(o?.value || '')}
            placeholder="담당자 선택" isSearchable />
        </div>
        <div>
          <label className="form-label">정산 월</label>
          <input type="month" className="form-input" value={selectedMonth}
            onChange={(e) => setSelectedMonth(e.target.value)} />
        </div>
      </div>

      {/* 탭 */}
      <div className="filter-bar payroll-tab-bar">
        <button className={`filter-btn ${tab === 'payroll' ? 'active' : ''}`} onClick={() => setTab('payroll')}>
          급여정산
        </button>
        {data && <button className={`filter-btn ${tab === 'summary' ? 'active' : ''}`} onClick={() => setTab('summary')}>
          회사이익 및 매출정리
        </button>}
        {<button className={`filter-btn ${tab === 'branch' ? 'active' : ''}`} onClick={() => setTab('branch')}>
          지사별 합산
        </button>}
        {canAccessBusinessIncome && (
          <button className={`filter-btn ${tab === 'business_income' ? 'active' : ''}`} onClick={() => setTab('business_income')}>
            사업소득신고
          </button>
        )}
        <button className={`filter-btn ${tab === 'employee_bonus' ? 'active' : ''}`} onClick={() => setTab('employee_bonus')}>
          정직원 성과금내역
        </button>
        {isAllBranchView && canViewAllEmployeePayroll && (
          <button className={`filter-btn ${tab === 'employee_payroll_list' ? 'active' : ''}`} onClick={() => setTab('employee_payroll_list')}>
            전직원 급여 내역
          </button>
        )}
      </div>

      {loading && <div className="page-loading">로딩중...</div>}

      {/* ━━━ 급여정산 탭 ━━━ */}
      {data && !loading && tab === 'payroll' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'flex-start', gap: 8, marginBottom: 8 }}>
            <button className="btn btn-sm btn-primary" onClick={() => handleCopyPng(printRef)}>
              <Camera size={14} /> PNG 복사
            </button>
          </div>

          <div ref={printRef} className="payroll-sheet">
            {data.accounting.pay_type === 'commission' ? (
              /* ━━━ 비율제 정산표 ━━━ */
              <>
                <div className="payroll-header">
                  <div className="payroll-title">수 익 정 산</div>
                  <div className="payroll-period">{data?.period_label || selectedMonth.replace('-', '년 ') + '월'}</div>
                </div>

                <div className="payroll-info-row">
                  <div className="payroll-info-cell">
                    <span className="payroll-info-label">담당자</span>
                    <span className="payroll-info-value">{data.user.name}</span>
                  </div>
                  <div className="payroll-info-cell">
                    <span className="payroll-info-label">소속</span>
                    <span className="payroll-info-value">{data.user.branch} · {data.user.department}</span>
                  </div>
                  <div className="payroll-info-cell">
                    <span className="payroll-info-label">정산유형</span>
                    <span className="payroll-info-value accent">비율제 ({data.accounting.commission_rate}%)</span>
                  </div>
                  <div className="payroll-info-cell highlight">
                    <span className="payroll-info-label">확정 계약</span>
                    <span className="payroll-info-value accent">{s.contract_count}건</span>
                  </div>
                </div>

                {/* 매출 목록 */}
                <div className="payroll-table-scroll">
                <table className="payroll-table">
                  <thead>
                    <tr>
                      <th style={{ width: '12%' }}>날짜</th>
                      <th style={{ width: '22%' }}>고객명 (입금자명)</th>
                      <th style={{ width: '14%' }}>매출항목</th>
                      <th style={{ width: '18%', textAlign: 'right' }}>매출액</th>
                      <th style={{ width: '16%', textAlign: 'right' }}>공급가액</th>
                      <th style={{ width: '14%', textAlign: 'right' }}>부가세</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.records.length === 0 && !(data.refunded_records?.length) ? (
                      <tr><td colSpan={6} style={{ textAlign: 'center', color: '#9aa0a6', padding: 32 }}>해당 기간 확정매출 내역이 없습니다.</td></tr>
                    ) : (
                      <>
                        {data.records.map((r: any, i: number) => (
                          <tr key={r.id} className={i % 2 === 1 ? 'stripe' : ''}>
                            <td>{r.contract_date?.slice(5)}</td>
                            <td>{r.client_name}{r.depositor_different === 1 && r.depositor_name && <span className="payroll-depositor">({r.depositor_name})</span>}</td>
                            <td><span className={`payroll-type payroll-type-${r.type}`}>{r.type}</span></td>
                            <td className="num">{fmtWon(r.amount)}</td>
                            <td className="num sub">{fmtWon(r.supply_amount)}</td>
                            <td className="num sub">{fmtWon(r.vat_amount)}</td>
                          </tr>
                        ))}
                        {(data.refunded_records || []).map((r: any) => (
                          <tr key={`rf-${r.id}`} style={{ background: '#fff5f5' }}>
                            <td>{r.contract_date?.slice(5)}</td>
                            <td>{r.client_name}{r.depositor_different === 1 && r.depositor_name && <span className="payroll-depositor">({r.depositor_name})</span>}</td>
                            <td><span className={`payroll-type payroll-type-${r.type}`}>{r.type}</span></td>
                            <td className="num" style={{ textDecoration: 'line-through', color: '#c0392b' }}>{fmtWon(r.amount)}</td>
                            <td className="num sub" colSpan={2} style={{ textAlign: 'right', color: '#c0392b', fontWeight: 500 }}>당월 전액환불 · 정산제외</td>
                          </tr>
                        ))}
                        <tr className="payroll-total-row">
                          <td colSpan={3}>합계 ({data.records.length}건)</td>
                          <td className="num">{fmtWon(s.total_sales)}</td>
                          <td className="num">{fmtWon(s.total_supply)}</td>
                          <td className="num">{fmtWon(s.total_vat)}</td>
                        </tr>
                      </>
                    )}
                  </tbody>
                </table>
                </div>

                {/* 환불 내역 */}
                {data.refunded_records?.length > 0 && (
                  <>
                    <div className="payroll-section-title refund">환불 내역</div>
                    <div className="payroll-table-scroll">
                    <table className="payroll-table refund">
                      <tbody>
                        {data.refunded_records.map((r: any) => (
                          <tr key={r.id}>
                            <td style={{ width: '12%' }}>{r.contract_date?.slice(5)}</td>
                            <td style={{ width: '22%' }}>{r.client_name}</td>
                            <td style={{ width: '14%' }}>{r.type}</td>
                            <td className="num" style={{ width: '18%', color: '#d93025' }}>-{fmtWon(r.amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </div>
                  </>
                )}

                {/* 이전 기간 환불 회수 */}
                {data.refund_recoveries?.length > 0 && (
                  <>
                    <div className="payroll-section-title" style={{ color: '#e65100' }}>이전 기간 환불 회수</div>
                    <div className="payroll-table-scroll">
                    <table className="payroll-table refund">
                      <tbody>
                        {data.refund_recoveries.map((r: any) => (
                          <tr key={r.id}>
                            <td style={{ width: '12%' }}>{r.contract_date?.slice(5)}</td>
                            <td style={{ width: '22%' }}>{r.client_name}</td>
                            <td style={{ width: '14%' }}>{r.type}</td>
                            <td className="num" style={{ width: '18%', color: '#e65100' }}>-{fmtWon(r.refund_amount ?? r.amount)}{Number(r.refund_amount) > 0 && Number(r.refund_amount) < Number(r.amount) ? <span style={{ fontSize: '0.7rem', color: '#9aa0a6' }}> (부분/매출 {fmtWon(r.amount)})</span> : null}</td>
                            <td className="num" style={{ width: '16%', color: '#e65100', fontSize: '0.75rem' }}>회수: {fmtWon(r.recovery_amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    </div>
                  </>
                )}

                {/* 비율제 정산 */}
                {(() => {
                  const rate = data.accounting.commission_rate || 0;

                  // 일반 매출 (매수신청대리 제외)
                  const normalRecords = (data.records || []).filter((r: any) => r.type !== '매수신청대리');
                  const normalSupply = normalRecords.reduce((sum: number, r: any) => sum + (r.supply_amount || vatSupplyAmount(r.amount, selectedMonth)), 0);
                  // 당월 부분환불액(공급가)만 차감. 당월 전액환불은 확정매출/records에 없어 자동 제외(정산 미포함).
                  const normalRefundSupply = normalRecords.reduce((sum: number, r: any) => sum + vatSupplyAmount(Number(r.refund_amount) || 0, selectedMonth), 0);
                  const netNormalSales = normalSupply - normalRefundSupply;
                  const commissionAmount = truncMoney(netNormalSales * rate / 100);

                  // 매수신청대리: 100% 지급 (비율 적용 안 함)
                  // amount = 매출 gross(VAT 포함), proxy_cost = 대리비용
                  // 담당자 지급 = amount/1.1 - cost (원천세는 전체 소득 합산 시 3.3% 적용)
                  const proxyRecords = (data.records || []).filter((r: any) => r.type === '매수신청대리');
                  const proxyIncome = proxyRecords.reduce((sum: number, r: any) => {
                    const payrollAmount = vatSupplyAmount(r.amount || 0, selectedMonth) - (r.proxy_cost || 0);
                    return sum + Math.max(payrollAmount, 0);
                  }, 0);

                  // 전체 공급가 (표시용)
                  const netSales = netNormalSales;

                  // 추가 정산: 비율 적용 후 금액 (원천세는 마지막에 한번에)
                  const extraDetails = commExtras.map(e => {
                    const raw = Number(e.amount.replace(/[^0-9]/g, '')) || 0;
                    const afterRate = e.skipRate ? raw : truncMoney(raw * rate / 100);
                    return { ...e, raw, afterRate, skipTax: !!e.skipTax };
                  });
                  // 공제 분류: 세전공제(식대 또는 원천세면제) vs 세후공제(기타)
                  const preTaxDeductions = commDeductions
                    .filter(e => e.isFood || e.skipTax)
                    .reduce((s, e) => s + (Number(e.amount.replace(/[^0-9]/g, '')) || 0), 0);
                  const otherDeductions = commDeductions
                    .filter(e => !e.isFood && !e.skipTax)
                    .reduce((s, e) => s + (Number(e.amount.replace(/[^0-9]/g, '')) || 0), 0);
                  // 비율제도 직급수당을 지급한다(3.3% 원천세 대상 — 소득에 합산).
                  // 소급 방지: 2026-08(8월)부터 적용(go-forward). 이전 월은 그대로 미반영.
                  const positionAllowance = selectedMonth >= '2026-08' ? Number(s?.position_allowance || 0) : 0;
                  const taxableExtraIncome = extraDetails
                    .filter(e => !e.skipTax)
                    .reduce((sum, e) => sum + e.afterRate, 0);
                  const taxExemptIncome = extraDetails
                    .filter(e => e.skipTax)
                    .reduce((sum, e) => sum + e.afterRate, 0);
                  const settlement = calculateFreelancerSettlement({
                    // 신 안건수당은 기존 정산수익 구성에 그대로 두고, 이번 통합 대상 성과금은 계약포상만이다.
                    settlementIncome: commissionAmount + proxyIncome + positionAllowance + lawitgoNewSettlementTotal,
                    contractAward: contractAwardAmount,
                    videoProductionIncome,
                    taxableExtraIncome,
                    taxExemptIncome,
                    preTaxDeduction: preTaxDeductions,
                    postTaxDeduction: otherDeductions,
                  });
                  const totalIncome = settlement.grossIncome;
                  const taxExemptAmount = settlement.taxExemptIncome;
                  const tax33 = settlement.withholdingTax;
                  // 잠긴 정산은 당시 저장된 실지급액을 우선해 과거 금액을 자동 재계산하지 않는다.
                  // 저장액이 없는 구형 잠금 건도 이번 계약포상 합산을 소급하지 않고 기존 산식으로 유지한다.
                  const legacyLockedNetPay = isLocked && lockedNetPay === null
                    ? calculateFreelancerSettlement({
                        settlementIncome: commissionAmount + proxyIncome + positionAllowance + lawitgoNewSettlementTotal,
                        videoProductionIncome,
                        taxableExtraIncome,
                        taxExemptIncome,
                        preTaxDeduction: preTaxDeductions,
                        postTaxDeduction: otherDeductions,
                      }).netPay
                    : null;
                  const finalPay = isLocked
                    ? (lockedNetPay ?? legacyLockedNetPay ?? settlement.netPay)
                    : settlement.netPay;
                  commissionNetRef.current = finalPay;
                  return (
                    <>
                      <div className="payroll-section-title">수익 정산</div>
                      <div className="payroll-bonus-box">
                        <div className="payroll-bonus-row">
                          <span>총 매출액 (부가세 포함)</span>
                          <span className="num">{fmtWon(s.total_sales - s.total_refund)}</span>
                        </div>
                        <div className="payroll-bonus-row">
                          <span>부가세</span>
                          <span className="num" style={{ color: '#9aa0a6' }}>{fmtWon(s.total_sales - s.total_refund - netSales)}</span>
                        </div>
                        <div className="payroll-bonus-row" style={{ fontWeight: 700 }}>
                          <span>매출 금액 (부가세 제외)</span>
                          <span className="num">{fmtWon(netSales)}</span>
                        </div>
                      </div>

                      <div className="payroll-section-title">담당자 정산</div>
                      <div className="payroll-bonus-box">
                        <div className="payroll-bonus-row">
                          <span>수입 금액 (매출 × {rate}%)</span>
                          <span className="num" style={{ fontWeight: 700, color: '#1a73e8' }}>{fmtWon(commissionAmount)}</span>
                        </div>

                        {positionAllowance > 0 && (
                          <div className="payroll-bonus-row" style={{ color: '#188038' }}>
                            <span>직급수당 <span style={{ fontSize: '0.68rem', color: '#9aa0a6' }}>(3.3% 원천세 적용)</span></span>
                            <span className="num">+{fmtWon(positionAllowance)}</span>
                          </div>
                        )}

                        {/* 매수신청대리 수익 (100%) */}
                        {proxyIncome > 0 && (
                          <div className="payroll-bonus-row" style={{ color: '#188038' }}>
                            <span>매수신청대리 수익 <span style={{ fontSize: '0.68rem', color: '#9aa0a6' }}>(100%, VAT 제외)</span></span>
                            <span className="num">{fmtWon(proxyIncome)}</span>
                          </div>
                        )}

                        {lawitgoNewSettlements.map((item) => (
                          <div key={item.external_id} className="payroll-bonus-row" style={{ color: '#188038', alignItems: 'flex-start' }}>
                            <span>
                              신 안건수당
                              <small style={{ display: 'block', color: '#80868b', marginTop: 2 }}>
                                {item.client_name} · 최종정산일 {item.settlement_date}
                              </small>
                            </span>
                            <span className="num">+{fmtWon(Number(item.amount) || 0)}</span>
                          </div>
                        ))}

                        {settlement.contractAward > 0 && (
                          <div className="payroll-bonus-row" style={{ color: '#188038', borderTop: '1px solid #e8eaed', paddingTop: 6 }}>
                            <span>성과금 <span style={{ fontSize: '0.68rem', color: '#9aa0a6' }}>(계약포상)</span></span>
                            <span className="num" style={{ fontWeight: 600 }}>+{fmtWon(settlement.contractAward)}</span>
                          </div>
                        )}

                        {settlement.videoProductionIncome > 0 && (
                          <div className="payroll-bonus-row" style={{ color: '#188038' }}>
                            <span>영상제작 외주 정산 <span style={{ fontSize: '0.68rem', color: '#9aa0a6' }}>(확정 결과물, 3.3% 원천징수 합산)</span></span>
                            <span className="num" style={{ fontWeight: 600 }}>+{fmtWon(settlement.videoProductionIncome)}</span>
                          </div>
                        )}

                        {/* 추가 정산 */}
                        {extraDetails.map((e, i) => (
                          <div key={`ex-${i}`} className="payroll-bonus-row" style={{ color: '#188038' }}>
                            <span>
                              {e.label || '추가정산'}
                              {(e.skipRate || e.skipTax) && <span style={{ fontSize: '0.68rem', color: '#9aa0a6', marginLeft: 4 }}>
                                ({e.skipRate && e.skipTax ? '100% 지급' : e.skipRate ? '비율면제' : '원천세면제'})
                              </span>}
                            </span>
                            <span className="num">{fmtWon(e.afterRate)}</span>
                          </div>
                        ))}

                        {totalIncome !== commissionAmount && (
                          <div className="payroll-bonus-row" style={{ borderTop: '1px solid #e8eaed', paddingTop: 6 }}>
                            <span style={{ fontWeight: 600 }}>소득 합계</span>
                            <span className="num" style={{ fontWeight: 600 }}>{fmtWon(totalIncome)}</span>
                          </div>
                        )}

                        {/* 세전공제 (식대 또는 원천세 면제) */}
                        {commDeductions.filter(e => e.isFood || e.skipTax).map((e, i) => (
                          <div key={`fd-${i}`} className="payroll-bonus-row" style={{ color: '#d93025' }}>
                            <span>{e.label || (e.isFood ? '식대' : '공제')} <span style={{ fontSize: '0.65rem', color: '#9aa0a6' }}>({e.skipTax && !e.isFood ? '원천세 면제' : '세전공제'})</span></span>
                            <span className="num">-{fmtWon(Number(e.amount.replace(/[^0-9]/g, '')) || 0)}</span>
                          </div>
                        ))}

                        <div className="payroll-bonus-row" style={{ color: '#d93025' }}>
                          <span>원천세 (3.3%){taxExemptAmount > 0 && <span style={{ fontSize: '0.68rem', color: '#9aa0a6', marginLeft: 4 }}>(면제 {fmtWon(taxExemptAmount)} 제외)</span>}</span>
                          <span className="num">-{fmtWon(tax33)}</span>
                        </div>

                        {/* 기타 공제 (세후) */}
                        {commDeductions.filter(e => !e.isFood && !e.skipTax).map((e, i) => (
                          <div key={`de-${i}`} className="payroll-bonus-row" style={{ color: '#d93025' }}>
                            <span>{e.label || '공제'}</span>
                            <span className="num">-{fmtWon(Number(e.amount.replace(/[^0-9]/g, '')) || 0)}</span>
                          </div>
                        ))}

                        <div className="payroll-bonus-row grand-total" style={{ marginTop: 8 }}>
                          <span>최종 실지급액{isLocked && lockedNetPay !== null && <small style={{ display: 'block', color: '#9aa0a6', fontWeight: 400 }}>확정 당시 저장액</small>}</span>
                          <span className="num">{finalPay < 0 ? <>{fmtWon(0)}<span style={{ fontSize: '0.72rem', color: '#e65100', marginLeft: 4 }}>(이월 {fmtWon(-finalPay)} 익월청구)</span></> : fmtWon(finalPay)}</span>
                        </div>
                      </div>

                      {/* 안건 수당 — 짝수월에만, 외부 명승 사건 기반 (commission rate 미적용, 33% 세금만 차감) */}
                      {isLocked && data.is_payout_month && caseAllowance && caseAllowance.case_count > 0 && (
                        <>
                          <div className="payroll-section-title" style={{ marginTop: 16 }}>
                            안건 수당 <span style={{ fontSize: '0.75rem', color: '#9aa0a6', fontWeight: 400 }}>({caseAllowance.period_label} · 외부 명승 사건)</span>
                          </div>
                          <div className="payroll-bonus-box">
                            <div className="payroll-bonus-row">
                              <span>갯수</span>
                              <span className="num">{caseAllowance.case_count}건</span>
                            </div>
                            <div className="payroll-bonus-row">
                              <span>원본 합계</span>
                              <span className="num" style={{ color: '#9aa0a6' }}>{fmtWon(caseAllowance.total_fee_raw)}</span>
                            </div>
                            <div className="payroll-bonus-row">
                              <span>안건 수당</span>
                              <span className="num" style={{ fontWeight: 600, color: caseAllowance.case_allowance_excluded ? '#d93025' : '#188038' }}>
                                {caseAllowance.case_allowance_excluded ? '포상 제외' : `+${fmtWon(caseAllowance.bonus)}`}
                              </span>
                            </div>
                            {!caseAllowance.case_allowance_excluded && (
                              <>
                                <div className="payroll-bonus-row" style={{ color: '#d93025', fontSize: '0.85rem' }}>
                                  <span>　└ 원천세 (3.3%)</span>
                                  <span className="num">−{fmtWon(truncMoney(caseAllowance.bonus * 0.033))}</span>
                                </div>
                                <div className="payroll-bonus-row total">
                                  <span>안건 수당 실수령</span>
                                  <span className="num accent" style={{ color: '#188038' }}>+{fmtWon(caseAllowance.bonus - truncMoney(caseAllowance.bonus * 0.033))}</span>
                                </div>
                              </>
                            )}
                          </div>
                        </>
                      )}

                      {/* 계약포상 — 백엔드에서 확정한 지급월·등수·금액을 전체 소득에 합산한다. */}
                      {isContractAwardMonth(data) && data.contract_award?.rank && data.contract_award.award > 0 && (
                        <>
                          <div className="payroll-section-title" style={{ marginTop: 16 }}>
                            계약포상 <span style={{ fontSize: '0.75rem', color: '#9aa0a6', fontWeight: 400 }}>({contractAwardPeriodLabel} · 계약 랭킹 {data.contract_award.rank}등)</span>
                          </div>
                          <div className="payroll-bonus-box">
                            <div className="payroll-bonus-row">
                              <span>계약 건수</span>
                              <span className="num">{data.contract_award.count}건</span>
                            </div>
                            <div className="payroll-bonus-row">
                              <span>랭킹</span>
                              <span className="num" style={{ fontWeight: 600, color: '#1a73e8' }}>{data.contract_award.rank}등</span>
                            </div>
                            <div className="payroll-bonus-row">
                              <span>등급 포상금</span>
                              <span className="num" style={{ fontWeight: 600, color: '#188038' }}>+{fmtWon(data.contract_award.award)}</span>
                            </div>
                            <div className="payroll-bonus-row" style={{ color: '#5f6368', fontSize: '0.85rem' }}>
                              <span>원천징수</span>
                              <span className="num">담당자 정산 합계에서 3.3% 일괄 계산</span>
                            </div>
                            <div className="payroll-bonus-row total">
                              <span>합산 대상 계약포상</span>
                              <span className="num accent" style={{ color: '#188038' }}>+{fmtWon(data.contract_award.award)}</span>
                            </div>
                          </div>
                        </>
                      )}

                      {/* 법인카드 */}
                      {cardUsage > 0 && (
                        <div style={{ marginTop: 12, padding: '10px 16px', background: '#fff3e0', borderRadius: 8, border: '1px solid #ffd699', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontSize: '0.85rem', color: '#e65100' }}>법인카드 사용금액</span>
                          <span style={{ fontSize: '0.95rem', fontWeight: 700, color: '#e65100' }}>{fmtWon(cardUsage)}</span>
                        </div>
                      )}

                      <div className="payroll-footer">
                        <div className="payroll-footer-date">{data?.period_label || selectedMonth.replace('-', '년 ') + '월'} 수익정산</div>
                        <div className="payroll-footer-company">마이옥션</div>
                      </div>
                    </>
                  );
                })()}
              </>
            ) : (
              /* ━━━ 급여제 정산표 (기존) ━━━ */
              <>
            <div className="payroll-header">
              <div className="payroll-title">급 여 정 산</div>
              <div className="payroll-period">{data?.period_label || selectedMonth.replace('-', '년 ') + '월'}</div>
            </div>

            {/* 담당자 정보 */}
            <div className="payroll-info-row">
              <div className="payroll-info-cell">
                <span className="payroll-info-label">담당자</span>
                <span className="payroll-info-value">{data.user.name}</span>
              </div>
              <div className="payroll-info-cell">
                <span className="payroll-info-label">소속</span>
                <span className="payroll-info-value">{data.user.branch} · {data.user.department}</span>
              </div>
              <div className="payroll-info-cell">
                <span className="payroll-info-label">직급</span>
                <span className="payroll-info-value">{data.accounting.grade || '-'}</span>
              </div>
              {!data.is_hq && (
              <div className="payroll-info-cell highlight">
                <span className="payroll-info-label">확정 계약</span>
                <span className="payroll-info-value accent">{s.contract_count}건</span>
              </div>
              )}
            </div>

            {/* 매출 목록 테이블 — 본사관리 제외 */}
            {!data.is_hq && (
            <>
            <div className="payroll-table-scroll">
            <table className="payroll-table">
              <thead>
                <tr>
                  <th style={{ width: '12%' }}>날짜</th>
                  <th style={{ width: '22%' }}>고객명 (입금자명)</th>
                  <th style={{ width: '14%' }}>매출항목</th>
                  <th style={{ width: '18%', textAlign: 'right' }}>매출액</th>
                  <th style={{ width: '16%', textAlign: 'right' }}>공급가액/급여반영</th>
                  <th style={{ width: '14%', textAlign: 'right' }}>부가세</th>
                </tr>
              </thead>
              <tbody>
                {data.records.length === 0 && !(data.refunded_records?.length) ? (
                  <tr><td colSpan={6} style={{ textAlign: 'center', color: '#9aa0a6', padding: 32 }}>해당 월 확정매출 내역이 없습니다.</td></tr>
                ) : (
                  <>
                    {data.records.map((r: any, i: number) => (
                      <tr key={r.id} className={i % 2 === 1 ? 'stripe' : ''}>
                        <td>{r.contract_date?.slice(5)}</td>
                        <td>
                          {r.client_name}
                          {r.depositor_different === 1 && r.depositor_name && <span className="payroll-depositor">({r.depositor_name})</span>}
                        </td>
                        <td><span className={`payroll-type payroll-type-${r.type}`}>{r.type}</span></td>
                        <td className="num">{fmtWon(r.amount)}</td>
                        <td className="num sub">
                          {fmtWon(r.supply_amount)}
                          {r.type === '매수신청대리' && Number(r.proxy_cost || 0) > 0 && (
                            <div style={{ fontSize: '0.68rem', color: '#d93025', fontWeight: 500 }}>
                              대리비 {fmtWon(r.proxy_cost)} 차감
                            </div>
                          )}
                        </td>
                        <td className="num sub">{fmtWon(r.vat_amount)}</td>
                      </tr>
                    ))}
                    {(data.refunded_records || []).map((r: any) => (
                      <tr key={`rf-${r.id}`} style={{ background: '#fff5f5' }}>
                        <td>{r.contract_date?.slice(5)}</td>
                        <td>{r.client_name}{r.depositor_different === 1 && r.depositor_name && <span className="payroll-depositor">({r.depositor_name})</span>}</td>
                        <td><span className={`payroll-type payroll-type-${r.type}`}>{r.type}</span></td>
                        <td className="num" style={{ textDecoration: 'line-through', color: '#c0392b' }}>{fmtWon(r.amount)}</td>
                        <td className="num sub" colSpan={2} style={{ textAlign: 'right', color: '#c0392b', fontWeight: 500 }}>당월 전액환불 · 정산제외</td>
                      </tr>
                    ))}
                    <tr className="payroll-total-row">
                      <td colSpan={3}>합계 ({data.records.length}건)</td>
                      <td className="num">{fmtWon(s.total_sales)}</td>
                      <td className="num">{fmtWon(s.total_supply)}</td>
                      <td className="num">{fmtWon(s.total_vat)}</td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
            </div>

            {/* 환불 내역 */}
            {data.refunded_records?.length > 0 && (
              <>
                <div className="payroll-section-title refund">환불 내역</div>
                <div className="payroll-table-scroll">
                <table className="payroll-table refund">
                  <tbody>
                    {data.refunded_records.map((r: any) => (
                      <tr key={r.id}>
                        <td style={{ width: '12%' }}>{r.contract_date?.slice(5)}</td>
                        <td style={{ width: '22%' }}>{r.client_name}</td>
                        <td style={{ width: '14%' }}>{r.type}</td>
                        <td className="num" style={{ width: '18%', color: '#d93025' }}>-{fmtWon(r.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </>
            )}

            </>
            )}

            {/* 이전 기간 환불 회수 (급여제) */}
            {data.refund_recoveries?.length > 0 && (
              <>
                <div className="payroll-section-title" style={{ color: '#e65100' }}>이전 기간 환불 회수</div>
                <div className="payroll-table-scroll">
                <table className="payroll-table refund">
                  <tbody>
                    {data.refund_recoveries.map((r: any) => (
                      <tr key={r.id}>
                        <td style={{ width: '12%' }}>{r.contract_date?.slice(5)}</td>
                        <td style={{ width: '22%' }}>{r.client_name}</td>
                        <td style={{ width: '14%' }}>{r.type}</td>
                        <td className="num" style={{ width: '18%', color: '#e65100' }}>-{fmtWon(r.amount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
                <div style={{ padding: '8px 12px', background: '#fff3e0', borderRadius: 6, fontSize: '0.78rem', color: '#e65100', marginBottom: 8 }}>
                  ⚠ 이전 기간 환불 건이 있습니다. 성과금 재계산 및 공제 여부를 확인하세요.
                </div>
              </>
            )}

            {/* 성과금 (2개월 기준, 짝수월에만 지급) — 본사관리 제외 */}
            {!data.is_hq && data.is_payout_month && (
            <>
            <div className="payroll-section-title">성과금 <span style={{ fontSize: '0.75rem', color: '#9aa0a6', fontWeight: 400 }}>({data.bonus_period_label} 기준)</span></div>
            <div className="payroll-bonus-box">
              <div className="payroll-bonus-row">
                <span>기준매출 <span style={{ fontSize: '0.7rem', color: '#9aa0a6' }}>(공급가액)</span></span>
                <span className="num">{fmtWon(s.standard_sales)}</span>
              </div>
              <div className="payroll-bonus-row" style={{ color: '#9aa0a6' }}>
                <span>2개월 매출 원본 <span style={{ fontSize: '0.7rem' }}>(부가세 포함)</span></span>
                <span className="num">{fmtWon(s.bonus_regular_raw || 0)}</span>
              </div>
              <div className="payroll-bonus-row" style={{ color: '#9aa0a6', fontSize: '0.8rem' }}>
                <span>　└ 부가세</span>
                <span className="num">−{fmtWon(s.bonus_regular_vat || 0)}</span>
              </div>
              <div className="payroll-bonus-row">
                <span>2개월 매출 합계 <span style={{ fontSize: '0.7rem', color: '#9aa0a6' }}>(공급가액)</span></span>
                <span className="num">{fmtWon(s.bonus_regular_supply || 0)}</span>
              </div>
              <div className="payroll-bonus-row" style={{ borderTop: '1px solid #e0e0e0', paddingTop: 6 }}>
                <span>
                  산정 기준 합계 <span style={{ fontSize: '0.7rem', color: '#9aa0a6' }}>
                    ({caseAllowanceIncludedInBonusBasis ? '공급가 + 안건 수당' : '공급가액 · 안건 수당 제외'})
                  </span>
                </span>
                <span className="num" style={{ fontWeight: 700 }}>{fmtWon(s.bonus_total_sales || 0)}</span>
              </div>
              <div className="payroll-bonus-row">
                <span>초과매출</span>
                <span className="num" style={{ color: s.bonus_excess > 0 ? '#188038' : '#9aa0a6' }}>
                  {s.bonus_excess > 0 ? fmtWon(s.bonus_excess) : '0원 (미달성)'}
                </span>
              </div>
              {s.bonus_excess > 0 && getBonusBreakdown(s.bonus_excess).map((tier: any, i: number) => (
                <div key={i} className="payroll-bonus-row" style={{ fontSize: '0.8rem', color: '#5f6368' }}>
                  <span>{tier.label}: {fmtWon(tier.base)} × {tier.rate}%</span>
                  <span className="num">{fmtWon(tier.amount)}</span>
                </div>
              ))}
              <div className="payroll-bonus-row total">
                <span>성과금</span>
                <span className="num accent">{fmtWon(s.bonus)}</span>
              </div>
            </div>
            </>
            )}
            {!data.is_hq && !data.is_payout_month && (
              <div style={{ margin: '12px 0', padding: '10px 16px', background: '#f5f5f5', borderRadius: 8, fontSize: '0.82rem', color: '#9aa0a6', textAlign: 'center' }}>
                성과금은 짝수월(2개월 기준)에 지급됩니다.
              </div>
            )}

            {/* 안건 수당 — 짝수월에만, 외부 명승 사건 기반 */}
            {isLocked && !data.is_hq && data.is_payout_month && caseAllowance && caseAllowance.case_count > 0 && (
              <>
                <div className="payroll-section-title">
                  안건 수당 <span style={{ fontSize: '0.75rem', color: '#9aa0a6', fontWeight: 400 }}>({caseAllowance.period_label} · 외부 명승 사건)</span>
                </div>
                <div className="payroll-bonus-box">
                  <div className="payroll-bonus-row">
                    <span>갯수</span>
                    <span className="num">{caseAllowance.case_count}건</span>
                  </div>
                  <div className="payroll-bonus-row">
                    <span>원본 합계</span>
                    <span className="num" style={{ color: '#9aa0a6' }}>{fmtWon(caseAllowance.total_fee_raw)}</span>
                  </div>
                  <div className="payroll-bonus-row total">
                    <span>안건 수당</span>
                    <span className="num accent" style={{ color: caseAllowance.case_allowance_excluded ? '#d93025' : '#188038' }}>
                      {caseAllowance.case_allowance_excluded ? '포상 제외' : `+${fmtWon(caseAllowance.bonus)}`}
                    </span>
                  </div>
                </div>
              </>
            )}

            {/* 계약포상 — 백엔드에서 확정한 지급월·등수·금액을 그대로 지급한다. */}
            {!data.is_hq && isContractAwardMonth(data) && data.contract_award?.rank && data.contract_award.award > 0 && (
              <>
                <div className="payroll-section-title">
                  계약포상 <span style={{ fontSize: '0.75rem', color: '#9aa0a6', fontWeight: 400 }}>({contractAwardPeriodLabel} · 계약 랭킹 {data.contract_award.rank}등)</span>
                </div>
                <div className="payroll-bonus-box">
                  <div className="payroll-bonus-row">
                    <span>계약 건수</span>
                    <span className="num">{data.contract_award.count}건</span>
                  </div>
                  <div className="payroll-bonus-row">
                    <span>랭킹</span>
                    <span className="num" style={{ fontWeight: 600, color: '#1a73e8' }}>{data.contract_award.rank}등</span>
                  </div>
                  <div className="payroll-bonus-row total">
                    <span>계약포상</span>
                    <span className="num accent" style={{ color: '#188038' }}>+{fmtWon(data.contract_award.award)}</span>
                  </div>
                </div>
              </>
            )}

            {/* 급여 정산 */}
            <div className="payroll-section-title">급여 정산</div>
            <div className="payroll-bonus-box">
              {isNetSalary ? (
                <div className="payroll-bonus-row">
                  <span>세후 고정 급여 (직급수당 포함)</span>
                  <span className="num">{fmtWon(basePay)}</span>
                </div>
              ) : (
                <>
                  <div className="payroll-bonus-row">
                    <span>기본급여</span>
                    <span className="num">{fmtWon(s.salary)}</span>
                  </div>
                  <div className="payroll-bonus-row">
                    <span>직급수당</span>
                    <span className="num">{fmtWon(s.position_allowance)}</span>
                  </div>
                  <div className="payroll-bonus-row" style={{ borderTop: '1px solid #e8eaed' }}>
                    <span style={{ fontWeight: 600 }}>기본급+직급수당</span>
                    <span className="num" style={{ fontWeight: 600 }}>{fmtWon(basePay)}</span>
                  </div>
                </>
              )}
              {joining && (
                <>
                  <div className="payroll-bonus-row" style={{ borderTop: '1px solid #e8eaed', background: '#f8fbff' }}>
                    <span style={{ fontWeight: 600 }}>입사월 정산 ({joining.hire_date})</span>
                    <span className="num">{joining.worked_days}/{joining.payroll_base_days}일 기준</span>
                  </div>
                  <div className="payroll-bonus-row">
                    <span>입사월 일할 기본급</span>
                    <span className="num">{fmtWon(joining.prorated_base_pay || 0)}</span>
                  </div>
                  {joiningBaseDeduction > 0 && (
                    <div className="payroll-bonus-row" style={{ color: '#d93025' }}>
                      <span>입사 일할 공제</span>
                      <span className="num">-{fmtWon(joiningBaseDeduction)}</span>
                    </div>
                  )}
                </>
              )}
              {termination && (
                <>
                  <div className="payroll-bonus-row" style={{ borderTop: '1px solid #e8eaed', background: '#f8fbff' }}>
                    <span style={{ fontWeight: 600 }}>퇴사 정산 ({termination.resigned_date})</span>
                    <span className="num">{termination.worked_days}/{termination.month_days}일 근무</span>
                  </div>
                  <div className="payroll-bonus-row">
                    <span>퇴사월 일할 기본급</span>
                    <span className="num">{fmtWon(termination.prorated_base_pay || 0)}</span>
                  </div>
                  {terminationBaseDeduction > 0 && (
                    <div className="payroll-bonus-row" style={{ color: '#d93025' }}>
                      <span>퇴사 일할 공제</span>
                      <span className="num">-{fmtWon(terminationBaseDeduction)}</span>
                    </div>
                  )}
                  {terminationLeavePayout > 0 && (
                    <div className="payroll-bonus-row" style={{ color: '#188038' }}>
                      <span>미사용 연차수당 ({termination.leave_remaining_days}일)</span>
                      <span className="num">+{fmtWon(terminationLeavePayout)}</span>
                    </div>
                  )}
                  {terminationLeaveDeduction > 0 && (
                    <div className="payroll-bonus-row" style={{ color: '#d93025' }}>
                      <span>초과사용 연차공제 ({Math.abs(termination.leave_remaining_days || 0)}일)</span>
                      <span className="num">-{fmtWon(terminationLeaveDeduction)}</span>
                    </div>
                  )}
                </>
              )}
              <div className="payroll-bonus-row" style={isNetSalary ? undefined : { color: '#d93025' }}>
                <span>{isNetSalary ? '4대보험료 등 (기록용)' : '공제합계 (4대보험료 등)'}</span>
                <span className="num">{isNetSalary ? '' : '-'}{fmtWon(insuranceDeduction)}</span>
              </div>
              {(s.unpaid_leave_days > 0) && (
                <div className="payroll-bonus-row" style={{ color: '#d93025' }}>
                  <span>
                    {unpaidLeaveAbsence
                      ? `무급휴직 일할 공제 (${unpaidLeaveAbsence.paid_days}/${unpaidLeaveAbsence.payroll_base_days}일 지급)`
                      : `무급휴가 공제 (${s.unpaid_leave_days}일)`}
                  </span>
                  <span className="num">-{fmtWon(unpaidDeduction)}</span>
                </div>
              )}
              {extraDeductionNum > 0 && (
                <div className="payroll-bonus-row" style={{ color: '#d93025' }}>
                  <span>{extraDeductionLabel || '추가 공제'}</span>
                  <span className="num">-{fmtWon(extraDeductionNum)}</span>
                </div>
              )}
              {!data.is_hq && data.is_payout_month && s.bonus > 0 && (
              <div className="payroll-bonus-row">
                <span>성과금 ({data.bonus_period_label})</span>
                <span className="num">{fmtWon(s.bonus)}</span>
              </div>
              )}
              {!data.is_hq && data.is_payout_month && caseAllowanceValue > 0 && (
              <div className="payroll-bonus-row" style={{ color: '#188038' }}>
                <span>안건 수당 ({caseAllowance?.period_label})</span>
                <span className="num">+{fmtWon(caseAllowanceValue)}</span>
              </div>
              )}
              {!data.is_hq && isContractAwardMonth(data) && contractAwardAmount > 0 && (
              <div className="payroll-bonus-row" style={{ color: '#188038' }}>
                <span>계약포상 ({contractAwardPeriodLabel} · {data.contract_award.rank}등)</span>
                <span className="num">+{fmtWon(contractAwardAmount)}</span>
              </div>
              )}
              {lawitgoNewSettlements.map((item) => (
                <div key={item.external_id} className="payroll-bonus-row" style={{ color: '#188038', alignItems: 'flex-start' }}>
                  <span>
                    신 안건수당
                    <small style={{ display: 'block', color: '#80868b', marginTop: 2 }}>
                      {item.client_name} · 최종정산일 {item.settlement_date}
                    </small>
                  </span>
                  <span className="num">+{fmtWon(Number(item.amount) || 0)}</span>
                </div>
              ))}
              {externalVideoProductionIncome > 0 && (
                <>
                  <div className="payroll-bonus-row" style={{ color: '#188038' }}>
                    <span>
                      영상제작 외주 정산
                      <small style={{ display: 'block', color: '#80868b', marginTop: 2 }}>
                        결과물 확정 {Number(data?.video_production?.total_count || 0).toLocaleString('ko-KR')}건 · 공급가
                      </small>
                    </span>
                    <span className="num">+{fmtWon(externalVideoProductionIncome)}</span>
                  </div>
                  <div className="payroll-bonus-row" style={{ color: '#d93025' }}>
                    <span>영상제작 원천징수 <small style={{ color: '#80868b' }}>(3.3%)</small></span>
                    <span className="num">-{fmtWon(externalVideoProductionWithholding)}</span>
                  </div>
                </>
              )}
              {extraPayNum > 0 && (
                <div className="payroll-bonus-row">
                  <span>{extraLabel || '기타'}</span>
                  <span className="num">{fmtWon(extraPayNum)}</span>
                </div>
              )}
              {/* 동적 추가 정산/공제 (읽기전용 — 하단 입력란에서 관리) */}
              {commExtras.map((e, i) => (
                <div key={`sex-${i}`} className="payroll-bonus-row" style={{ color: '#188038' }}>
                  <span>
                    {e.label || '추가정산'}
                    {e.skipTax && <span style={{ fontSize: '0.68rem', color: '#9aa0a6', marginLeft: 4 }}>(원천징수 면제)</span>}
                  </span>
                  <span className="num">{fmtWon(Number(e.amount.replace(/[^0-9]/g, '')) || 0)}</span>
                </div>
              ))}
              {commDeductions.map((e, i) => (
                <div key={`sde-${i}`} className="payroll-bonus-row" style={{ color: '#d93025' }}>
                  <span>{e.label || '추가공제'}</span>
                  <span className="num">-{fmtWon(Number(e.amount.replace(/[^0-9]/g, '')) || 0)}</span>
                </div>
              ))}
              <div className="payroll-bonus-row grand-total">
                <span>당월 급여 실지급 (A)</span>
                <span className="num">{salaryNetPay < 0 ? <>{fmtWon(0)}<span style={{ fontSize: '0.72rem', color: '#e65100', marginLeft: 4 }}>(이월 {fmtWon(-salaryNetPay)} 익월청구)</span></> : fmtWon(salaryNetPay)}</span>
              </div>
            </div>
            <WithholdingSettlementBlock items={withholdingSettlementItems} payrollNetPay={salaryNetPay} />

            {/* 법인카드 사용금액 */}
            {cardUsage > 0 && (
              <div style={{ marginTop: 12, padding: '10px 16px', background: '#fff3e0', borderRadius: 8, border: '1px solid #ffd699', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '0.85rem', color: '#e65100' }}>법인카드 사용금액</span>
                <span style={{ fontSize: '0.95rem', fontWeight: 700, color: '#e65100' }}>{fmtWon(cardUsage)}</span>
              </div>
            )}

            <div className="payroll-footer">
              <div className="payroll-footer-date">{data?.period_label || selectedMonth.replace('-', '년 ') + '월'} 급여정산</div>
              <div className="payroll-footer-company">마이옥션</div>
            </div>
              </>
            )}
          </div>

          {/* 회사 수익 (PNG 복사 영역 밖 — 비율제만) */}
          {data.accounting.pay_type === 'commission' && (() => {
            const rate = data.accounting.commission_rate || 0;
            const normalRecords = (data.records || []).filter((r: any) => r.type !== '매수신청대리');
            const normalSupply = normalRecords.reduce((sum: number, r: any) => sum + (r.supply_amount || vatSupplyAmount(r.amount, selectedMonth)), 0);
            // 당월 부분환불액(공급가)만 차감. 당월 전액환불은 확정매출/records에 없어 자동 제외.
            const normalRefundSupply = normalRecords.reduce((sum: number, r: any) => sum + vatSupplyAmount(Number(r.refund_amount) || 0, selectedMonth), 0);
            const netSales = normalSupply - normalRefundSupply;
            const commAmt = truncMoney(netSales * rate / 100);
            const proxyRecords = (data.records || []).filter((r: any) => r.type === '매수신청대리');
            const proxyTotal = proxyRecords.reduce((sum: number, r: any) => sum + (r.amount || 0), 0);
            const proxyCostTotal = proxyRecords.reduce((sum: number, r: any) => sum + (r.proxy_cost || 0), 0);
            const compRev = netSales - commAmt;
            return (
              <div className="payroll-sheet" style={{ marginTop: 16 }}>
                <div className="payroll-section-title">회사 수익</div>
                <div className="payroll-bonus-box">
                  <div className="payroll-bonus-row">
                    <span>일반 매출 공급가</span>
                    <span className="num">{fmtWon(netSales)}</span>
                  </div>
                  <div className="payroll-bonus-row" style={{ color: '#d93025' }}>
                    <span>담당자 수입 ({rate}%)</span>
                    <span className="num">-{fmtWon(commAmt)}</span>
                  </div>
                  {proxyTotal > 0 && (
                    <>
                      <div className="payroll-bonus-row" style={{ borderTop: '1px solid #e8eaed', paddingTop: 6, marginTop: 6 }}>
                        <span>매수신청대리 입금</span>
                        <span className="num">{fmtWon(proxyTotal)}</span>
                      </div>
                      <div className="payroll-bonus-row" style={{ color: '#d93025' }}>
                        <span>대리비용 지출</span>
                        <span className="num">-{fmtWon(proxyCostTotal)}</span>
                      </div>
                    </>
                  )}
                  <div className="payroll-bonus-row grand-total" style={{ color: compRev >= 0 ? '#188038' : '#d93025' }}>
                    <span>회사 매출</span>
                    <span className="num">{fmtWon(compRev)}</span>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* 수동 입력 (PNG 영역 밖) */}
          {canEditPayroll && (
            <div className="card" style={{ marginTop: 20, padding: 20, maxWidth: 800 }}>
            <h3 style={{ margin: '0 0 14px', fontSize: '0.95rem', color: '#3c4043' }}>회계 입력란</h3>
            {isLocked && canUnlockPayroll && (
              <div style={{ marginBottom: 10, textAlign: 'center' }}>
                <button className="btn btn-sm" onClick={handleUnlockPayroll}>확정취소</button>
              </div>
            )}
            {isLocked ? (
              <div style={{ padding: 16, background: '#f5f5f5', borderRadius: 8, color: '#9aa0a6', textAlign: 'center' }}>잠금 상태 — 수정 불가</div>
            ) : (
              <>
                {/* 급여제: 공제합계 표시 / 비율제: 숨김 */}
                {data.accounting.pay_type !== 'commission' && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 14, marginBottom: 14 }}>
                    <div>
                      <label className="form-label">{isNetSalary ? '4대보험료 등 (기록용)' : '공제합계 (4대보험료 등)'}</label>
                      <input className="form-input" value={toMoneyDisplay(deduction)}
                        onChange={(e) => setDeduction(fromMoneyDisplay(e.target.value))} style={{ width: '100%' }} placeholder="공제 금액" />
                    </div>
                    <div>
                      <label className="form-label">기타 추가정산 명목</label>
                      <input className="form-input" value={extraLabel}
                        onChange={(e) => setExtraLabel(e.target.value)} style={{ width: '100%' }} placeholder="예: 교통비, 여비 등" />
                    </div>
                    <div>
                      <label className="form-label">기타 추가정산 금액</label>
                      <input className="form-input" value={toMoneyDisplay(extraPay)}
                        onChange={(e) => setExtraPay(fromMoneyDisplay(e.target.value))} style={{ width: '100%' }} placeholder="0" />
                    </div>
                    <div>
                      <label className="form-label">추가 공제 명목</label>
                      <input className="form-input" value={extraDeductionLabel}
                        onChange={(e) => setExtraDeductionLabel(e.target.value)} style={{ width: '100%' }} placeholder="예: 선지급금 회수 등" />
                    </div>
                    <div>
                      <label className="form-label">추가 공제 금액</label>
                      <input className="form-input" value={toMoneyDisplay(extraDeduction)}
                        onChange={(e) => setExtraDeduction(fromMoneyDisplay(e.target.value))} style={{ width: '100%' }} placeholder="0" />
                    </div>
                  </div>
                )}

                {/* 동적 추가 정산 목록 */}
                {commExtras.length > 0 && (
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: '0.85rem', fontWeight: 600, color: '#188038', marginBottom: 8 }}>추가 정산 항목</div>
                    {commExtras.map((e, i) => (
                      <div key={`ce-${i}`} style={{ marginBottom: 8, padding: '10px 12px', background: '#f8fdf8', borderRadius: 8, border: '1px solid #c8e6c9' }}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <input className="form-input" value={e.label} placeholder="명목"
                            onChange={(ev) => setCommExtras(prev => prev.map((x, idx) => idx === i ? { ...x, label: ev.target.value } : x))}
                            style={{ flex: 1 }} />
                          <input className="form-input" value={toMoneyDisplay(e.amount)} placeholder="금액"
                            onChange={(ev) => setCommExtras(prev => prev.map((x, idx) => idx === i ? { ...x, amount: fromMoneyDisplay(ev.target.value) } : x))}
                            style={{ width: 140, textAlign: 'right' }} />
                          <span style={{ fontSize: '0.82rem', color: '#5f6368' }}>원</span>
                          <button className="btn btn-sm btn-danger" style={{ padding: '4px 8px' }}
                            onClick={() => setCommExtras(prev => prev.filter((_, idx) => idx !== i))}>삭제</button>
                        </div>
                        <div style={{ display: 'flex', gap: 12, marginTop: 6, fontSize: '0.78rem', color: '#5f6368' }}>
                          <span style={{ color: '#9aa0a6' }}>예외적용:</span>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                            <input type="checkbox" checked={!!e.skipTax}
                              onChange={(ev) => setCommExtras(prev => prev.map((x, idx) => idx === i ? { ...x, skipTax: ev.target.checked } : x))} />
                            원천징수 면제
                          </label>
                          {data.accounting.pay_type === 'commission' && (
                            <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
                              <input type="checkbox" checked={!!e.skipRate}
                                onChange={(ev) => setCommExtras(prev => prev.map((x, idx) => idx === i ? { ...x, skipRate: ev.target.checked } : x))} />
                              비율 면제
                            </label>
                          )}
                          {(e.skipRate && e.skipTax) && <span style={{ color: '#188038', fontWeight: 600 }}>→ 100% 지급</span>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {commDeductions.length > 0 && (
                  <div style={{ marginBottom: 12 }}>
                    <div style={{ fontSize: '0.85rem', fontWeight: 600, color: '#d93025', marginBottom: 8 }}>추가 공제 항목</div>
                    {commDeductions.map((e, i) => {
                      const isAutomatic = !!e.sourceId;
                      const mode: '식대' | '세전' | '세후' = e.isFood ? '식대' : (e.skipTax ? '세전' : '세후');
                      const setMode = (next: '식대' | '세전' | '세후') => setCommDeductions(prev => prev.map((x, idx) => idx === i ? {
                        ...x,
                        isFood: next === '식대',
                        skipTax: next === '세전',
                      } : x));
                      const bg = mode === '식대' ? '#fff8e1' : mode === '세전' ? '#fff3e0' : '#fef8f8';
                      const bd = mode === '식대' ? '#ffe082' : mode === '세전' ? '#ffcc80' : '#ffcdd2';
                      return (
                      <div key={`cd-${i}`} style={{ marginBottom: 8, padding: '8px 12px', background: bg, borderRadius: 8, border: `1px solid ${bd}` }}>
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                          <input className="form-input" value={e.label} placeholder={mode === '식대' ? '식대' : '명목'}
                            onChange={(ev) => setCommDeductions(prev => prev.map((x, idx) => idx === i ? { ...x, label: ev.target.value } : x))}
                            readOnly={isAutomatic} style={{ flex: 1 }} />
                          <input className="form-input" value={toMoneyDisplay(e.amount)} placeholder="금액"
                            onChange={(ev) => setCommDeductions(prev => prev.map((x, idx) => idx === i ? { ...x, amount: fromMoneyDisplay(ev.target.value) } : x))}
                            readOnly={isAutomatic} style={{ width: 140, textAlign: 'right' }} />
                          <span style={{ fontSize: '0.82rem', color: '#5f6368' }}>원</span>
                          {isAutomatic
                            ? <span style={{ fontSize: '0.72rem', color: '#d93025', fontWeight: 600 }}>자동 공제</span>
                            : <button className="btn btn-sm btn-danger" style={{ padding: '4px 8px' }}
                                onClick={() => setCommDeductions(prev => prev.filter((_, idx) => idx !== i))}>삭제</button>}
                        </div>
                        <div style={{ marginTop: 6, fontSize: '0.75rem', display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
                          <span style={{ color: '#5f6368', fontWeight: 600 }}>공제 방식:</span>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', color: mode === '식대' ? '#e65100' : '#9aa0a6', fontWeight: mode === '식대' ? 600 : 400 }}>
                            <input type="radio" name={`cd-mode-${i}`} checked={mode === '식대'} disabled={isAutomatic} onChange={() => setMode('식대')} />
                            식대 (비과세)
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', color: mode === '세전' ? '#e65100' : '#9aa0a6', fontWeight: mode === '세전' ? 600 : 400 }}>
                            <input type="radio" name={`cd-mode-${i}`} checked={mode === '세전'} disabled={isAutomatic} onChange={() => setMode('세전')} />
                            세전 공제 (비과세 처리)
                          </label>
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', color: mode === '세후' ? '#e65100' : '#9aa0a6', fontWeight: mode === '세후' ? 600 : 400 }}>
                            <input type="radio" name={`cd-mode-${i}`} checked={mode === '세후'} disabled={isAutomatic} onChange={() => setMode('세후')} />
                            세후 공제 (정상 과세 후)
                          </label>
                        </div>
                      </div>
                      );
                    })}
                    <div style={{ fontSize: '0.7rem', color: '#9aa0a6', marginTop: 4, lineHeight: 1.5 }}>
                      ※ <b>식대</b> · <b>세전 공제</b>: 신고액에서 차감 → 원천세 줄어듦 (식대·복지비·야근수당 등)<br/>
                      ※ <b>세후 공제</b>: 원천세 다 뗀 후 실지급에서 차감 (가불금·미지급정산·환급금 등)
                    </div>
                  </div>
                )}

                {data.accounting.pay_type !== 'commission' && (
                <div className="withholding-settlement-editor" data-audience="admin-editor">
                  <div className="withholding-settlement-editor-head">
                    <div>
                      <strong>원천세 정산</strong>
                      <span
                        className="withholding-admin-tooltip"
                        title="회사 비용 아님 · 근로소득 아님 · 국세청 정산분"
                        aria-label="회계 분류 안내: 회사 비용 아님, 근로소득 아님, 국세청 정산분"
                        tabIndex={0}
                      >회계 분류 안내 ⓘ</span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setWithholdingSettlementDrafts(previous => [...previous, {
                        type: '소득세',
                        category: '중도정산',
                        direction: 'refund',
                        amount: '0',
                        memo: '',
                      }])}
                    >+  원천세 정산 항목 추가</button>
                  </div>

                  {withholdingSettlementDrafts.length === 0 ? (
                    <p className="withholding-settlement-empty">환급·추징 내역이 있는 월에만 항목을 추가하세요.</p>
                  ) : withholdingSettlementDrafts.map((item, index) => (
                    <div className="withholding-settlement-edit-row" key={`withholding-edit-${index}`}>
                      <div className="withholding-direction-toggle" aria-label="환급 또는 추징">
                        <button
                          type="button"
                          className={item.direction === 'refund' ? 'active refund' : ''}
                          onClick={() => setWithholdingSettlementDrafts(previous => previous.map((value, itemIndex) => itemIndex === index ? { ...value, direction: 'refund' } : value))}
                        >환급 (+)</button>
                        <button
                          type="button"
                          className={item.direction === 'collection' ? 'active collection' : ''}
                          onClick={() => setWithholdingSettlementDrafts(previous => previous.map((value, itemIndex) => itemIndex === index ? { ...value, direction: 'collection' } : value))}
                        >추징 (-)</button>
                      </div>
                      <select
                        className="form-input"
                        value={item.category}
                        onChange={(event) => setWithholdingSettlementDrafts(previous => previous.map((value, itemIndex) => itemIndex === index ? { ...value, category: event.target.value as WithholdingSettlementCategory } : value))}
                        aria-label="정산 구분"
                      >
                        <option value="중도정산">중도정산</option>
                        <option value="연말정산">연말정산</option>
                      </select>
                      <select
                        className="form-input"
                        value={item.type}
                        onChange={(event) => setWithholdingSettlementDrafts(previous => previous.map((value, itemIndex) => itemIndex === index ? { ...value, type: event.target.value } : value))}
                        aria-label="세목"
                      >
                        <option value="소득세">소득세</option>
                        <option value="지방소득세">지방소득세</option>
                      </select>
                      <input
                        className="form-input withholding-settlement-amount"
                        value={toMoneyDisplay(item.amount)}
                        onChange={(event) => setWithholdingSettlementDrafts(previous => previous.map((value, itemIndex) => itemIndex === index ? { ...value, amount: fromMoneyDisplay(event.target.value) } : value))}
                        inputMode="numeric"
                        placeholder="금액"
                        aria-label="원천세 정산 금액"
                      />
                      <input
                        className="form-input withholding-settlement-memo"
                        value={item.memo}
                        onChange={(event) => setWithholdingSettlementDrafts(previous => previous.map((value, itemIndex) => itemIndex === index ? { ...value, memo: event.target.value } : value))}
                        placeholder="메모(선택)"
                        aria-label="원천세 정산 메모"
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => setWithholdingSettlementDrafts(previous => previous.filter((_, itemIndex) => itemIndex !== index))}
                      >삭제</button>
                    </div>
                  ))}
                  <p className="withholding-settlement-help">금액은 양수로 입력하세요. 저장할 때 환급은 음수(-), 추징은 양수(+)로 자동 변환됩니다.</p>
                </div>
                )}

                {/* 추가 버튼 */}
                <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap' }}>
                  <button className="btn btn-sm" style={{ fontSize: '0.78rem', color: '#188038', border: '1px solid #188038' }}
                    onClick={() => setCommExtras(p => [...p, { label: '', amount: '0' }])}>+ 추가 정산 항목</button>
                  <button className="btn btn-sm" style={{ fontSize: '0.78rem', color: '#e65100', border: '1px solid #e65100' }}
                    onClick={() => setCommDeductions(p => [...p, { label: '식대', amount: '0', isFood: true }])}>+ 식대 공제</button>
                  <button className="btn btn-sm" style={{ fontSize: '0.78rem', color: '#f9ab00', border: '1px solid #f9ab00' }}
                    onClick={() => setCommDeductions(p => [...p, { label: '', amount: '0', skipTax: true }])}>+ 세전 공제</button>
                  <button className="btn btn-sm" style={{ fontSize: '0.78rem', color: '#d93025', border: '1px solid #d93025' }}
                    onClick={() => setCommDeductions(p => [...p, { label: '', amount: '0' }])}>+ 세후 공제</button>
                </div>

                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-primary" onClick={handleSavePayroll} disabled={saving}>{saving ? '저장중...' : '정산 저장'}</button>
                  {canLockPayroll && <button className="btn btn-success" onClick={handleLockPayroll}>확정</button>}
                </div>
                <div style={{ marginTop: 10, fontSize: '0.78rem', color: '#9aa0a6' }}>
                  {data.accounting.pay_type === 'commission'
                    ? '최종 실지급액 = 기존 정산수익 + 계약포상 - 전체 원천징수/공제'
                    : '총지급액 = ((기본급여 + 직급수당) - 공제합계 - 추가공제) + 상여금 + 기타 + 추가정산'}
                </div>
              </>
            )}
            </div>
          )}

          {/* 전용 API로 분리된 내부 메모: 급여 스냅샷 및 PNG 복사 영역(printRef)에 포함하지 않는다. */}
          {canViewInternalMemo && loadedPayrollMatchesSelection && (
            <section
              className="card payroll-internal-memo no-print"
              data-payroll-copy-excluded="true"
              aria-labelledby="payroll-internal-memo-title"
            >
              <div className="payroll-internal-memo-header">
                <div>
                  <h3 id="payroll-internal-memo-title">내부 정산 메모 <span>선택</span></h3>
                  <p>총무 업무용 내부 메모입니다. 급여 정산서 PNG 복사·출력·직원 화면에는 포함되지 않습니다.</p>
                </div>
                <span className="payroll-internal-memo-private">내부 열람 전용</span>
              </div>

              {internalMemoLoading ? (
                <div className="payroll-internal-memo-state">메모를 불러오는 중입니다.</div>
              ) : internalMemoLoadError ? (
                <div className="payroll-internal-memo-state error" role="alert">
                  <span>{internalMemoLoadError}</span>
                  <button type="button" className="btn btn-sm" onClick={() => setInternalMemoReloadKey(value => value + 1)}>다시 불러오기</button>
                </div>
              ) : canEditInternalMemo ? (
                <>
                  <textarea
                    id="payroll-internal-memo-input"
                    className="form-input payroll-internal-memo-input"
                    value={internalMemo}
                    onChange={(event) => {
                      setInternalMemo(event.target.value);
                      setInternalMemoNotice('');
                      setInternalMemoSaveError('');
                    }}
                    maxLength={2000}
                    placeholder="필요한 경우에만 정산 관련 내부 참고사항을 남겨주세요."
                    aria-label="내부 정산 메모"
                    aria-describedby="payroll-internal-memo-help"
                  />
                  <div className="payroll-internal-memo-footer">
                    <div id="payroll-internal-memo-help" className="payroll-internal-memo-meta">
                      {internalMemoMeta ? (
                        <span>최근 저장: {internalMemoMeta.updated_by_name || '담당자'} · {formatInternalMemoUpdatedAt(internalMemoMeta.updated_at)}</span>
                      ) : (
                        <span>작성하지 않아도 됩니다. 내용을 비워 저장하면 기존 메모가 삭제됩니다.</span>
                      )}
                      <span className="payroll-internal-memo-count">{internalMemo.length.toLocaleString('ko-KR')} / 2,000자</span>
                    </div>
                    <div className="payroll-internal-memo-actions">
                      {internalMemoSaveError && <span className="payroll-internal-memo-error" role="alert">{internalMemoSaveError}</span>}
                      {internalMemoNotice && <span className="payroll-internal-memo-notice" role="status">{internalMemoNotice}</span>}
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={handleSaveInternalMemo}
                        disabled={internalMemoSaving || internalMemo === savedInternalMemo}
                      >
                        {internalMemoSaving ? '저장 중...' : '메모 저장'}
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="payroll-internal-memo-readonly">
                  <div>{internalMemo || '등록된 내부 메모가 없습니다.'}</div>
                  {internalMemoMeta && (
                    <div className="payroll-internal-memo-readonly-meta">
                      최근 저장: {internalMemoMeta.updated_by_name || '담당자'} · {formatInternalMemoUpdatedAt(internalMemoMeta.updated_at)}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </>
      )}

      {/* ━━━ 회사이익 및 매출정리 탭 (월 기준) ━━━ */}
      {data && !loading && tab === 'summary' && (() => {
        // 이미 1개월 기준으로 조회된 데이터 사용
        const mSales = s.total_sales;
        const mRefund = s.total_refund;
        const mNet = mSales - mRefund;
        const mContracts = s.contract_count;
        const mBonus = s.bonus; // 백엔드에서 짝수월만 계산
        const grossBasePay = s.salary + s.position_allowance;
        const mJoiningDeduction = joining && isNetSalary
          ? grossBasePay - payrollMoney(grossBasePay * joining.worked_days / joining.payroll_base_days, selectedMonth)
          : joining?.base_deduction || 0;
        const mTerminationDeduction = termination && isNetSalary
          ? grossBasePay - payrollMoney(grossBasePay * termination.worked_days / termination.month_days, selectedMonth)
          : termination?.base_deduction || 0;
        const mTerminationNet = (termination?.leave_payout || 0) - (termination?.leave_deduction || 0) - mTerminationDeduction;
        const mTotalPay = payrollMoney(s.salary + s.position_allowance + mBonus + mTerminationNet - mJoiningDeduction, selectedMonth);
        const mProfit = mNet - mTotalPay;
        const monthLabel = selectedMonth.replace('-', '년 ') + '월';
        return (
        <>
          <div style={{ display: 'flex', justifyContent: 'flex-start', gap: 8, marginBottom: 8 }}>
            <button className="btn btn-sm btn-primary" onClick={() => handleCopyPng(summaryRef)}>
              <Camera size={14} /> PNG 복사
            </button>
          </div>

          <div ref={summaryRef} className="payroll-sheet payroll-summary-sheet">
            <div className="payroll-header">
              <div className="payroll-title">매출 및 이익 정리</div>
              <div className="payroll-period">{data.user.name} · {monthLabel}</div>
            </div>

            <div className="payroll-summary-grid">
              <div className="payroll-summary-card blue">
                <div className="payroll-summary-card-title">매출 현황 ({monthLabel})</div>
                <div className="payroll-summary-item"><span>총 확정매출</span><span className="num">{fmtWon(mSales)}</span></div>
                <div className="payroll-summary-item"><span>환불 합계</span><span className="num" style={{ color: '#d93025' }}>-{fmtWon(mRefund)}</span></div>
                <div className="payroll-summary-item bold"><span>순매출</span><span className="num">{fmtWon(mNet)}</span></div>
                <div className="payroll-summary-item"><span>계약 건수</span><span className="num">{mContracts}건</span></div>
              </div>

              <div className="payroll-summary-card orange">
                <div className="payroll-summary-card-title">비용 ({monthLabel})</div>
                <div className="payroll-summary-item"><span>기본급여</span><span className="num">{fmtWon(s.salary)}</span></div>
                <div className="payroll-summary-item"><span>직급수당</span><span className="num">{fmtWon(s.position_allowance)}</span></div>
                <div className="payroll-summary-item"><span>성과금{!data.is_payout_month ? ' (홀수월 미지급)' : ''}</span><span className="num">{fmtWon(mBonus)}</span></div>
                {joining && (
                  <div className="payroll-summary-item">
                    <span>입사 일할 공제</span>
                    <span className="num">-{fmtWon(mJoiningDeduction)}</span>
                  </div>
                )}
                {termination && (
                  <div className="payroll-summary-item">
                    <span>퇴사 정산</span>
                    <span className="num">{mTerminationNet >= 0 ? '+' : ''}{fmtWon(mTerminationNet)}</span>
                  </div>
                )}
                <div className="payroll-summary-item bold"><span>지출 합계</span><span className="num">{fmtWon(mTotalPay)}</span></div>
              </div>

              <div className={`payroll-summary-card ${mProfit >= 0 ? 'green' : 'red'}`}>
                <div className="payroll-summary-card-title">회사 이익 ({monthLabel})</div>
                <div className="payroll-summary-item"><span>순매출</span><span className="num">{fmtWon(mNet)}</span></div>
                <div className="payroll-summary-item"><span>지출 합계</span><span className="num">{fmtWon(mTotalPay)}</span></div>
                <div className="payroll-summary-item grand">
                  <span>회사 이익</span>
                  <span className="num" style={{ color: mProfit >= 0 ? '#188038' : '#d93025' }}>
                    {mProfit >= 0 ? '+' : ''}{fmtWon(mProfit)}
                  </span>
                </div>
                <div className="payroll-summary-item">
                  <span>이익률</span>
                  <span className="num">{mNet > 0 ? ((mProfit / mNet) * 100).toFixed(1) : '0'}%</span>
                </div>
              </div>
            </div>

            <div className="payroll-footer">
              <div className="payroll-footer-date">{monthLabel} 매출/이익 정리</div>
              <div className="payroll-footer-company">마이옥션</div>
            </div>
          </div>
        </>
        );
      })()}

      {/* ━━━ 지사별 합산 탭 ━━━ */}
      {tab === 'branch' && (
        <>
          {branchLoading ? <div className="page-loading">로딩중...</div> : (
            <>
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                <button className="btn btn-sm btn-primary" onClick={() => handleCopyPng(branchRef)}>
                  <Camera size={14} /> PNG 복사
                </button>
              </div>
              <div ref={branchRef} className="payroll-sheet payroll-summary-sheet">
                <div className="payroll-header">
                  <div className="payroll-title">지사별 매출 및 이익 정리</div>
                  <div className="payroll-period">{selectedMonth.replace('-', '년 ')}월</div>
                </div>

                {branchData.length === 0 ? (
                  <div className="empty-state">데이터가 없습니다.</div>
                ) : (
                  <>
                    <div className="payroll-summary-grid">
                      {branchData.map((b: any) => {
                        const netSales = (b.confirmed_total || 0) - (b.refunded_total || 0);
                        const laborCost = (b.total_salary || 0) + (b.total_allowance || 0);
                        const profit = netSales - laborCost;
                        return (
                          <div key={b.branch} className={`payroll-summary-card ${profit >= 0 ? 'green' : 'red'}`}>
                            <div className="payroll-summary-card-title">{b.branch} 지사</div>
                            <div className="payroll-summary-item"><span>확정매출</span><span className="num">{fmtWon(b.confirmed_total || 0)}</span></div>
                            <div className="payroll-summary-item"><span>환불</span><span className="num" style={{ color: '#d93025' }}>-{fmtWon(b.refunded_total || 0)}</span></div>
                            <div className="payroll-summary-item bold"><span>순매출</span><span className="num">{fmtWon(netSales)}</span></div>
                            <div className="payroll-summary-item"><span>계약 건수</span><span className="num">{b.contract_count || 0}건</span></div>
                            <div className="payroll-summary-item"><span>입금대기</span><span className="num" style={{ color: '#e65100' }}>{fmtWon(b.pending_total || 0)}</span></div>
                            <div style={{ borderTop: '1px solid rgba(0,0,0,0.1)', marginTop: 8, paddingTop: 8 }}>
                              <div className="payroll-summary-item"><span>인건비 (급여+수당)</span><span className="num">{fmtWon(laborCost)}</span></div>
                              <div className="payroll-summary-item"><span>인원</span><span className="num">{b.staff_count || 0}명</span></div>
                              <div className="payroll-summary-item grand">
                                <span>이익</span>
                                <span className="num" style={{ color: profit >= 0 ? '#188038' : '#d93025' }}>
                                  {profit >= 0 ? '+' : ''}{fmtWon(profit)}
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* 전체 합계 */}
                    {branchData.length > 1 && (() => {
                      const totals = branchData.reduce((acc: any, b: any) => ({
                        confirmed: acc.confirmed + (b.confirmed_total || 0),
                        refunded: acc.refunded + (b.refunded_total || 0),
                        pending: acc.pending + (b.pending_total || 0),
                        contracts: acc.contracts + (b.contract_count || 0),
                        salary: acc.salary + (b.total_salary || 0),
                        allowance: acc.allowance + (b.total_allowance || 0),
                        staff: acc.staff + (b.staff_count || 0),
                      }), { confirmed: 0, refunded: 0, pending: 0, contracts: 0, salary: 0, allowance: 0, staff: 0 });
                      const net = totals.confirmed - totals.refunded;
                      const labor = totals.salary + totals.allowance;
                      const profit = net - labor;
                      return (
                        <div className={`payroll-summary-card ${profit >= 0 ? 'green' : 'red'}`} style={{ marginTop: 12 }}>
                          <div className="payroll-summary-card-title">전체 합계</div>
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 8 }}>
                            <div className="payroll-summary-item"><span>확정매출</span><span className="num">{fmtWon(totals.confirmed)}</span></div>
                            <div className="payroll-summary-item"><span>환불</span><span className="num">-{fmtWon(totals.refunded)}</span></div>
                            <div className="payroll-summary-item"><span>순매출</span><span className="num">{fmtWon(net)}</span></div>
                            <div className="payroll-summary-item"><span>계약</span><span className="num">{totals.contracts}건</span></div>
                            <div className="payroll-summary-item"><span>인건비</span><span className="num">{fmtWon(labor)}</span></div>
                            <div className="payroll-summary-item"><span>인원</span><span className="num">{totals.staff}명</span></div>
                          </div>
                          <div className="payroll-summary-item grand" style={{ marginTop: 8 }}>
                            <span>전체 이익</span>
                            <span className="num" style={{ color: profit >= 0 ? '#188038' : '#d93025' }}>
                              {profit >= 0 ? '+' : ''}{fmtWon(profit)}
                            </span>
                          </div>
                        </div>
                      );
                    })()}
                  </>
                )}

                <div className="payroll-footer">
                  <div className="payroll-footer-date">{selectedMonth.replace('-', '년 ')}월 지사별 합산</div>
                  <div className="payroll-footer-company">마이옥션</div>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {tab === 'payroll' && !data && !loading && !selectedUserId && (
        <div className="empty-state">담당자를 선택하면 급여정산 내역이 표시됩니다.</div>
      )}

      {tab === 'business_income' && canAccessBusinessIncome && <BusinessIncomeTab month={selectedMonth} />}
      {tab === 'employee_bonus' && <EmployeeBonusTab month={selectedMonth} users={filteredUsers} />}
      {tab === 'employee_payroll_list' && isAllBranchView && canViewAllEmployeePayroll && <EmployeePayrollListTab month={selectedMonth} users={filteredUsers} />}

      {tab === 'payroll' && canUseWithholdingCalculator && (
        <>
          <button
            type="button"
            className="payroll-withholding-calculator-toggle no-print"
            onClick={() => {
              setWithholdingCalculatorOpen(true);
              setWithholdingCalculatorMinimized(false);
            }}
            aria-label="프리랜서 원천세 조정 계산기 열기"
            title="원천세 조정 계산기"
          >
            🧮
          </button>
          {withholdingCalculatorOpen && (
            <div className={`payroll-calculator-backdrop no-print${withholdingCalculatorMinimized ? ' minimized' : ''}`} role="presentation" onMouseDown={() => {
              if (!withholdingCalculatorMinimized) setWithholdingCalculatorOpen(false);
            }}>
              <section className={`payroll-calculator-dialog${withholdingCalculatorMinimized ? ' minimized' : ''}`} role="dialog" aria-modal={!withholdingCalculatorMinimized} aria-label="프리랜서 원천세 조정 계산기" onMouseDown={(event) => event.stopPropagation()}>
                <div className="payroll-calculator-dialog-header">
                  <strong>프리랜서 원천세 조정 계산기</strong>
                  <div className="payroll-calculator-window-actions">
                    <button
                      type="button"
                      onClick={() => setWithholdingCalculatorMinimized(value => !value)}
                      aria-label={withholdingCalculatorMinimized ? '계산기 창 복원' : '계산기 창 최소화'}
                      title={withholdingCalculatorMinimized ? '창 복원' : '최소화'}
                    >
                      {withholdingCalculatorMinimized ? '□' : '—'}
                    </button>
                    <button type="button" onClick={() => {
                      setWithholdingCalculatorOpen(false);
                      setWithholdingCalculatorMinimized(false);
                    }} aria-label="계산기 종료" title="종료">×</button>
                  </div>
                </div>
                <iframe
                  ref={withholdingCalculatorFrameRef}
                  title="프리랜서 원천세 조정 계산기"
                  srcDoc={withholdingCalculatorHtml}
                  allow="clipboard-write"
                  onLoad={(event) => {
                    const prefill = withholdingCalculatorPrefill(data, selectedMonth);
                    if (prefill) event.currentTarget.contentWindow?.postMessage({ type: 'payroll-withholding-calculator:prefill', contextKey: `${selectedUserId}:${selectedMonth}`, ...prefill }, '*');
                  }}
                />
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// 구간별 누진 성과금 계산 내역
// 0 ~ 501만원 미만: 20%, 501만원 이상 ~ 1501만원 미만: 25%, 1501만원 이상: 30%
function getBonusBreakdown(excess: number) {
  if (excess <= 0) return [];
  const tiers: { label: string; base: number; rate: number; amount: number }[] = [];
  const T1 = 5010000;  // 501만원
  const T2 = 15010000; // 1501만원

  if (excess < T1) {
    tiers.push({ label: '0~501만 미만', base: excess, rate: 20, amount: truncMoney(excess * 0.20) });
  } else if (excess < T2) {
    tiers.push({ label: '0~501만 미만', base: T1, rate: 20, amount: truncMoney(T1 * 0.20) });
    tiers.push({ label: '501만~1,501만 미만', base: excess - T1, rate: 25, amount: truncMoney((excess - T1) * 0.25) });
  } else {
    tiers.push({ label: '0~501만 미만', base: T1, rate: 20, amount: truncMoney(T1 * 0.20) });
    tiers.push({ label: '501만~1,501만 미만', base: T2 - T1, rate: 25, amount: truncMoney((T2 - T1) * 0.25) });
    tiers.push({ label: '1,501만 이상', base: excess - T2, rate: 30, amount: truncMoney((excess - T2) * 0.30) });
  }
  return tiers;
}
