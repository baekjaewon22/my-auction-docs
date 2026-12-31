import { useEffect, useState } from 'react';
import { Link, Outlet, useNavigate, useLocation } from 'react-router-dom';
import { useAuthStore } from '../store';
import { ROLE_LABELS } from '../types';
import type { Role } from '../types';
import { isHeadOfficeBranch, isRestrictedAccountingBranch } from '../lib/branchAliases';
import { canUseBusinessAutomation } from '../../shared/automation-access';
import { canViewAuctionSchedule } from '../../shared/auction-schedule';
import { canViewConsultantJournal } from '../../shared/consultant-journal-access';
import { canViewMarketingBriefings } from '../../shared/marketing-briefing-access';
import { canViewExternalMentions } from '../../shared/external-mentions';
import {
  canUploadBriefingMaterial,
  canViewBriefingMaterial,
} from '../../shared/briefing-material-access';
import { canManageVideoProduction } from '../../shared/video-production';
import { canViewMyStatistics } from '../../shared/my-statistics-access';
import WebPushConsentPrompt from './WebPushConsentPrompt';
import {
  LayoutDashboard, FileText, ClipboardList, CheckCircle,
  Users, UserCog, LogOut, CalendarDays, BarChart3,
  PanelLeftClose, PanelLeftOpen, UserPen, Menu, X, Archive, Network, BookOpen, DollarSign, BookOpenCheck, Receipt, CalendarCheck, PieChart, StickyNote, MessageSquare, DoorOpen, FileSignature, Briefcase, FileSpreadsheet,
  Scale, ExternalLink, Activity, Send, ShieldCheck,
  Moon, Sun, Video, Megaphone, Radar, ContactRound,
  Bell, Settings,
} from 'lucide-react';

// 명승 진단 바로가기 노출 페이지: 대시보드 + 마이페이지 하위 전부
const DIAGNOSIS_BOX_PATHS = ['/journal', '/sales', '/leave', '/rooms', '/minutes', '/contract-tracker'];
function shouldShowDiagnosisBox(pathname: string): boolean {
  if (pathname === '/' || pathname === '/dashboard' || pathname.startsWith('/dashboard/')) return true;
  return DIAGNOSIS_BOX_PATHS.some(base => pathname === base || pathname.startsWith(base + '/'));
}

// 컨설턴트 계약관리: 대표/마스터/총무급 + 정민호 예외
const CONTRACT_TRACKER_EXTRA_IDS = ['2b6b3606-e425-4361-a115-9283cfef842f'];
const PAYROLL_EXTRA_IDS = ['2b6b3606-e425-4361-a115-9283cfef842f'];

const MY_PAGE_ROUTE_PREFIXES = [
  '/admin-notes',
  '/auction-schedule',
  '/journal',
  '/case-progress',
  '/sales',
  '/missing-documents',
  '/minutes',
  '/freelancer-bids',
  '/bid-history',
  '/leave',
  '/personal-calendar',
  '/my-statistics',
  '/business-card',
  '/video-production',
  '/rooms',
] as const;

function isRestrictedAccountingAsstBranch(branch: unknown): boolean {
  return isRestrictedAccountingBranch(branch);
}

export default function Layout() {
  const { user, logout } = useAuthStore();
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof window === 'undefined') return 'light';
    try {
      const saved = localStorage.getItem('theme');
      if (saved === 'dark' || saved === 'light') return saved;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });
  // 명승 진단 박스 펼침 상태 — 기본값 접힘, 사용자 선택은 localStorage 유지
  const [diagnosisOpen, setDiagnosisOpen] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try { return localStorage.getItem('diagnosisOpen') === '1'; } catch { return false; }
  });
  const toggleDiagnosis = (next: boolean) => {
    setDiagnosisOpen(next);
    try { localStorage.setItem('diagnosisOpen', next ? '1' : '0'); } catch { /* */ }
  };

  const handleLogout = () => { logout(); navigate('/login'); };
  const isActive = (path: string) => location.pathname.startsWith(path);
  const isAccountingBookActive = location.pathname === '/accounting' || location.pathname.startsWith('/accounting/');
  const navTo = (path: string) => { navigate(path); setMobileOpen(false); };
  const toggleTheme = () => setTheme((current) => (current === 'dark' ? 'light' : 'dark'));
  const isMyPageRoute = MY_PAGE_ROUTE_PREFIXES.some((path) => location.pathname.startsWith(path));

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    const themeColor = document.querySelector('meta[name="theme-color"]');
    themeColor?.setAttribute('content', theme === 'dark' ? '#0f172a' : '#174ea6');
    try { localStorage.setItem('theme', theme); } catch { /* */ }
  }, [theme]);

  useEffect(() => {
    const mobileViewport = window.matchMedia('(max-width: 1024px)');
    const syncSidebarForViewport = () => {
      if (mobileViewport.matches) {
        // 모바일 메뉴는 별도 오버레이로 열리므로 카테고리와 메뉴명을 항상 표시한다.
        setCollapsed(false);
        return;
      }
      if (
        location.pathname.startsWith('/accounting-session1') ||
        location.pathname.startsWith('/accounting-session2/reports')
      ) {
        setCollapsed(true);
      }
    };

    syncSidebarForViewport();
    if (mobileViewport.addEventListener) {
      mobileViewport.addEventListener('change', syncSidebarForViewport);
      return () => mobileViewport.removeEventListener('change', syncSidebarForViewport);
    }
    mobileViewport.addListener(syncSidebarForViewport);
    return () => mobileViewport.removeListener(syncSidebarForViewport);
  }, [location.pathname]);

  const role = (user?.role || 'member') as Role;
  const isFreelancer = (user as any)?.login_type === 'freelancer' && role !== 'master';
  const isSupport = role === 'support';
  const isRestrictedAsst = role === 'accountant_asst' && isRestrictedAccountingAsstBranch(user?.branch);
  const canApprove = !isFreelancer && ['master', 'ceo', 'cc_ref', 'admin', 'director', 'manager', 'accountant'].includes(role);
  const canViewMarketingBriefingsPage = canViewMarketingBriefings(user);
  const canViewExternalMentionsPage = canViewExternalMentions(user);
  const canViewOrg = !isFreelancer && ['master', 'ceo', 'cc_ref', 'admin', 'director', 'accountant', 'accountant_asst'].includes(role);
  const canManageUsers = !isFreelancer && ['master', 'ceo', 'admin', 'manager', 'accountant', 'accountant_asst'].includes(role);
  const canManage = !isFreelancer && ['master', 'ceo', 'cc_ref', 'admin'].includes(role);
  const canViewBidHistory = (!isFreelancer && ['master', 'ceo', 'cc_ref', 'admin'].includes(role))
    || canUploadBriefingMaterial(user);
  const canViewFreelancerBids = role === 'master'
    || (!isFreelancer && ['ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst'].includes(role));
  const showAuctionSchedule = canViewAuctionSchedule(user);
  const showConsultantJournal = canViewConsultantJournal(user);
  const canAccounting = !isFreelancer && !isSupport && ['master', 'ceo', 'accountant', 'accountant_asst'].includes(role);
  const canPayroll = canAccounting || (!isFreelancer && PAYROLL_EXTRA_IDS.includes(user?.id || ''));
  const canManagementSupport = canAccounting || canPayroll || (!isFreelancer && !isSupport && role === 'admin');
  // 회계분석은 총무보조 제외 (cc_ref도 제외)
  const canFinanceAnalytics = !isFreelancer && !isSupport && (
    ['master', 'ceo', 'accountant'].includes(role) ||
    (role === 'admin' && isHeadOfficeBranch(user?.branch))
  );
  const canViewContractTracker = !isFreelancer && (
    ['master', 'ceo', 'accountant', 'accountant_asst'].includes(role) ||
    CONTRACT_TRACKER_EXTRA_IDS.includes(user?.id || '')
  );
  const canViewMissingDocuments = !isFreelancer && ['master', 'ceo', 'cc_ref', 'admin', 'director', 'manager', 'accountant', 'accountant_asst'].includes(role);
  const canUseDocumentGeneration = canUseBusinessAutomation(user);
  const canViewBriefingArchive = canViewBriefingMaterial(user);
  const canUseMasterAutomationTools = role === 'master';
  const canManageVideoProductionRequests = canManageVideoProduction(user);
  const showMyStatistics = canViewMyStatistics(user);

  const sidebarContent = (
    <>
      <div className="sidebar-header">
        {!collapsed ? (
          <h1 className="logo" onClick={() => navTo('/')} style={{ cursor: 'pointer' }}>
            <img src="/logo2.png" alt="로고" className="sidebar-logo-img" />
            <span className="logo-text-group">
              <span>마이옥션 오피스</span>
              <span className="logo-sub">문서 관리 시스템</span>
            </span>
          </h1>
        ) : (
          <img src="/logo2.png" alt="로고" className="sidebar-logo-img-sm" onClick={() => navTo('/')} style={{ cursor: 'pointer' }} />
        )}
        <button className="mobile-close-btn" onClick={() => setMobileOpen(false)}>
          <X size={20} />
        </button>
      </div>

      <nav className="sidebar-nav">
        <Link to="/dashboard" className={`nav-item ${isActive('/dashboard') ? 'active' : ''}`} title="대시보드" onClick={() => setMobileOpen(false)}>
          <LayoutDashboard size={18} /> {!collapsed && '대시보드'}
        </Link>

        <div className="nav-divider" />
        {!collapsed && <span className="nav-label">마이페이지</span>}
        <Link to="/admin-notes" className={`nav-item ${isActive('/admin-notes') ? 'active' : ''}`} title="사내 커뮤니티" onClick={() => setMobileOpen(false)}>
          <StickyNote size={18} /> {!collapsed && '사내 커뮤니티'}
        </Link>
        {showAuctionSchedule && (
          <Link to="/auction-schedule" className={`nav-item ${isActive('/auction-schedule') ? 'active' : ''}`} title="경매 스케줄" onClick={() => setMobileOpen(false)}>
            <CalendarDays size={18} /> {!collapsed && '경매 스케줄'}
          </Link>
        )}
        {showConsultantJournal && (
          <Link to="/journal" className={`nav-item ${isActive('/journal') ? 'active' : ''}`} title="컨설턴트 일지" onClick={() => setMobileOpen(false)}>
            <CalendarDays size={18} /> {!collapsed && '컨설턴트 일지'}
          </Link>
        )}
        <Link to="/case-progress" className={`nav-item ${isActive('/case-progress') ? 'active' : ''}`} title="명도 진행사항" onClick={() => setMobileOpen(false)}>
          <Briefcase size={18} /> {!collapsed && '명도 진행사항'}
        </Link>
        {!isSupport && (
          <Link to="/sales" className={`nav-item ${isActive('/sales') ? 'active' : ''}`} title="업무성과" onClick={() => setMobileOpen(false)}>
            <DollarSign size={18} /> {!collapsed && '업무성과'}
          </Link>
        )}
        {canViewMissingDocuments && (
          <Link to="/missing-documents" className={`nav-item ${isActive('/missing-documents') ? 'active' : ''}`} title="미제출 문서 현황" onClick={() => setMobileOpen(false)}>
            <FileText size={18} /> {!collapsed && '미제출 문서 현황'}
          </Link>
        )}
        <Link to="/minutes" className={`nav-item ${isActive('/minutes') ? 'active' : ''}`} title="회의록" onClick={() => setMobileOpen(false)}>
          <BookOpen size={18} /> {!collapsed && '회의록'}
        </Link>
        {canViewFreelancerBids && (
          <Link to="/freelancer-bids" className={`nav-item ${isActive('/freelancer-bids') ? 'active' : ''}`} title="입찰 내역" onClick={() => setMobileOpen(false)}>
            <span className="nav-freelancer-bid-icon" aria-hidden="true">F</span> {!collapsed && '입찰 내역'}
          </Link>
        )}
        {!isFreelancer && (
          <Link to="/leave" className={`nav-item ${isActive('/leave') ? 'active' : ''}`} title="연차관리" onClick={() => setMobileOpen(false)}>
            <CalendarCheck size={18} /> {!collapsed && '연차관리'}
          </Link>
        )}
        <Link to="/personal-calendar" className={`nav-item ${isActive('/personal-calendar') ? 'active' : ''}`} title="캘린더" onClick={() => setMobileOpen(false)}>
          <CalendarDays size={18} /> {!collapsed && '캘린더'}
        </Link>
        <Link to="/business-card" className={`nav-item ${isActive('/business-card') ? 'active' : ''}`} title="전자명함" onClick={() => setMobileOpen(false)}>
          <ContactRound size={18} /> {!collapsed && '전자명함'}
        </Link>
        {showMyStatistics && (
          <Link to="/my-statistics" className={`nav-item ${isActive('/my-statistics') ? 'active' : ''}`} title="마이통계" onClick={() => setMobileOpen(false)}>
            <BarChart3 size={18} /> {!collapsed && '마이통계'}
          </Link>
        )}
        {canManageVideoProductionRequests && (
          <Link to="/video-production" className={`nav-item ${isActive('/video-production') ? 'active' : ''}`} title="영상제작 의뢰" onClick={() => setMobileOpen(false)}>
            <Video size={18} /> {!collapsed && '영상제작 의뢰'}
          </Link>
        )}
        <Link to="/rooms" className={`nav-item ${isActive('/rooms') ? 'active' : ''}`} title="회의실 예약" onClick={() => setMobileOpen(false)}>
          <DoorOpen size={18} /> {!collapsed && '회의실 예약'}
        </Link>
        {canUseDocumentGeneration && (
          <>
        <div className="nav-divider" />
        {!collapsed && <span className="nav-label">자료 생성</span>}
        <Link to="/briefing-materials" className={`nav-item ${isActive('/briefing-materials') ? 'active' : ''}`} title="업무 자동화" onClick={() => setMobileOpen(false)}>
          <FileText size={18} /> {!collapsed && <span style={{ paddingLeft: 10 }}>업무 자동화</span>}
        </Link>
        {!isFreelancer && canUseMasterAutomationTools && (
          <Link to="/rights-analysis-guarantee" className={`nav-item ${isActive('/rights-analysis-guarantee') ? 'active' : ''}`} title="권리분석 보증서" onClick={() => setMobileOpen(false)}>
            <FileSignature size={18} /> {!collapsed && <span style={{ paddingLeft: 10 }}>권리분석 보증서</span>}
          </Link>
        )}
        {!isFreelancer && canUseMasterAutomationTools && (
          <Link to="/automation-diagnostics" className={`nav-item ${isActive('/automation-diagnostics') ? 'active' : ''}`} title="자동화 통합 진단" onClick={() => setMobileOpen(false)}>
            <Activity size={18} /> {!collapsed && <span style={{ paddingLeft: 10 }}>자동화 통합 진단</span>}
          </Link>
        )}
          </>
        )}
        {canViewContractTracker && (
          <Link to="/contract-tracker" className={`nav-item ${isActive('/contract-tracker') ? 'active' : ''}`} title="컨설턴트 계약관리" onClick={() => setMobileOpen(false)}>
            <FileSignature size={18} /> {!collapsed && '컨설턴트 계약관리'}
          </Link>
        )}

        <div className="nav-divider" />
        {!collapsed && <span className="nav-label">문서</span>}
        <Link to="/documents" className={`nav-item ${isActive('/documents') ? 'active' : ''}`} title="내 문서" onClick={() => setMobileOpen(false)}>
          <FileText size={18} /> {!collapsed && '내 문서'}
        </Link>
        <Link to="/templates" className={`nav-item ${isActive('/templates') ? 'active' : ''}`} title="템플릿" onClick={() => setMobileOpen(false)}>
          <ClipboardList size={18} /> {!collapsed && '템플릿'}
        </Link>
        <Link to="/expense-receipts/new" className={`nav-item ${isActive('/expense-receipts/new') ? 'active' : ''}`} title="영수증 지출결의" onClick={() => setMobileOpen(false)}>
          <Receipt size={18} /> {!collapsed && '영수증 지출결의'}
        </Link>
        <Link to="/expense-receipts" className={`nav-item ${location.pathname === '/expense-receipts' ? 'active' : ''}`} title="영수증 보관함" onClick={() => setMobileOpen(false)}>
          <Archive size={18} /> {!collapsed && '영수증 보관함'}
        </Link>
        {isFreelancer && (
          <Link to="/review" className={`nav-item ${isActive('/review') ? 'active' : ''}`} title="문서 승인" onClick={() => setMobileOpen(false)}>
            <CheckCircle size={18} /> {!collapsed && '문서 승인'}
          </Link>
        )}
        {!isFreelancer && (
          <Link to="/archive" className={`nav-item ${isActive('/archive') ? 'active' : ''}`} title="문서 보관함" onClick={() => setMobileOpen(false)}>
            <Archive size={18} /> {!collapsed && '문서 보관함'}
          </Link>
        )}
        {isFreelancer && canViewBriefingArchive && (
          <Link to="/archive?category=briefing" className={`nav-item ${isActive('/archive') ? 'active' : ''}`} title="브리핑자료" onClick={() => setMobileOpen(false)}>
            <Archive size={18} /> {!collapsed && '브리핑자료'}
          </Link>
        )}

        {canApprove && (
          <>
            <div className="nav-divider" />
            {!collapsed && <span className="nav-label">관리</span>}
            <Link to="/review" className={`nav-item ${isActive('/review') ? 'active' : ''}`} title="문서 승인" onClick={() => setMobileOpen(false)}>
              <CheckCircle size={18} /> {!collapsed && '문서 승인'}
            </Link>
            {canViewMarketingBriefingsPage && (
              <Link to="/briefings" className={`nav-item ${isActive('/briefings') ? 'active' : ''}`} title="마이옥션 주간브리핑" onClick={() => setMobileOpen(false)}>
                <Megaphone size={18} /> {!collapsed && '마이옥션 주간브리핑'}
              </Link>
            )}
            {canViewExternalMentionsPage && (
              <Link to="/external-mentions" className={`nav-item ${isActive('/external-mentions') ? 'active' : ''}`} title="마이옥션 외부 언급" onClick={() => setMobileOpen(false)}>
                <Radar size={18} /> {!collapsed && '마이옥션 외부 언급'}
              </Link>
            )}
            {canViewBidHistory && (
              <Link to="/bid-history" className={`nav-item ${isActive('/bid-history') ? 'active' : ''}`} title="경매분석" onClick={() => setMobileOpen(false)}>
                <CalendarDays size={18} /> {!collapsed && '경매분석'}
              </Link>
            )}
          </>
        )}

        {/* 통계: master/ceo/admin */}
        {!isFreelancer && ['master', 'ceo', 'admin'].includes(role) && (
          <Link to="/statistics" className={`nav-item ${isActive('/statistics') ? 'active' : ''}`} title="통계" onClick={() => setMobileOpen(false)}>
            <BarChart3 size={18} /> {!collapsed && '통계'}
          </Link>
        )}

        {/* 명도 사건 (외부 수신): 관리자급 + 팀장 (본인 사건 조회) */}
        {!isFreelancer && ['master', 'ceo', 'cc_ref', 'admin', 'accountant', 'accountant_asst', 'manager', 'director'].includes(role) && (
          <Link to="/cases" className={`nav-item ${isActive('/cases') ? 'active' : ''}`} title="명도 사건" onClick={() => setMobileOpen(false)}>
            <Briefcase size={18} /> {!collapsed && '명도 사건'}
          </Link>
        )}

        {canAccounting && (
          <Link to="/lawitgo-settlement-ledger" className={`nav-item ${isActive('/lawitgo-settlement-ledger') ? 'active' : ''}`} title="명승 신정산 원장" onClick={() => setMobileOpen(false)}>
            <FileSpreadsheet size={18} /> {!collapsed && '명승 신정산 원장'}
          </Link>
        )}

        {canManage && (
          <Link to="/teams" className={`nav-item ${isActive('/teams') ? 'active' : ''}`} title="부서관리" onClick={() => setMobileOpen(false)}>
            <Users size={18} /> {!collapsed && '부서관리'}
          </Link>
        )}

        {canViewOrg && (
          <Link to="/org" className={`nav-item ${isActive('/org') ? 'active' : ''}`} title="조직도" onClick={() => setMobileOpen(false)}>
            <Network size={18} /> {!collapsed && '조직도'}
          </Link>
        )}

        {canManageUsers && (
          <Link to="/users" className={`nav-item ${isActive('/users') ? 'active' : ''}`} title="사용자 관리" onClick={() => setMobileOpen(false)}>
            <UserCog size={18} /> {!collapsed && '사용자 관리'}
          </Link>
        )}

        {!isFreelancer && ['master', 'accountant', 'admin'].includes(role) && (
          <Link to="/link-review" className={`nav-item ${isActive('/link-review') ? 'active' : ''}`} title="외근 link 검수" onClick={() => setMobileOpen(false)}>
            <Briefcase size={18} /> {!collapsed && '외근 link 검수'}
          </Link>
        )}
        {!isFreelancer && ['master', 'ceo', 'cc_ref', 'admin'].includes(role) && (
          <Link to="/alimtalk-logs" className={`nav-item ${isActive('/alimtalk-logs') ? 'active' : ''}`} title="카카오 발송내역" onClick={() => setMobileOpen(false)}>
            <MessageSquare size={18} /> {!collapsed && '카카오 발송내역'}
          </Link>
        )}
        {role === 'master' && (
          <Link to="/lawitgo-winning-admin" className={`nav-item ${isActive('/lawitgo-winning-admin') ? 'active' : ''}`} title="Lawitgo 낙찰 전송 관리" onClick={() => setMobileOpen(false)}>
            <Send size={18} /> {!collapsed && 'Lawitgo 낙찰 전송 관리'}
          </Link>
        )}
        {canManagementSupport && (
          <>
            <div className="nav-divider" />
            {!collapsed && <span className="nav-label">회계</span>}
            {canAccounting && (
              <Link to="/accounting" className={`nav-item ${isAccountingBookActive ? 'active' : ''}`} title="회계장부" onClick={() => setMobileOpen(false)}>
                <BookOpenCheck size={18} /> {!collapsed && '회계장부'}
              </Link>
            )}
            {canAccounting && (
              <Link to="/expense-receipts/manage" className={`nav-item ${isActive('/expense-receipts/manage') ? 'active' : ''}`} title="지출결의 결재 관리" onClick={() => setMobileOpen(false)}>
                <ShieldCheck size={18} /> {!collapsed && '지출결의 결재관리'}
              </Link>
            )}
            {canPayroll && (
              <Link to="/payroll" className={`nav-item ${isActive('/payroll') ? 'active' : ''}`} title="급여정산" onClick={() => setMobileOpen(false)}>
                <Receipt size={18} /> {!collapsed && '급여정산'}
              </Link>
            )}
            {canFinanceAnalytics && (
              <Link to="/finance-analytics" className={`nav-item ${isActive('/finance-analytics') ? 'active' : ''}`} title="회계분석" onClick={() => setMobileOpen(false)}>
                <PieChart size={18} /> {!collapsed && '회계분석'}
              </Link>
            )}
            <Link to="/management-support" className={`nav-item ${isActive('/management-support') ? 'active' : ''}`} title="경영지원" onClick={() => setMobileOpen(false)}>
              <Briefcase size={18} /> {!collapsed && '경영지원'}
            </Link>
            {canAccounting && !isRestrictedAsst && (
              <Link to="/accounting-session2/reports" className={`nav-item ${isActive('/accounting-session2/reports') ? 'active' : ''}`} title="출력물" onClick={() => setMobileOpen(false)}>
                <FileSpreadsheet size={18} /> {!collapsed && '출력물'}
              </Link>
            )}
          </>
        )}
        {role === 'master' && (
          <>
            <div className="nav-divider" />
            {!collapsed && <span className="nav-label">개발자 설정</span>}
            <Link to="/developer-settings" className={`nav-item ${isActive('/developer-settings') ? 'active' : ''}`} title="Codex 대화 로그" onClick={() => setMobileOpen(false)}>
              <Settings size={18} /> {!collapsed && 'Codex 대화 로그'}
            </Link>
          </>
        )}
        <div className="nav-divider" />
        {!collapsed && <span className="nav-label">설정</span>}
        <Link to="/notification-settings" className={`nav-item ${isActive('/notification-settings') ? 'active' : ''}`}
          title="알림 설정" onClick={() => setMobileOpen(false)}>
          <Bell size={18} /> {!collapsed && '알림 설정'}
        </Link>
      </nav>

      <div className="sidebar-footer">
        {!collapsed && (
          <div className="user-info">
            <div className="user-avatar">{user?.name?.charAt(0)}</div>
            <div className="user-details">
              <div className="user-name">{user?.name}</div>
              <div className="user-role">
                {user?.position_title || ROLE_LABELS[role]}
                {user?.branch && ` · ${user.branch}`}
                {user?.department && ` · ${user.department}`}
              </div>
            </div>
          </div>
        )}
        {collapsed && (
          <div className="user-avatar" style={{ margin: '0 auto 8px' }}>{user?.name?.charAt(0)}</div>
        )}
        <div className="sidebar-footer-btns">
          <button
            onClick={toggleTheme}
            className="btn-footer theme-toggle-btn"
            title={theme === 'dark' ? '라이트모드로 변경' : '다크모드로 변경'}
            aria-pressed={theme === 'dark'}
          >
            {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />} {!collapsed && (theme === 'dark' ? '라이트모드' : '다크모드')}
          </button>
          <button onClick={() => navTo('/profile')} className="btn-footer" title="내 정보 수정">
            <UserPen size={14} /> {!collapsed && '내 정보 수정'}
          </button>
          <button onClick={handleLogout} className="btn-footer" title="로그아웃">
            <LogOut size={14} /> {!collapsed && '로그아웃'}
          </button>
        </div>
        <button onClick={() => setCollapsed(!collapsed)} className="btn-collapse desktop-only" title={collapsed ? '펼치기' : '접기'}>
          {collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}
          {!collapsed && <span>접기</span>}
        </button>
      </div>
    </>
  );

  return (
    <div className={`app-layout ${collapsed ? 'sidebar-collapsed' : ''}`}>
      <WebPushConsentPrompt />
      {/* Mobile header */}
      <div className="mobile-header">
        <button
          className="mobile-menu-btn"
          onClick={() => {
            setCollapsed(false);
            setMobileOpen(true);
          }}
          aria-label="전체 메뉴 열기"
        >
          <Menu size={22} />
        </button>
        <span className="mobile-title">마이옥션 오피스</span>
        <button
          type="button"
          className="mobile-theme-btn"
          onClick={toggleTheme}
          aria-label={theme === 'dark' ? '라이트모드로 변경' : '다크모드로 변경'}
          aria-pressed={theme === 'dark'}
        >
          {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
        </button>
        <div className="mobile-avatar" onClick={() => navTo('/profile')}>
          {user?.name?.charAt(0)}
        </div>
      </div>

      {/* Mobile overlay */}
      {mobileOpen && <div className="mobile-overlay" onClick={() => setMobileOpen(false)} />}

      {/* Sidebar */}
      <aside className={`sidebar ${collapsed ? 'collapsed' : ''} ${mobileOpen ? 'mobile-open' : ''}`}>
        {sidebarContent}
      </aside>

      <main className={`main-content${isMyPageRoute ? ' my-page-dark-scope' : ''}`}>
        <Outlet />
      </main>

      {/* 명승 진단 바로가기 — 대시보드 + 마이페이지 하위 전부 (접기/펼치기) */}
      {shouldShowDiagnosisBox(location.pathname) && (
        diagnosisOpen ? (
          <aside className="diagnosis-floating-box" aria-label="명승 진단 바로가기">
            <button
              type="button"
              className="diagnosis-collapse-btn"
              onClick={() => toggleDiagnosis(false)}
              aria-label="접기"
              title="접기"
            >
              <X size={12} />
            </button>
            <div className="diagnosis-floating-title">
              <ExternalLink size={11} />
              <span>명승</span>
            </div>
            <a
              href="https://www.lawitgo.com/diagnosis/?funnel=moffice"
              target="_blank"
              rel="noopener noreferrer"
              className="diagnosis-floating-link"
            >
              <Scale size={14} />
              <span>명도비/정액제</span>
            </a>
          </aside>
        ) : (
          <button
            type="button"
            className="diagnosis-floating-toggle"
            onClick={() => toggleDiagnosis(true)}
            aria-label="명승 진단 바로가기 펼치기"
            title="명승 진단"
          >
            <Scale size={18} />
          </button>
        )
      )}
    </div>
  );
}
