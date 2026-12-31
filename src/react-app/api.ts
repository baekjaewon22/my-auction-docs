import type { CompanyHoliday } from '../shared/work-calendar.ts';
import { runtimeUrl } from './lib/runtimeUrl.ts';

const BASE = runtimeUrl('/api');

export interface AutomationGenerationLog {
  id: string;
  user_id: string;
  task_id: string;
  output_type: string;
  file_name: string;
  success: boolean;
  message: string;
  agent_version: string;
  issue_count: number;
  review_status: 'open' | 'reviewed' | 'resolved';
  review_note: string;
  created_at: string;
  updated_at: string;
  consultant_name?: string;
  branch?: string;
  department?: string;
  position_title?: string;
  diagnostics: Array<{ section: string; status: 'ok' | 'warning' | 'error' | 'skipped'; message: string }>;
}

export interface AutomationDiagnosticConsultant {
  id: string;
  name: string;
  branch?: string;
  department?: string;
  position_title?: string;
}

export interface WebPushSubscriptionInfo {
  id: string;
  provider: string;
  device_label: string;
  active: number;
  last_success_at?: string | null;
  last_failure_at?: string | null;
  last_failure_code?: string;
  created_at: string;
  updated_at: string;
}

export interface WebPushDiagnostics {
  configured: boolean;
  summary: { total: number; active: number; active_users: number };
  recent: Array<{
    id: string;
    event_type: string;
    status: 'sent' | 'failed' | 'skipped';
    status_code?: number | null;
    error_code?: string;
    created_at: string;
    user_name?: string;
    provider?: string;
    device_label?: string;
  }>;
}

export interface WebPushSetupStatus {
  scope_label: string;
  total_count: number;
  missing: Array<{
    id: string;
    name: string;
    role: string;
    branch: string;
    department: string;
    active_push_count: number;
  }>;
}

export interface CodexConversationSummary {
  id: string;
  source_session_id: string;
  title: string;
  source: 'codex';
  working_directory: string;
  client_version: string;
  message_count: number;
  started_at: string;
  last_message_at: string;
  created_at: string;
  updated_at: string;
}

export interface CodexConversationDetail extends CodexConversationSummary {
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content: string;
    created_at: string;
  }>;
}

export interface CodexSyncStatus {
  conversation_count: number;
  latest_sync_at: string | null;
  latest_message_at: string | null;
  active_token_count: number;
  latest_token_use_at: string | null;
  retention_days: number;
}

export interface LawitgoProgressItem {
  id: string;
  title: string;
  caseNumber: string;
  court: string;
  status: string;
  statusLabel: string;
  stage: string;
  stageLabel: string;
  progressSummary: string;
  updatedAt: string;
  consultantName: string;
  clientName: string;
  receivedAt: string;
  caseType: string;
}

export interface LawitgoWinningRepairItem {
  sales_record_id: string;
  status: 'pending' | 'blocked' | 'sending' | 'sent' | 'failed';
  customer_name: string;
  customer_phone: string;
  court: string;
  case_number: string;
  property_type: string;
  winning_date: string;
  assignee_user_id: string;
  assignee_name: string;
  assignee_branch: string;
  lawitgo_consultant_id: string;
  missing_fields: string[];
}

export interface LawitgoWinningRepairAssignee {
  id: string;
  name: string;
  branch: string;
  consultant_id: string;
}

export type LawitgoWinningRepairPayload = Pick<
  LawitgoWinningRepairItem,
  'customer_name' | 'customer_phone' | 'court' | 'case_number' | 'property_type' | 'winning_date' | 'assignee_user_id'
>;

export interface LawitgoWinningRepairResponse {
  item: LawitgoWinningRepairItem;
  assignees: LawitgoWinningRepairAssignee[];
}

export interface ExpenseReceiptAttachment {
  id: string;
  file_name: string;
  file_type: string;
  file_size: number;
  sha256: string;
  sort_order: number;
  created_at: string;
  preview_url: string;
}

export interface ExpenseReceiptArtifact {
  file_name: string;
  file_size: number;
  drive_file_id: string;
  drive_folder_path: string;
  drive_backed_up_at: string | null;
  purged_at: string | null;
  download_url: string;
}

export interface ExpenseReceiptDetail {
  document_id: string;
  status: 'draft' | 'submitted' | 'approved' | 'rejected';
  cancel_requested: number;
  cancel_reason: string;
  cancelled: number;
  attachments: ExpenseReceiptAttachment[];
  artifact: ExpenseReceiptArtifact | null;
  drive_status: 'pending' | 'failed' | 'success';
  drive_error: string;
  approved_at: string | null;
  actual_approver_id: string | null;
  actual_approver_name: string;
  actual_approver_role: string;
  site_purged: boolean;
  retention_eligible_at: string | null;
}

export interface ExpenseReceiptArchiveItem {
  document_id: string;
  title: string;
  status: 'draft' | 'submitted' | 'approved' | 'rejected';
  cancel_requested: number;
  cancel_reason: string;
  cancelled: number;
  author_id: string;
  author_name: string;
  branch: string;
  department: string;
  created_at: string;
  updated_at: string;
  attachment_count: number;
  total_file_size: number;
  approved_at: string | null;
  actual_approver_id: string | null;
  actual_approver_name: string;
  actual_approver_role: string;
  drive_status: 'pending' | 'failed' | 'success';
  drive_file_id: string | null;
  drive_backed_up_at: string | null;
  pdf_available: boolean;
  site_purged: boolean;
  reject_reason: string;
  last_action: '' | 'approved' | 'rejected';
  last_actor_name: string;
  last_actor_role: string;
  last_action_comment: string;
  last_action_at: string | null;
}

export interface PersonalCalendarEvent {
  id: string;
  event_date: string;
  end_date: string;
  title: string;
  content: string;
  color: string;
  all_day: number;
  created_at: string;
  updated_at: string;
  source_type?: 'personal' | 'auction_bid' | 'auction_inspection' | 'video_production';
  source_id?: string;
  video_production_phase?: 'request' | 'result';
  video_type?: VideoProductionType;
  video_type_label?: string;
  video_quantity?: number;
  video_unit_amount?: number;
  video_amount?: number;
  video_status?: VideoProductionStatus;
  video_status_label?: string;
  branch?: string;
  assignee_name?: string;
  position_title?: string;
  activity_type?: '입찰' | '임장';
  client_name?: string;
  court?: string;
  case_no?: string;
  item_no?: string;
  property_category?: string;
  property_type?: string;
  bid_result?: 'pending' | 'won' | 'failed' | 'cancelled' | 'withdrawn';
  automatic_cancel?: number;
  can_edit_bid_result?: 0 | 1;
  bid_result_block_reason?: string;
  management?: {
    origin_kind: 'direct_bid' | 'inspection' | 'inspection_bid_projection';
    source_id: string;
    source_target_date: string;
    can_edit: 0 | 1;
    can_delete: 0 | 1;
    edit_url: string;
    revision: string;
    block_reason?: string;
    delete_warning?: string;
  };
}

export type VideoProductionType = 'short_form' | 'long_form';
export type VideoProductionStatus = 'requested' | 'confirmed';

export interface VideoProductionRequestItem {
  id: string;
  assignee_user_id: string;
  assignee_name?: string;
  assignee_branch?: string;
  assignee_department?: string;
  assignee_position_title?: string;
  video_type: VideoProductionType;
  status: VideoProductionStatus;
  quantity: number;
  unit_amount: number;
  amount: number;
  request_date: string;
  provided_date: string;
  submit_due_date: string;
  result_received_date: string;
  title: string;
  memo: string;
  created_by: string;
  created_by_name?: string;
  updated_by: string;
  updated_by_name?: string;
  created_at: string;
  updated_at: string;
}

export interface AuctionBidResultEntry {
  id: string;
  user_id: string;
  user_name: string;
  target_date: string;
  activity_subtype: string;
  data: string;
  missing_fields?: string[];
}

export interface AuctionBidScheduleSaveResponse {
  success: boolean;
  schedule_id: string;
}

export interface AuctionBidResultSaveResponse extends AuctionBidScheduleSaveResponse {
  sales_record_id?: string | null;
  sales_status?: string | null;
  proxy_sales_record_id?: string | null;
  phone_required?: boolean;
}

export interface AuctionBidPriceSaveResponse extends AuctionBidScheduleSaveResponse {
  missing_fields: string[];
}

export interface TodayBidDashboardEntry {
  id: string;
  branch: string;
  assignee_name: string;
  position_title: string;
  property_category: string;
  property_type: string;
  court: string;
  case_no: string;
  item_no: string;
  bid_result: 'pending' | 'won' | 'failed' | 'cancelled' | 'withdrawn';
}

export type AuctionStoryStage = 'inspection' | 'briefing' | 'bid';

export interface AuctionStoryAnomaly {
  id: string;
  reference_date: string;
  branch: string;
  assignee_id: string;
  assignee_name: string;
  position_title: string;
  property_category: string;
  property_type: string;
  court: string;
  case_no: string;
  item_no: string;
  client_name: string;
  inspection_date: string;
  briefing_date: string;
  bid_date: string;
  bid_result: 'won' | 'failed';
  missing_stages: AuctionStoryStage[];
}

function getToken(): string | null {
  return localStorage.getItem('token');
}

// 활동 로그 페이지 식별: 'sales' | 'accounting' (각 페이지가 mount 시 setSourcePage 호출)
let currentSourcePage: string = 'sales';
export function setSourcePage(page: 'sales' | 'accounting'): void {
  currentSourcePage = page;
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Source-Page': currentSourcePage,
    ...(options.headers as Record<string, string> || {}),
  };
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  const res = await fetch(`${BASE}${path}`, { ...options, headers });

  if (res.status === 401 && path !== '/auth/login') {
    localStorage.removeItem('token');
    // /auth/me는 loadUser에서 처리하므로 리다이렉트하지 않음
    if (!path.includes('/auth/me')) {
      window.location.href = '/login';
    }
    throw new Error('Unauthorized');
  }

  let data: any;
  try {
    data = await res.json();
  } catch {
    throw new Error(res.ok ? '응답 처리 중 오류가 발생했습니다.' : '서버 오류가 발생했습니다.');
  }
  if (!res.ok) {
    throw new Error(data?.error || '요청 처리에 실패했습니다.');
  }
  return data as T;
}

async function formRequest<T>(path: string, form: FormData): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = { 'X-Source-Page': currentSourcePage };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path}`, { method: 'POST', headers, body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || '파일을 제출하지 못했습니다.');
  return data as T;
}

async function authenticatedDownload(path: string, fallbackFileName: string): Promise<void> {
  const token = getToken();
  const res = await fetch(`${BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || '파일을 다운로드하지 못했습니다.');
  }
  const disposition = res.headers.get('Content-Disposition') || '';
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  let fileName = fallbackFileName;
  try { if (encoded) fileName = decodeURIComponent(encoded); } catch { /* use fallback */ }
  const url = URL.createObjectURL(await res.blob());
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

async function authenticatedBlobUrl(path: string): Promise<string> {
  const token = getToken();
  const res = await fetch(`${BASE}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.error || '이미지를 불러오지 못했습니다.');
  }
  return URL.createObjectURL(await res.blob());
}

// Auth
export const api = {
  introductionViews: {
    report: (from: string, to: string) => request<import('../shared/introduction-views').IntroductionViewReport>(`/introduction-views/report?${new URLSearchParams({ from, to })}`),
  },
  developerSettings: {
    codexConversations: () => request<{ conversations: CodexConversationSummary[] }>(
      '/developer-settings/codex-conversations',
    ),
    codexConversation: (id: string) => request<{ conversation: CodexConversationDetail }>(
      '/developer-settings/codex-conversations/' + encodeURIComponent(id),
    ),
    deleteCodexConversation: (id: string) => request<{ success: boolean }>(
      '/developer-settings/codex-conversations/' + encodeURIComponent(id),
      { method: 'DELETE' },
    ),
    codexSyncStatus: () => request<CodexSyncStatus>('/developer-settings/codex-sync-status'),
    updateCodexSyncSettings: (retentionDays: number) => request<{ success: boolean; retention_days: number }>(
      '/developer-settings/codex-sync-settings',
      { method: 'PUT', body: JSON.stringify({ retention_days: retentionDays }) },
    ),
  },

  auth: {
    login: (email: string, password: string, login_type?: string) =>
      request<{ token: string; user: import('./types').User }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password, login_type }),
      }),
    register: (email: string, password: string, name: string, phone: string, branch?: string, login_type?: string) =>
      request<{ message: string }>('/auth/register', {
        method: 'POST',
        body: JSON.stringify({ email, password, name, phone, branch, login_type }),
      }),
    forgotSend: (email: string, name: string, phone: string) =>
      request<{ success: boolean; message: string; challenge_id: string }>('/auth/forgot-password/send', {
        method: 'POST', body: JSON.stringify({ email, name, phone }),
      }),
    forgotVerify: (challenge_id: string, code: string) =>
      request<{ success: boolean; reset_token: string }>('/auth/forgot-password/verify', {
        method: 'POST', body: JSON.stringify({ challenge_id, code }),
      }),
    forgotReset: (reset_token: string, new_password: string) =>
      request<{ success: boolean; message: string }>('/auth/forgot-password/reset', {
        method: 'POST', body: JSON.stringify({ reset_token, new_password }),
      }),
    me: () => request<{ user: import('./types').User }>('/auth/me'),
  },

  auctionReference: {
    list: (type: 'rights' | 'legal' | 'checklist') =>
      request<{ items: Array<{ id: string; type: 'rights' | 'legal' | 'checklist'; category?: string; title: string; content: string; created_at?: string; updated_at?: string }> }>(
        '/auction-reference/items?type=' + encodeURIComponent(type)
      ),
    save: (data: { id?: string; type: 'rights' | 'legal' | 'checklist'; category?: string; title: string; content: string }) =>
      request<{ success: boolean; item: { id: string; type: 'rights' | 'legal' | 'checklist'; category?: string; title: string; content: string } }>(
        '/auction-reference/items',
        { method: 'POST', body: JSON.stringify(data) }
      ),
    remove: (id: string) =>
      request<{ success: boolean }>('/auction-reference/items/' + encodeURIComponent(id), { method: 'DELETE' }),
  },

  personalCalendar: {
    list: (from: string, to: string) =>
      request<{ events: PersonalCalendarEvent[]; holidays: CompanyHoliday[] }>(
        `/personal-calendar/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
      ),
    deleteAuctionEvent: (
      sourceId: string,
      data: {
        source_type: 'auction_bid' | 'auction_inspection';
        revision: string;
        reason?: string;
      },
    ) => request<{ success: boolean; deleted_source_ids: string[]; audit_id: string }>(
      `/personal-calendar/auction-events/${encodeURIComponent(sourceId)}`,
      { method: 'DELETE', body: JSON.stringify(data) },
    ),
    todayBids: () => request<{ date: string; bids: TodayBidDashboardEntry[] }>('/personal-calendar/today-bids'),
    storyAnomalies: (params: { month?: string; date?: string; branch?: string } = {}) => {
      const query = new URLSearchParams();
      if (params.month) query.set('month', params.month);
      if (params.date) query.set('date', params.date);
      if (params.branch) query.set('branch', params.branch);
      return request<{
        month: string;
        date: string;
        from: string;
        to: string;
        selected_branch: string;
        available_branches: string[];
        counts: { total: number; missing_inspection: number; missing_briefing: number; won: number; failed: number };
        daily_counts: Record<string, { total: number; missing_inspection: number; missing_briefing: number; won: number; failed: number }>;
        anomalies: AuctionStoryAnomaly[];
      }>(`/personal-calendar/story-anomalies${query.toString() ? `?${query}` : ''}`);
    },
  },

  videoProduction: {
    options: () =>
      request<{
        users: Array<{ id: string; name: string; role: string; branch: string; department: string; position_title?: string; login_type?: string }>;
        types: Array<{ value: VideoProductionType; label: string; default_amount: number }>;
        statuses: Array<{ value: VideoProductionStatus; label: string }>;
      }>('/video-production-requests/options'),
    list: (params: { month?: string; assignee_user_id?: string; status?: VideoProductionStatus | '' } = {}) => {
      const q = new URLSearchParams();
      if (params.month) q.set('month', params.month);
      if (params.assignee_user_id) q.set('assignee_user_id', params.assignee_user_id);
      if (params.status) q.set('status', params.status);
      return request<{
        month: string;
        items: VideoProductionRequestItem[];
        summary: { confirmed_count: number; short_count: number; long_count: number; total_amount: number };
      }>('/video-production-requests' + (q.toString() ? '?' + q.toString() : ''));
    },
    create: (data: Partial<VideoProductionRequestItem>) =>
      request<{ success: boolean; item: VideoProductionRequestItem }>('/video-production-requests', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<VideoProductionRequestItem>) =>
      request<{ success: boolean; item: VideoProductionRequestItem }>('/video-production-requests/' + encodeURIComponent(id), {
        method: 'PUT',
        body: JSON.stringify(data),
      }),
    reopen: (id: string) =>
      request<{ success: boolean; item: VideoProductionRequestItem }>('/video-production-requests/' + encodeURIComponent(id) + '/reopen', { method: 'POST' }),
    setResultDate: (id: string, result_received_date: string) =>
      request<{ success: boolean; item: VideoProductionRequestItem }>('/video-production-requests/' + encodeURIComponent(id) + '/result-date', {
        method: 'POST',
        body: JSON.stringify({ result_received_date }),
      }),
    delete: (id: string) =>
      request<{ success: boolean }>('/video-production-requests/' + encodeURIComponent(id), { method: 'DELETE' }),
  },

  automationDiagnostics: {
    save: (data: { task_id: string; output_type: string; file_name?: string; success: boolean; message?: string; agent_version?: string; diagnostics: unknown[] }) =>
      request<{ success: boolean; id: string; issue_count: number }>('/report/diagnostics', { method: 'POST', body: JSON.stringify(data) }),
    list: (params: { user_id?: string; review_status?: string; limit?: number } = {}) => {
      const q = new URLSearchParams();
      if (params.user_id) q.set('user_id', params.user_id);
      if (params.review_status) q.set('review_status', params.review_status);
      if (params.limit) q.set('limit', String(params.limit));
      return request<{ items: AutomationGenerationLog[]; consultants: AutomationDiagnosticConsultant[] }>(`/report/diagnostics${q.toString() ? `?${q}` : ''}`);
    },
    update: (id: string, data: { review_status: 'open' | 'reviewed' | 'resolved'; review_note?: string }) =>
      request<{ success: boolean }>(`/report/diagnostics/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) }),
  },

  webPush: {
    config: () => request<{ supported: boolean; public_key?: string; reason?: string }>('/web-push/config'),
    subscriptions: () => request<{ subscriptions: WebPushSubscriptionInfo[] }>('/web-push/subscriptions'),
    currentSubscription: (endpoint: string) =>
      request<{ owned: boolean; active: boolean }>('/web-push/subscriptions/current', {
        method: 'POST', body: JSON.stringify({ endpoint }),
      }),
    subscribe: (subscription: PushSubscriptionJSON, device_label: string) =>
      request<{ success: boolean; subscription_id: string }>('/web-push/subscriptions', {
        method: 'POST', body: JSON.stringify({ subscription, device_label }),
      }),
    unsubscribe: (endpoint: string) =>
      request<{ success: boolean }>('/web-push/subscriptions', {
        method: 'DELETE', body: JSON.stringify({ endpoint }),
      }),
    selfTest: () => request<{ supported: boolean; reason?: string; sent?: number; failed?: number }>('/web-push/self-test', { method: 'POST' }),
    diagnostics: () => request<WebPushDiagnostics>('/web-push/diagnostics'),
    setupStatus: () => request<WebPushSetupStatus>('/web-push/setup-status'),
  },

  users: {
    list: () => request<{ users: import('./types').User[] }>('/users'),
    pending: () => request<{ users: import('./types').User[] }>('/users/pending'),
    approve: (id: string, department?: string) =>
      request('/users/' + id + '/approve', { method: 'POST', body: JSON.stringify({ department }) }),
    reject: (id: string) =>
      request('/users/' + id + '/reject', { method: 'POST' }),
    updateRole: (id: string, role: string, branch?: string, department?: string, resigned_at?: string) =>
      request('/users/' + id + '/role', { method: 'PUT', body: JSON.stringify({ role, branch, department, resigned_at }) }),
    delete: (id: string) =>
      request('/users/' + id, { method: 'DELETE' }),
    update: (id: string, data: {
      name?: string;
      password?: string;
      current_password?: string;
      phone?: string;
      branch?: string;
      department?: string;
      position_title?: string;
      api_key?: string;
      myauction_id?: string;
      myauction_pw?: string;
      report_permission?: 'basic' | 'special';
    }) =>
      request('/users/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    convertToEmployee: (id: string, data: { salary: number; grade?: string; position_allowance?: number; effective_month?: string }) =>
      request<{ success: boolean; user: import('./types').User; account: import('./types').UserAccounting }>(
        '/users/' + id + '/convert-to-employee',
        { method: 'PUT', body: JSON.stringify(data) },
      ),
    freelancerConversionImpact: (id: string) =>
      request<{
        impact: import('../shared/employment-conversion').FreelancerConversionImpact;
        blockers: string[];
      }>('/users/' + id + '/freelancer-conversion-impact'),
    convertToFreelancer: (id: string, data: {
      commission_rate: number;
      position_allowance?: number;
      ssn?: string;
      address?: string;
      effective_month?: string;
      resolve_pending_work?: boolean;
    }) =>
      request<{
        success: boolean;
        user: import('./types').User;
        account: import('./types').UserAccounting;
        impact: import('../shared/employment-conversion').FreelancerConversionImpact;
        cleanup?: {
          cancelled_leave_requests: number;
          cancelled_non_myauction_documents: number;
          reassigned_approval_steps: number;
          reassigned_to: string;
        };
      }>(
        '/users/' + id + '/convert-to-freelancer',
        { method: 'PUT', body: JSON.stringify(data) },
      ),
    saveSignature: (id: string, signature_data: string) =>
      request('/users/' + id + '/signature', { method: 'PUT', body: JSON.stringify({ signature_data }) }),
    deleteSignature: (id: string) =>
      request('/users/' + id + '/signature', { method: 'DELETE' }),
    getAlimtalkSettings: (id: string) =>
      request<{ branches: string }>('/users/' + id + '/alimtalk-settings'),
    updateAlimtalkSettings: (id: string, branches: string) =>
      request('/users/' + id + '/alimtalk-settings', { method: 'PUT', body: JSON.stringify({ branches }) }),
  },

  teams: {
    list: () => request<{ teams: import('./types').Team[] }>('/teams'),
    create: (name: string, description?: string) =>
      request<{ team: import('./types').Team }>('/teams', {
        method: 'POST',
        body: JSON.stringify({ name, description }),
      }),
    update: (id: string, data: { name?: string; description?: string }) =>
      request('/teams/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request('/teams/' + id, { method: 'DELETE' }),
    members: (id: string) => request<{ members: import('./types').User[] }>('/teams/' + id + '/members'),
    addMember: (teamId: string, userId: string) =>
      request('/teams/' + teamId + '/members', {
        method: 'POST',
        body: JSON.stringify({ user_id: userId }),
      }),
    removeMember: (teamId: string, userId: string) =>
      request('/teams/' + teamId + '/members/' + userId, { method: 'DELETE' }),
  },

  templates: {
    list: () => request<{ templates: import('./types').Template[] }>('/templates'),
    get: (id: string) => request<{ template: import('./types').Template }>('/templates/' + id),
    create: (data: { title: string; description?: string; content: string; category?: string; is_myauction?: number }) =>
      request<{ template: import('./types').Template }>('/templates', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    update: (id: string, data: Partial<import('./types').Template>) =>
      request('/templates/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request('/templates/' + id, { method: 'DELETE' }),
  },

  documents: {
    list: (statusOrOpts?: string | { status?: string; author_id?: string; since?: string; exclude_drafts?: boolean; approval_only?: boolean; fields?: string; limit?: number }) => {
      // 하위 호환: 문자열로 status만 받던 이전 시그니처 유지
      let qs = '';
      if (typeof statusOrOpts === 'string') {
        qs = statusOrOpts ? '?status=' + encodeURIComponent(statusOrOpts) : '';
      } else if (statusOrOpts) {
        const params = new URLSearchParams();
        if (statusOrOpts.status) params.set('status', statusOrOpts.status);
        if (statusOrOpts.author_id) params.set('author_id', statusOrOpts.author_id);
        if (statusOrOpts.since) params.set('since', statusOrOpts.since);
        if (statusOrOpts.exclude_drafts) params.set('exclude_drafts', 'true');
        if (statusOrOpts.approval_only) params.set('approval_only', 'true');
        if (statusOrOpts.fields) params.set('fields', statusOrOpts.fields);
        if (statusOrOpts.limit) params.set('limit', String(statusOrOpts.limit));
        const s = params.toString();
        qs = s ? '?' + s : '';
      }
      return request<{ documents: import('./types').Document[] }>('/documents' + qs);
    },
    get: (id: string) => request<{ document: import('./types').Document }>('/documents/' + id),
    viewPdfUrl: (id: string) => authenticatedBlobUrl('/documents/' + encodeURIComponent(id) + '/pdf'),
    create: (data: { title: string; content?: string; template_id?: string }) =>
      request<{ document: import('./types').Document }>('/documents', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    update: (id: string, data: { title?: string; content?: string }) =>
      request('/documents/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request('/documents/' + id, { method: 'DELETE' }),
    submit: (id: string) => request('/documents/' + id + '/submit', { method: 'POST' }),
    approveRevert: (id: string) => request('/documents/' + id + '/approve-revert', { method: 'POST' }),
    approve: (id: string, data?: { step_id?: string; comment?: string }) =>
      request('/documents/' + id + '/approve', {
        method: 'POST',
        body: data ? JSON.stringify(data) : undefined,
      }),
    reject: (id: string, reasonOrData?: string | { step_id?: string; reason?: string }) =>
      request('/documents/' + id + '/reject', {
        method: 'POST',
        body: JSON.stringify(typeof reasonOrData === 'string' ? { reason: reasonOrData } : (reasonOrData || {})),
      }),
    logs: (id: string) => request<{ logs: import('./types').DocumentLog[] }>('/documents/' + id + '/logs'),
    steps: (id: string) => request<{ steps: import('./types').ApprovalStep[] }>('/documents/' + id + '/steps'),
    stepsBatch: (ids: string[]) =>
      request<{ steps: Record<string, import('./types').ApprovalStep[]> }>('/documents/steps-batch', {
        method: 'POST', body: JSON.stringify({ ids }),
      }),
    cancelRequest: (id: string, reason: string) =>
      request('/documents/' + id + '/cancel-request', { method: 'POST', body: JSON.stringify({ reason }) }),
    cancelApprove: (id: string) =>
      request('/documents/' + id + '/cancel-approve', { method: 'POST' }),
    cancelRequests: () =>
      request<{ documents: import('./types').Document[] }>('/documents/cancel-requests'),
  },

  expenseReceipts: {
    get: (documentId: string) => request<ExpenseReceiptDetail>(
      `/expense-receipts/${encodeURIComponent(documentId)}`,
    ),
    list: (params: {
      page?: number;
      page_size?: number;
      status?: string;
      month?: string;
      branch?: string;
      author?: string;
      search?: string;
    } = {}) => {
      const query = new URLSearchParams();
      if (params.page) query.set('page', String(params.page));
      if (params.page_size) query.set('page_size', String(params.page_size));
      if (params.status) query.set('status', params.status);
      if (params.month) query.set('month', params.month);
      if (params.branch) query.set('branch', params.branch);
      if (params.author) query.set('author', params.author);
      if (params.search) query.set('search', params.search);
      const suffix = query.toString();
      return request<{ items: ExpenseReceiptArchiveItem[]; total: number; page: number; page_size: number }>(
        `/expense-receipts${suffix ? `?${suffix}` : ''}`,
      );
    },
    upload: (documentId: string, files: File[]) => {
      const form = new FormData();
      files.forEach((file) => form.append('files', file));
      return formRequest<{ attachments: ExpenseReceiptAttachment[] }>(
        `/expense-receipts/${encodeURIComponent(documentId)}/attachments`,
        form,
      );
    },
    reorder: (documentId: string, attachmentIds: string[]) => request<{
      success: boolean;
      attachments: ExpenseReceiptAttachment[];
    }>(`/expense-receipts/${encodeURIComponent(documentId)}/attachments/order`, {
      method: 'PUT',
      body: JSON.stringify({ attachment_ids: attachmentIds }),
    }),
    deleteAttachment: (documentId: string, attachmentId: string) => request<{
      success: boolean;
      attachments: ExpenseReceiptAttachment[];
    }>(`/expense-receipts/${encodeURIComponent(documentId)}/attachments/${encodeURIComponent(attachmentId)}`, {
      method: 'DELETE',
    }),
    attachmentPreview: (documentId: string, attachmentId: string) => authenticatedBlobUrl(
      `/expense-receipts/${encodeURIComponent(documentId)}/attachments/${encodeURIComponent(attachmentId)}/content`,
    ),
    downloadPdf: (documentId: string, fileName = '영수증-첨부-지출결의서.pdf') => authenticatedDownload(
      `/expense-receipts/${encodeURIComponent(documentId)}/pdf`,
      fileName,
    ),
  },

  signatures: {
    sign: (
      documentId: string,
      signatureData: string,
      signatureType: 'author' | 'approver',
      stepId?: string,
      expenseReceiptRevision?: number,
    ) =>
      request<{ signature: import('./types').Signature }>('/signatures', {
        method: 'POST',
        body: JSON.stringify({
          document_id: documentId,
          signature_data: signatureData,
          signature_type: signatureType,
          step_id: stepId,
          expense_receipt_revision: expenseReceiptRevision,
        }),
      }),
    getByDocument: (documentId: string) =>
      request<{ signatures: import('./types').Signature[] }>('/signatures/document/' + documentId),
  },

  org: {
    list: () => request<{ nodes: import('./types').OrgNodeDB[] }>('/org'),
    sync: (nodes: { id: string; label: string; user_id?: string; parent_id?: string; tier: number; sort_order: number }[]) =>
      request<{ success: boolean; count: number }>('/org/sync', { method: 'PUT', body: JSON.stringify({ nodes }) }),
    removeUser: (userId: string) =>
      request<{ success: boolean; removed: number }>('/org/user/' + encodeURIComponent(userId), { method: 'DELETE' }),
    chain: (userId: string) =>
      request<{ chain: { user_id: string; name: string; tier: number; label: string }[]; type: string }>('/org/chain/' + userId),
    branchApprovers: () =>
      request<{ overrides: Array<{ id: string; branch: string; approver_id: string; approver_name: string; approver_email: string; approver_role: string; approver_title: string }> }>('/org/branch-approvers'),
    saveBranchApprovers: (overrides: Array<{ branch: string; approver_id?: string | null }>) =>
      request<{ success: boolean }>('/org/branch-approvers', { method: 'PUT', body: JSON.stringify({ overrides }) }),
    ccList: () => request<{ ccList: (import('./types').ApprovalCC & { cc_user_name: string; cc_user_email: string })[] }>('/org/cc'),
    ccAdd: (cc_user_id: string) =>
      request<{ success: boolean; id: string }>('/org/cc', { method: 'POST', body: JSON.stringify({ cc_user_id }) }),
    ccDelete: (id: string) => request('/org/cc/' + id, { method: 'DELETE' }),
  },

  departments: {
    list: () => request<{ departments: { id: string; name: string; branch: string; sort_order: number }[] }>('/departments'),
    create: (name: string, branch?: string) =>
      request('/departments', { method: 'POST', body: JSON.stringify({ name, branch }) }),
    update: (id: string, data: { name?: string; branch?: string; sort_order?: number }) =>
      request('/departments/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request('/departments/' + id, { method: 'DELETE' }),
  },

  branches: {
    list: () => request<{ branches: { id: string; name: string; sort_order: number }[] }>('/branches'),
    create: (name: string) => request('/branches', { method: 'POST', body: JSON.stringify({ name }) }),
    delete: (id: string) => request('/branches/' + id, { method: 'DELETE' }),
  },

  leave: {
    list: () => request<{ leaves: any[] }>('/leave'),
    me: () => request<{ leave: any }>('/leave/me'),
    holidays: (year: string) =>
      request<{ holidays: Array<{ holiday_date: string; name: string }> }>('/leave/holidays?year=' + encodeURIComponent(year)),
    userLeave: (userId: string) => request<{ leave: any }>('/leave/user/' + userId),
    init: (userId: string, totalDays: number) =>
      request('/leave/init', { method: 'POST', body: JSON.stringify({ user_id: userId, total_days: totalDays }) }),
    update: (userId: string, data: { total_days?: number; used_days?: number; monthly_days?: number; monthly_used?: number; leave_type?: string }) =>
      request('/leave/' + userId, { method: 'PUT', body: JSON.stringify(data) }),
    adjust: (userId: string, data: { field: 'total' | 'used'; delta_days: number }) =>
      request<{ success: boolean; leave: any }>('/leave/' + userId + '/adjust', { method: 'POST', body: JSON.stringify(data) }),
    // 휴가 신청
    createRequest: (data: { leave_type: string; start_date: string; end_date: string; hours?: number; reason: string; user_id?: string; half_day_period?: '오전' | '오후' | '' }) =>
      request('/leave/request', { method: 'POST', body: JSON.stringify(data) }),
    createSummerRequest: (data: {
      start_date: string;
      summer_days: number;
      chain_days: number;
      chain_position: 'before' | 'after';
      summer_reason: string;
      annual_reason?: string;
      user_id?: string;
      client_special_end_date?: string;
      client_annual_start_date?: string;
      client_annual_end_date?: string;
    }) => request<{
      success: boolean;
      special: { id: string; start_date: string; end_date: string };
      annual: { id: string; start_date: string; end_date: string } | null;
    }>('/leave/request/summer', { method: 'POST', body: JSON.stringify(data) }),
    listRequests: (params?: { status?: string; month?: string; user_id?: string }) =>
      request<{ requests: any[] }>('/leave/requests' + (params ? '?' + new URLSearchParams(params as any).toString() : '')),
    approveRequest: (id: string) =>
      request('/leave/requests/' + id + '/approve', { method: 'POST' }),
    rejectRequest: (id: string, reason: string) =>
      request('/leave/requests/' + id + '/reject', { method: 'POST', body: JSON.stringify({ reason }) }),
    cancelRequest: (id: string) =>
      request('/leave/requests/' + id + '/cancel', { method: 'POST' }),
    cancelApprove: (id: string) =>
      request('/leave/requests/' + id + '/cancel-approve', { method: 'POST' }),
    deleteRequest: (id: string) =>
      request('/leave/requests/' + id, { method: 'DELETE' }),
    // 연차 사용량 재계산 (이력 기반 정합성)
    recalculate: (userId: string) =>
      request<{ success: boolean; before: { used_days: number; monthly_used: number }; after: { used_days: number; monthly_used: number } }>(
        '/leave/recalculate/' + userId, { method: 'POST' }
      ),
    recalculateAll: () =>
      request<{ success: boolean; total: number; updated: number; changes: Array<{ user_id: string; name: string; before: any; after: any }> }>(
        '/leave/recalculate-all', { method: 'POST' }
      ),
    reinit: (userId: string) =>
      request<{ success: boolean; before: any; after: any }>(
        '/leave/reinit/' + userId, { method: 'POST' }
      ),
    reinitAll: () =>
      request<{ success: boolean; total: number; updated: number; changes: Array<{ user_id: string; name: string; before: any; after: any }> }>(
        '/leave/reinit-all', { method: 'POST' }
      ),
    // 환급
    refund: (userId: string) => request<any>('/leave/refund/' + userId),
    // 알림
    alerts: () => request<{ alerts: any[] }>('/leave/alerts'),
    // 입사일
    setHireDate: (userId: string, hireDate: string) =>
      request('/leave/hire-date/' + userId, { method: 'PUT', body: JSON.stringify({ hire_date: hireDate }) }),
    accountantLeaves: () =>
      request<{ leaves: any[] }>('/leave/accountant-leaves'),
  },

  minutes: {
    list: () => request<{ minutes: { id: string; title: string; description: string; file_name: string; file_size: number; created_at: string; uploaded_by: string; uploader_name: string }[] }>('/minutes'),
    upload: async (title: string, description: string, file: File, shareWith: string[] = []) => {
      const token = getToken();
      const fd = new FormData();
      fd.append('title', title);
      fd.append('description', description);
      fd.append('file', file);
      fd.append('share_with', JSON.stringify(shareWith));
      const res = await fetch(runtimeUrl('/api/minutes'), {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      });
      const data = await res.json() as any;
      if (!res.ok) throw new Error(data?.error || '업로드 실패');
      return data as { success: boolean; id: string };
    },
    downloadUrl: (id: string) => runtimeUrl(`/api/minutes/${id}/download`),
    delete: (id: string) => request('/minutes/' + id, { method: 'DELETE' }),
    get: (id: string) => request<{ minute: any; shares: any[] }>('/minutes/' + id),
    convertTxt: (data: { title: string; raw_text: string; share_with?: string[] }) =>
      request<{ success: boolean; id: string; converted: string }>('/minutes/convert-txt', { method: 'POST', body: JSON.stringify(data) }),
    share: (id: string, user_ids: string[]) =>
      request('/minutes/' + id + '/share', { method: 'PUT', body: JSON.stringify({ user_ids }) }),
    shareTargets: () =>
      request<{ members: { id: string; name: string; role: string; branch: string; department: string }[] }>('/minutes/share-targets'),
    sharedWithMe: () => request<{ minutes: any[] }>('/minutes/shared/me'),
    markRead: (id: string) => request('/minutes/shared/' + id + '/read', { method: 'PUT' }),
  },

  lawitgoProgress: {
    list: () => request<{ items: LawitgoProgressItem[]; refreshedAt: string }>('/lawitgo/progress'),
    get: (id: string) => request<{ item: LawitgoProgressItem; ui: { html: string; css: string }; refreshedAt: string; consultantStatement: { title: string; format: 'text'; content: string } | null }>(
      '/lawitgo/progress/' + encodeURIComponent(id)
    ),
    refresh: () => request<{ ok: boolean; pulled: { consultants: number; succeeded: number; failed: number; items: number }; runs: any[]; activeCache: { active_items: number; consultants: number } }>(
      '/lawitgo/progress/refresh', { method: 'POST' }
    ),
  },

  lawitgoWinningAdmin: {
    get: () => request<any>('/lawitgo-winning-admin'),
    refresh: () => request<any>('/lawitgo-winning-admin/refresh', { method: 'POST' }),
    getRepair: (salesRecordId: string) => request<LawitgoWinningRepairResponse>(
      `/lawitgo-winning-admin/${encodeURIComponent(salesRecordId)}/repair`,
    ),
    updateRepair: (salesRecordId: string, payload: LawitgoWinningRepairPayload) => request<{
      success: boolean;
      status: 'pending';
      missing_fields: string[];
      item: LawitgoWinningRepairItem;
    }>(`/lawitgo-winning-admin/${encodeURIComponent(salesRecordId)}/repair`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
    send: (ids: string[]) => request<any>('/lawitgo-winning-admin/send', {
      method: 'POST',
      body: JSON.stringify({ ids, confirmation: 'SEND_TO_LAWITGO' }),
    }),
  },

  adminNotes: {
    list: (params: { category?: string; search?: string; legal_subcategory?: string; page?: number; page_size?: number } = {}) => {
      const q = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') q.set(k, String(v)); });
      return request<{ notes: any[]; pagination: { page: number; page_size: number; has_more: boolean } }>('/admin-notes' + (q.toString() ? '?' + q.toString() : ''));
    },
    get: (id: string, options: { trackView?: boolean } = {}) =>
      request<{ note: any; comments: any[]; attachments: any[] }>('/admin-notes/' + id + (options.trackView ? '?view=1' : '')),
    downloadAttachment: async (url: string) => {
      const token = getToken();
      const res = await fetch(runtimeUrl(url), {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.status === 401) {
        localStorage.removeItem('token');
        window.location.href = '/login';
        throw new Error('Unauthorized');
      }
      if (!res.ok) {
        let message = '파일을 열 수 없습니다.';
        try {
          const data = await res.json() as any;
          message = data?.error || message;
        } catch { /* response is not json */ }
        throw new Error(message);
      }
      return res.blob();
    },
    create: (data: { title?: string; content?: string; pinned?: boolean; source_type?: string; source_id?: string; is_anonymous?: boolean; visibility?: string; category?: string; court?: string; case_number?: string; no_case_number?: boolean; legal_subcategory?: string; lawsuit_cost_requested?: boolean; attachments?: any[]; assignee_id?: string; target_date?: string; item_no?: string; client_name?: string; auction_kind?: 'court' | 'public' }) =>
      request<{ success: boolean; id: string }>('/admin-notes', { method: 'POST', body: JSON.stringify(data) }),
    briefingAutofill: (params: { assignee_id: string; client_name?: string; case_number?: string; auction_kind?: 'court' | 'public' }) => {
      const q = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => { if (v) q.set(k, String(v)); });
      return request<{ match: null | { target_date: string; activity_type: string; case_number: string; item_no: string; court: string; client_name: string; auction_kind?: 'court' | 'public' } }>('/admin-notes/briefing-autofill?' + q.toString());
    },
    myAlerts: () =>
      request<{ alerts: Array<{ type: string; priority: number; label: string; note_id?: string; title: string; message: string; comment_count?: number; link: string; created_at: string }> }>('/admin-notes/my-alerts'),
    update: (id: string, data: { title?: string; content?: string; pinned?: boolean; legal_subcategory?: string; lawsuit_cost_requested?: boolean; court?: string; case_number?: string; no_case_number?: boolean }) =>
      request('/admin-notes/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) => request('/admin-notes/' + id, { method: 'DELETE' }),
    addComment: (noteId: string, content: string, is_anonymous?: boolean) =>
      request('/admin-notes/' + noteId + '/comments', { method: 'POST', body: JSON.stringify({ content, is_anonymous }) }),
    deleteComment: (commentId: string) =>
      request('/admin-notes/comments/' + commentId, { method: 'DELETE' }),
    bidAnalysisList: (params: { from?: string; to?: string; branch?: string; assignee?: string; page?: number; page_size?: number } = {}) => {
      const q = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') q.set(k, String(v)); });
      return request<{
        rows: Array<{
          id: string; bid_datetime: string; assignee_name: string; branch_name?: string; case_number: string; property_type: string;
          suggested_bid_price: number | null; actual_bid_price: number | null; winning_price: number | null;
          is_won: number; bid_result?: '실패' | '낙찰' | '취소' | '취하/변경'; client_name: string; source_type?: string; manual_override?: number; created_at: string;
        }>;
        total: number; page: number; page_size: number; filters?: { branches: string[]; assignees: string[] };
      }>('/admin-notes/bid-analysis' + (q.toString() ? '?' + q.toString() : ''));
    },
    bidAnalysisStats: (params: { from?: string; to?: string } = {}) => {
      const q = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') q.set(k, String(v)); });
      return request<{
        rows: Array<{
          id: string; bid_datetime: string; assignee_name: string; branch_name?: string; case_number: string; property_type: string;
          suggested_bid_price: number | null; actual_bid_price: number | null; winning_price: number | null;
          is_won: number; bid_result?: '실패' | '낙찰' | '취소' | '취하/변경'; client_name: string; source_type?: string; manual_override?: number; created_at: string;
        }>;
      }>('/admin-notes/bid-analysis/stats' + (q.toString() ? '?' + q.toString() : ''));
    },
    bidAnalysisCreate: (data: Record<string, unknown>) =>
      request<{ success: boolean; id: string }>('/admin-notes/bid-analysis', { method: 'POST', body: JSON.stringify(data) }),
    bidAnalysisUpdate: (id: string, data: Record<string, unknown>) =>
      request<{ success: boolean }>('/admin-notes/bid-analysis/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    bidAnalysisUpload: (rows: any[], source_file_name?: string) =>
      request<{ success: boolean; inserted: number; batch_id: string }>('/admin-notes/bid-analysis/bulk', {
        method: 'POST',
        body: JSON.stringify({ rows, source_file_name }),
      }),
    bidMatchCheck: () =>
      request<{
        briefing_unmatched: any[];
        analysis_unmatched: any[];
        counts: { briefing_total: number; analysis_total: number; briefing_unmatched: number; analysis_unmatched: number };
      }>('/admin-notes/bid-match-check'),
  },

  commissions: {
    list: () => request<{ commissions: any[] }>('/commissions'),
    pendingCount: () => request<{ count: number }>('/commissions/pending-count'),
    myPending: () => request<{ commissions: any[] }>('/commissions/my-pending'),
    complete: (id: string) => request('/commissions/' + id + '/complete', { method: 'POST' }),
    create: (data: { journal_entry_id: string }) =>
      request('/commissions', { method: 'POST', body: JSON.stringify(data) }),
    deleteByEntry: (entryId: string) => request('/commissions/by-entry/' + entryId, { method: 'DELETE' }),
  },

  analytics: {
    summary: (months?: number) => request<any>('/analytics/summary' + (months ? '?months=' + months : '')),
    comprehensive: (params: { branch?: string; department?: string; user_id?: string; month?: string; month_end?: string }) => {
      const q = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => { if (v) q.set(k, v); });
      return request<{
        members: Array<any>;
        benchmarks: { org_activity_avg: number; freelancer_avg_sales: number; member_count: number; full_time_count: number; freelancer_count: number };
        metadata: { period_start: string; period_end: string };
      }>(`/analytics/comprehensive${q.toString() ? '?' + q.toString() : ''}`);
    },
  },

  myStatistics: {
    get: (params: { user_id?: string; from?: string; to?: string } = {}) => {
      const q = new URLSearchParams();
      if (params.user_id) q.set('user_id', params.user_id);
      if (params.from) q.set('from', params.from);
      if (params.to) q.set('to', params.to);
      const qs = q.toString();
      return request<{
        summary: {
          total_bids: number; decided_bids: number; won_bids: number; lost_bids: number;
          pending_bids: number; cancelled_bids: number; overall_win_rate: number; result_completion_rate: number;
        };
        property_types: Array<{ label: string; total_count: number; total_share: number; won_count: number; won_share: number; win_rate: number; revenue_case_count: number; total_revenue: number; average_revenue: number; revenue_share: number; revenue_missing_count: number }>;
        courts: Array<{ label: string; total_count: number; total_share: number; won_count: number; won_share: number; win_rate: number; revenue_case_count: number; total_revenue: number; average_revenue: number; revenue_share: number; revenue_missing_count: number }>;
        monthly: Array<{ month: string; total_count: number; won_count: number; win_rate: number }>;
        insights: { strengths: string[]; weaknesses: string[]; notes: string[] };
        source_counts: { journal: number; schedule: number; legacy: number; historical: number };
        price_accuracy: {
          suggested_actual_count: number; winning_comparison_count: number;
          avg_suggested_actual_gap_rate: number; avg_winning_gap_rate: number;
          within_five_percent_rate: number; coverage_from: string;
        };
        court_property_matrix: Array<{ court: string; property_type: string; total_count: number; won_count: number; win_rate: number }>;
        rolling_win_rates: Array<{ months: 3 | 6 | 12; total_count: number; decided_count: number; won_count: number; win_rate: number }>;
        revenue: {
          coverage_from: string; confirmed_case_count: number; pending_case_count: number; refunded_case_count: number;
          missing_record_count: number; total: number; average_per_case: number; top_case_amount: number;
          top_case_share: number; top_three_share: number;
        };
        rolling_revenue: Array<{ months: 3 | 6 | 12; total: number; case_count: number; previous_total: number; change_rate: number | null; has_records: boolean; coverage_complete: boolean }>;
        monthly_revenue: Array<{ month: string; total: number; case_count: number }>;
        coverage: { historical_bid_file: boolean; historical_bid_count: number; price_from_myoffice_only: boolean; revenue_from_myoffice_only: boolean; linked_revenue_record_count: number };
        viewer_can_select_user: boolean;
        selected_user: { id: string; name: string; role: string; branch: string; department: string; position_title: string; login_type: string };
        users: Array<{ id: string; name: string; role: string; branch: string; department: string; position_title: string; login_type: string }>;
        period: { from: string; to: string };
      }>(`/my-statistics${qs ? '?' + qs : ''}`);
    },
  },

  sales: {
    list: (params?: { month?: string; month_end?: string; user_id?: string; date_mode?: string }) => {
      const q = new URLSearchParams();
      if (params?.month) q.set('month', params.month);
      if (params?.month_end) q.set('month_end', params.month_end);
      if (params?.user_id) q.set('user_id', params.user_id);
      if (params?.date_mode) q.set('date_mode', params.date_mode);
      const qs = q.toString();
      return request<{ records: import('./types').SalesRecord[] }>('/sales' + (qs ? '?' + qs : ''));
    },
    exportRows: (params: { month: string; month_end?: string; user_id?: string }) => {
      const q = new URLSearchParams({ month: params.month });
      if (params.month_end) q.set('month_end', params.month_end);
      if (params.user_id) q.set('user_id', params.user_id);
      return request<{ records: import('./types').SalesRecord[] }>('/sales/export?' + q.toString());
    },
    ranking: (period_start: string, period_end: string) =>
      request<{ ranking: Array<{ user_id: string; user_name: string; eff_branch: string; position: string; count: number; total_amount: number; rank?: number }> }>(
        '/sales/ranking?period_start=' + encodeURIComponent(period_start) + '&period_end=' + encodeURIComponent(period_end)
      ),
    contractTracker: (
      params: { month_from?: string; month_to?: string; period?: 'today' | 'yesterday' | 'week' | 'month'; month?: string } = {}
    ) => {
      const q = new URLSearchParams();
      if (params.month_from) q.set('month_from', params.month_from);
      if (params.month_to) q.set('month_to', params.month_to);
      if (!params.month_from && !params.month_to) {
        q.set('period', params.period || 'month');
        if (params.month) q.set('month', params.month);
      }
      return request<{
        period: string; from: string; to: string;
        users: Array<{ user_id: string; user_name: string; branch: string; department: string; position_title: string; role: string; login_type: string; contract_count: number; total_amount: number; raw_count: number }>;
        total_count: number; total_amount: number;
      }>('/sales/contract-tracker?' + q.toString());
    },
    missingDocuments: (params?: { month?: string }) => {
      const q = new URLSearchParams();
      if (params?.month) q.set('month', params.month);
      const qs = q.toString();
      return request<{
        month: string | null;
        totals: { consultants: number; contract_missing: number; property_report_missing: number; total_missing: number };
        users: Array<{
          user_id: string; user_name: string; position_title: string; branch: string; department: string;
          contract_missing: number; property_report_missing: number; total_missing: number;
          records: Array<{ id: string; type: string; doc_type: string; client_name: string; amount: number; contract_date: string; status: string }>;
        }>;
      }>('/sales/missing-documents' + (qs ? '?' + qs : ''));
    },
    duplicateByClientAmount: (params: { client_name: string; amount: number }) => {
      const q = new URLSearchParams();
      q.set('client_name', params.client_name);
      q.set('amount', String(params.amount || 0));
      return request<{ duplicates: Array<{ id: string; type: string; client_name: string; amount: number; contract_date: string; status: string; user_name?: string; branch?: string }> }>('/sales/duplicate-check?' + q.toString());
    },
    customerContracts: (params: { client_name: string; user_id?: string }) => {
      const q = new URLSearchParams();
      q.set('client_name', params.client_name);
      if (params.user_id) q.set('user_id', params.user_id);
      return request<{ contracts: Array<{
        id: string; user_id: string; type: '계약'; client_name: string; client_phone: string;
        status: string; contract_date: string; appraisal_rate: number; winning_rate: number;
      }> }>('/sales/customer-contracts?' + q.toString());
    },
    customerSearch: (params: { q: string; user_id?: string }) => {
      const query = new URLSearchParams({ q: params.q });
      if (params.user_id) query.set('user_id', params.user_id);
      return request<{ customers: Array<{
        id: string; owner_user_id: string; name: string; primary_phone: string;
        phones: string[]; addresses: string[];
        cases: Array<{ court: string; case_number: string; item_number: string; status: string }>;
      }> }>('/sales/customer-search?' + query.toString());
    },
    create: (data: { type: string; type_detail?: string; client_name: string; depositor_name?: string; depositor_different?: boolean; amount: number; contract_date?: string; journal_entry_id?: string; direction?: string; payment_type?: string; receipt_type?: string; receipt_phone?: string; proxy_cost?: number; proxy_agent?: string; proxy_date?: string; proxy_undecided?: boolean; appraisal_rate?: number; winning_rate?: number; client_phone?: string; user_id?: string; customer_id?: string; court?: string; case_number?: string; property_type?: string; auction_kind?: 'court' | 'public' }) =>
      request<{ success: boolean; id: string }>('/sales', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: { type?: string; type_detail?: string; client_name?: string; depositor_name?: string; depositor_different?: boolean; amount?: number; contract_date?: string; deposit_date?: string; payment_type?: string; receipt_type?: string; receipt_phone?: string; card_deposit_date?: string; tax_invoice_date?: string; tax_invoice_type?: string }) =>
      request('/sales/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    convertToWinning: (id: string, data: { auction_kind: 'court' | 'public'; court?: string; case_number: string; property_type: string; winning_date: string; client_phone: string }) =>
      request<{ success: boolean; id: string; type: '낙찰' }>('/sales/' + id + '/convert-to-winning', { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) =>
      request('/sales/' + id, { method: 'DELETE' }),
    bulkDelete: (ids: string[]) =>
      request<{
        success: boolean;
        requested_count: number;
        deleted_count: number;
        deleted_ids: string[];
        failures: Array<{ id: string; status: number; error: string; payroll_period?: string }>;
      }>('/sales/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) }),
    deleteByEntry: (entryId: string) =>
      request('/sales/by-entry/' + entryId, { method: 'DELETE' }),
    updatePaymentMethod: (id: string, payment_method: string) =>
      request('/sales/' + id + '/payment-method', { method: 'PUT', body: JSON.stringify({ payment_method }) }),
    updateProxy: (id: string, data: { proxy_agent: string; proxy_date: string; proxy_undecided: boolean }) =>
      request('/sales/' + id + '/proxy', { method: 'PUT', body: JSON.stringify(data) }),
    updatePhone: (id: string, client_phone: string) =>
      request('/sales/' + id + '/phone', { method: 'PUT', body: JSON.stringify({ client_phone }) }),
    updateExcludeCount: (id: string, exclude: boolean) =>
      request('/sales/' + id + '/exclude-count', { method: 'PUT', body: JSON.stringify({ exclude }) }),
    confirm: (id: string, deposit_date?: string) =>
      request('/sales/' + id + '/confirm', { method: 'POST', body: JSON.stringify({ deposit_date }) }),
    unconfirm: (id: string) =>
      request('/sales/' + id + '/unconfirm', { method: 'POST' }),
    refundRequest: (id: string) =>
      request('/sales/' + id + '/refund-request', { method: 'POST' }),
    refundRequestCancel: (id: string) =>
      request<{ success: boolean; status: 'confirmed' | 'card_pending' }>('/sales/' + id + '/refund-request-cancel', { method: 'POST' }),
    refundRevert: (id: string) =>
      request<{ success: boolean; status: 'confirmed' | 'card_pending' }>('/sales/' + id + '/refund-revert', { method: 'POST' }),
    refundApprove: (id: string) =>
      request('/sales/' + id + '/refund-approve', { method: 'POST' }),
    partialRefund: (id: string, refund_amount: number) =>
      request<{ success: boolean; refund_amount: number; is_full: boolean }>('/sales/' + id + '/partial-refund', { method: 'POST', body: JSON.stringify({ refund_amount }) }),
    updateMemo: (id: string, memo: string) =>
      request('/sales/' + id + '/memo', { method: 'PUT', body: JSON.stringify({ memo }) }),
    dashboardPending: () =>
      request<{ records: import('./types').SalesRecord[] }>('/sales/dashboard/pending'),
    dashboardRefundRequests: () =>
      request<{ records: import('./types').SalesRecord[] }>('/sales/dashboard/refund-requests'),
    dashboardRefundImpacts: () =>
      request<{ impacts: any[] }>('/sales/dashboard/refund-impacts'),
    resolveRefundRecovery: (id: string, payrollMonth: string) =>
      request<{ success: boolean; already_resolved: boolean; recovery_amount: number; payroll_period: string }>(
        '/sales/' + id + '/refund-recovery-resolve',
        { method: 'POST', body: JSON.stringify({ payroll_month: payrollMonth }) },
      ),
    stats: (params?: { month?: string; month_end?: string; branch?: string; department?: string; user_id?: string }) => {
      const q = new URLSearchParams();
      if (params?.month) q.set('month', params.month);
      if (params?.month_end) q.set('month_end', params.month_end);
      if (params?.branch) q.set('branch', params.branch);
      if (params?.department) q.set('department', params.department);
      if (params?.user_id) q.set('user_id', params.user_id);
      const qs = q.toString();
      return request<{ records: import('./types').SalesRecord[] }>('/sales/stats' + (qs ? '?' + qs : ''));
    },
    managerPerformance: (params?: { month_start?: string; month_end?: string; months?: number; branch?: string; employment_type?: 'employee' | 'freelancer' }) => {
      const q = new URLSearchParams();
      if (params?.month_start) q.set('month_start', params.month_start);
      if (params?.month_end) q.set('month_end', params.month_end);
      if (params?.months) q.set('months', String(params.months));
      if (params?.branch) q.set('branch', params.branch);
      if (params?.employment_type) q.set('employment_type', params.employment_type);
      const qs = q.toString();
      return request<{
        months: string[];
        scope: 'all' | 'branch' | 'team';
        employment_type: 'employee' | 'freelancer';
        rows: Array<{
          user_id: string; name: string; branch: string; department: string; position_title: string;
          monthly_target: number; total_amount: number; average_amount: number; met_count: number; miss_count: number;
          months: Array<{ month: string; amount: number; target: number; met: boolean }>;
        }>;
      }>('/sales/manager-performance' + (qs ? '?' + qs : ''));
    },
    deposits: () => request<{ deposits: import('./types').DepositNotice[] }>('/sales/deposits'),
    createDeposit: (data: { depositor: string; amount: number; deposit_date: string }) =>
      request<{ success: boolean; id: string }>('/sales/deposits', { method: 'POST', body: JSON.stringify(data) }),
    claimDeposit: (id: string, data: { type: string; type_detail?: string; client_name: string; client_phone?: string; contract_date?: string; court?: string; case_number?: string; property_type?: string; auction_kind?: 'court' | 'public' }) =>
      request('/sales/deposits/' + id + '/claim', { method: 'POST', body: JSON.stringify(data) }),
    approveDeposit: (id: string) =>
      request('/sales/deposits/' + id + '/approve', { method: 'POST' }),
    deleteDeposit: (id: string) =>
      request('/sales/deposits/' + id, { method: 'DELETE' }),
    createAccountingEntry: (data: { amount: number; content: string; date: string; assignee_id: string; direction?: string; payment_method?: string }) =>
      request<{ success: boolean; id: string }>('/sales/accounting-entry', { method: 'POST', body: JSON.stringify(data) }),
    contractCheck: (id: string, data: { contract_submitted?: number; contract_not_submitted?: number; contract_not_reason?: string }) =>
      request('/sales/' + id + '/contract-check', { method: 'PUT', body: JSON.stringify(data) }),
    contractNotApprove: (id: string, approved = 1) =>
      request('/sales/' + id + '/contract-not-approve', { method: 'PUT', body: JSON.stringify({ approved }) }),
    bulkImport: (records: any[]) =>
      request<{ success: boolean; count: number }>('/sales/bulk-import', { method: 'POST', body: JSON.stringify({ records }) }),
    // 활동 내역 (master, accountant) — source_page='sales'|'accounting' 으로 페이지별 필터
    activityLogs: (params?: { month?: string; actor_id?: string; action?: string; limit?: number; source_page?: 'sales' | 'accounting' }) => {
      const q = new URLSearchParams();
      if (params?.month) q.set('month', params.month);
      if (params?.actor_id) q.set('actor_id', params.actor_id);
      if (params?.action) q.set('action', params.action);
      if (params?.limit) q.set('limit', String(params.limit));
      if (params?.source_page) q.set('source_page', params.source_page);
      const qs = q.toString();
      return request<{ logs: any[] }>('/sales/activity-logs' + (qs ? '?' + qs : ''));
    },
    // 총무 메모
    memos: (params?: { related_type?: string; related_id?: string }) => {
      const q = new URLSearchParams();
      if (params?.related_type) q.set('related_type', params.related_type);
      if (params?.related_id) q.set('related_id', params.related_id);
      return request<{ memos: any[] }>('/sales/memos?' + q.toString());
    },
    createAdminMemo: (data: { related_type: string; related_id: string; content: string }) =>
      request<{ success: boolean; id: string }>('/sales/memos', { method: 'POST', body: JSON.stringify(data) }),
    updateAdminMemo: (id: string, content: string) =>
      request<{ success: boolean }>('/sales/memos/' + id, { method: 'PUT', body: JSON.stringify({ content }) }),
    deleteAdminMemo: (id: string) =>
      request<{ success: boolean }>('/sales/memos/' + id, { method: 'DELETE' }),
  },

  card: {
    updateUserCard: (userId: string, card_number: string) =>
      request('/card/user/' + userId, { method: 'PUT', body: JSON.stringify({ card_number }) }),
    upload: (rows: { card_number: string; transaction_date: string; merchant_name: string; amount: number; description: string; usage_category?: string; usage_item?: string; is_cancellation?: boolean; raw_text?: string }[]) =>
      request<{ success: boolean; inserted: number; batch_id: string }>('/card/upload', { method: 'POST', body: JSON.stringify({ rows }) }),
    updateTransaction: (id: string, data: { merchant_name?: string; description?: string; usage_category?: string; usage_item?: string }) =>
      request<{ success: boolean }>('/card/transaction/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    transactions: (params?: { month?: string; branch?: string; user_id?: string }) => {
      const q = new URLSearchParams();
      if (params?.month) q.set('month', params.month);
      if (params?.branch) q.set('branch', params.branch);
      if (params?.user_id) q.set('user_id', params.user_id);
      const qs = q.toString();
      return request<{ transactions: any[] }>('/card/transactions' + (qs ? '?' + qs : ''));
    },
    summary: (month?: string) => {
      const q = month ? '?month=' + month : '';
      return request<{ by_branch: any[]; by_user: any[] }>('/card/summary' + q);
    },
    userTotal: (userId: string, month?: string) => {
      const q = month ? '?month=' + month : '';
      return request<{ total: number }>('/card/user-total/' + userId + q);
    },
    deleteTransaction: (id: string) =>
      request('/card/transaction/' + id, { method: 'DELETE' }),
    deleteBatch: (batchId: string) =>
      request('/card/batch/' + batchId, { method: 'DELETE' }),
    bulkDelete: (ids: string[]) =>
      request<{ success: boolean; count: number }>('/card/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) }),
    rematch: () =>
      request<{ success: boolean; total: number; updated: number }>('/card/rematch', { method: 'POST' }),
    lastUpload: (month?: string) =>
      request<{ last_upload: string | null; count: number; batch_id: string | null }>('/card/last-upload' + (month ? '?month=' + encodeURIComponent(month) : '')),
  },

  serviceTokens: {
    list: () =>
      request<{ service_tokens: any[] }>('/service-tokens'),
    create: (data: { name: string; scope: 'read' | 'write' | 'admin'; expires_at?: string; notes?: string }) =>
      request<{ service_token: any; token: string; token_notice: string }>('/service-tokens', { method: 'POST', body: JSON.stringify(data) }),
    revoke: (id: string) =>
      request<{ success: boolean; already_revoked?: boolean }>('/service-tokens/' + id + '/revoke', { method: 'POST' }),
  },

  system: {
    holidays: (year?: string) =>
      request<{ holidays: any[] }>('/system/holidays' + (year ? '?year=' + encodeURIComponent(year) : '')),
    createHoliday: (data: Record<string, unknown>) =>
      request<{ holiday: any }>('/system/holidays', { method: 'POST', body: JSON.stringify(data) }),
    updateHoliday: (id: string, data: Record<string, unknown>) =>
      request<{ holiday: any }>('/system/holidays/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    deleteHoliday: (id: string) =>
      request<{ success: boolean }>('/system/holidays/' + id, { method: 'DELETE' }),
  },

  links: {
    myOutdoorEntries: (forDocId?: string) => {
      const q = forDocId ? '?for_doc_id=' + encodeURIComponent(forDocId) : '';
      return request<{ entries: Array<{
        id: string; target_date: string; activity_type: string; activity_subtype: string;
        time_from: string; time_to: string; place: string; case_no: string; property_type: string; client: string; court: string;
        linked_to_other_doc: string | null; linked_to_current_doc: boolean;
      }> }>('/links/my-outdoor-entries' + q);
    },
    create: (data: { document_id: string; journal_entry_ids: string[]; link_type?: string }) =>
      request<{ success: boolean; links: any[] }>('/links', { method: 'POST', body: JSON.stringify(data) }),
    delete: (id: string) =>
      request<{ success: boolean }>('/links/' + id, { method: 'DELETE' }),
    byDocument: (docId: string) =>
      request<{ links: Array<{ link_id: string; journal_entry_id: string; link_type: string; created_at: string;
        target_date: string; activity_type: string; activity_subtype: string; data: string }> }>('/links/by-document/' + docId),
    effectiveEntryIds: (since?: string, linkType: string = 'outdoor') => {
      const q = new URLSearchParams();
      if (since) q.set('since', since);
      q.set('link_type', linkType);
      return request<{ entry_ids: string[] }>('/links/effective-entry-ids?' + q.toString());
    },
    reviewQueue: (status: 'pending' | 'resolved' | 'skipped' = 'pending') =>
      request<{ items: Array<{
        id: string; document_id: string; doc_title: string; doc_status: string; doc_created_at: string;
        author_id: string; author_name: string; match_tier: number;
        body_outing_text: string | null; body_outing_parsed: string | null;
        candidates: Array<{ id: string; target_date: string; activity_type: string; activity_subtype: string;
          time_from: string; time_to: string; place: string; case_no: string; client: string }>;
        created_at: string;
      }> }>('/links/review-queue?status=' + status),
    resolveReview: (id: string, journalEntryIds: string[]) =>
      request<{ success: boolean; action: string; linked_count?: number }>('/links/review/' + id + '/resolve', {
        method: 'POST', body: JSON.stringify({ journal_entry_ids: journalEntryIds })
      }),
    requestOutdoorExemption: (data: { journal_entry_ids: string[]; reason_type: string; reason_detail: string }) =>
      request<{ success: boolean; requested: number; skipped: number }>('/links/outdoor-exemptions', {
        method: 'POST', body: JSON.stringify(data)
      }),
    outdoorExemptions: (status: 'pending' | 'approved' | 'rejected' | 'mine' = 'pending') =>
      request<{ items: any[] }>('/links/outdoor-exemptions?status=' + status),
    approveOutdoorExemption: (id: string, comment?: string) =>
      request<{ success: boolean }>('/links/outdoor-exemptions/' + id + '/approve', {
        method: 'POST', body: JSON.stringify({ comment })
      }),
    rejectOutdoorExemption: (id: string, comment: string) =>
      request<{ success: boolean }>('/links/outdoor-exemptions/' + id + '/reject', {
        method: 'POST', body: JSON.stringify({ comment })
      }),
  },

  approvalAlerts: {
    list: (filters?: { template_id?: string }) => {
      const query = new URLSearchParams();
      if (filters?.template_id) query.set('template_id', filters.template_id);
      const suffix = query.toString();
      return request<{ alerts: Array<{
        id: string; document_id: string; approver_id: string; cycle_no: number; step_order: number;
        my_status: 'need_approve' | 'waiting_final';
        document_title: string; document_template_id: string; document_author_id: string; document_author_name: string;
        document_branch: string; document_department: string; document_submitted_at: string;
        status: string; detected_at: string;
      }> }>(`/approval-alerts${suffix ? `?${suffix}` : ''}`);
    },
    dismiss: (id: string) =>
      request<{ success: boolean }>('/approval-alerts/' + id + '/dismiss', { method: 'POST' }),
    backfill: (dryRun: boolean) =>
      request<{ dry_run: boolean; docs_processed: number; alerts_created: number; skipped: number; samples: any[] }>(
        '/approval-alerts/backfill',
        { method: 'POST', body: JSON.stringify({ dryRun }) }
      ),
  },

  payroll: {
    get: (userId: string, month?: string) => {
      const q = month ? '?month=' + month : '';
      return request<any>('/payroll/' + userId + q);
    },
    branchSummary: (month?: string, branch?: string) => {
      const q = new URLSearchParams();
      if (month) q.set('month', month);
      if (branch) q.set('branch', branch);
      const qs = q.toString();
      return request<any>('/payroll/branch/summary' + (qs ? '?' + qs : ''));
    },
    getSave: (userId: string, period: string) =>
      request<{ save: any }>('/payroll/save/' + userId + '?period=' + encodeURIComponent(period)),
    getInternalMemo: (userId: string, period: string) =>
      request<{
        memo: { content: string; updated_at: string; updated_by_name: string } | null;
      }>('/payroll/internal-memo/' + userId + '?period=' + encodeURIComponent(period)),
    saveInternalMemo: (data: { user_id: string; period: string; content: string }) =>
      request<{
        success: boolean;
        memo: { content: string; updated_at: string; updated_by_name: string } | null;
      }>('/payroll/internal-memo', { method: 'PUT', body: JSON.stringify(data) }),
    save: (data: { user_id: string; period: string; pay_type: string; data: Record<string, unknown> }) =>
      request('/payroll/save', { method: 'POST', body: JSON.stringify(data) }),
    lock: (data?: { user_id?: string; period?: string }) =>
      request('/payroll/lock', { method: 'POST', body: JSON.stringify(data || {}) }),
    unlock: (data: { user_id: string; period: string }) =>
      request('/payroll/unlock', { method: 'POST', body: JSON.stringify(data) }),
    businessIncome: (month: string) =>
      request<{
        month: string;
        entries: Array<{ id: string; user_id: string | null; name: string; ssn: string; address: string; amount: number; tax: number; net_amount: number; branch: string; department: string; is_ad_hoc: boolean; is_overridden: boolean; note: string }>;
        total_amount: number; total_tax: number; total_net: number;
      }>('/payroll/reports/business-income?month=' + encodeURIComponent(month)),
    saveBusinessIncome: (data: { month: string; id?: string; user_id?: string | null; name: string; ssn?: string; address?: string; amount: number; tax: number; net_amount: number; is_ad_hoc?: boolean; note?: string }) =>
      request<{ success: boolean; id: string }>('/payroll/reports/business-income/save', { method: 'PUT', body: JSON.stringify(data) }),
    deleteBusinessIncome: (id: string) =>
      request('/payroll/reports/business-income/' + id, { method: 'DELETE' }),
    businessIncomePool: () =>
      request<{ pool: Array<{ id: string; name: string; ssn: string; address: string; note: string }> }>('/payroll/reports/business-income-pool'),
    addBusinessIncomePool: (data: { name: string; ssn?: string; address?: string; note?: string }) =>
      request<{ success: boolean; id: string }>('/payroll/reports/business-income-pool', { method: 'POST', body: JSON.stringify(data) }),
    updateBusinessIncomePool: (id: string, data: { name: string; ssn?: string; address?: string; note?: string }) =>
      request('/payroll/reports/business-income-pool/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    deleteBusinessIncomePool: (id: string) =>
      request('/payroll/reports/business-income-pool/' + id, { method: 'DELETE' }),
  },

  accounting: {
    list: () => request<{ accounts: import('./types').UserAccounting[] }>('/accounting'),
    get: (userId: string) => request<{
      account: (import('./types').UserAccounting & { net_salary: number | null }) | null;
      previous_employee_account: Pick<
        import('./types').UserAccounting,
        'salary' | 'standard_sales' | 'grade' | 'position_allowance'
      > & { effective_month?: string } | null;
    }>('/accounting/' + userId),
    update: (userId: string, data: { salary?: number; net_salary?: number | null; grade?: string; position_allowance?: number; pay_type?: string; commission_rate?: number; ssn?: string; address?: string; effective_month?: string }) =>
      request<{ success: boolean; salary: number; standard_sales: number; grade: string; effective_month: string; recalculation_required_periods: string[] }>('/accounting/' + userId, { method: 'PUT', body: JSON.stringify(data) }),
    updateGrade: (userId: string, grade: string) =>
      request('/accounting/' + userId + '/grade', { method: 'PUT', body: JSON.stringify({ grade }) }),
    laborCostReport: () =>
      request<{ rows: any[]; summary: { total_salary: number; total_allowance: number; total_labor_cost: number; staff_count: number } }>('/accounting/reports/labor-cost'),
    checkCardRules: () =>
      request<{ card_rules: any[]; keyword_rules: any[] }>('/accounting/rules/check-card'),
    createCheckCardRule: (data: { card_last4: string; branch: string; owner_name: string; memo?: string }) =>
      request<{ rule: any }>('/accounting/rules/check-card/card', { method: 'POST', body: JSON.stringify(data) }),
    updateCheckCardRule: (id: string, data: { card_last4: string; branch: string; owner_name: string; memo?: string }) =>
      request<{ rule: any }>('/accounting/rules/check-card/card/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    deleteCheckCardRule: (id: string) =>
      request<{ success: boolean }>('/accounting/rules/check-card/card/' + id, { method: 'DELETE' }),
    createMerchantKeywordRule: (data: { keyword: string; category: string; item: string; memo?: string }) =>
      request<{ rule: any }>('/accounting/rules/check-card/keyword', { method: 'POST', body: JSON.stringify(data) }),
    updateMerchantKeywordRule: (id: string, data: { keyword: string; category: string; item: string; memo?: string }) =>
      request<{ rule: any }>('/accounting/rules/check-card/keyword/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    deleteMerchantKeywordRule: (id: string) =>
      request<{ success: boolean }>('/accounting/rules/check-card/keyword/' + id, { method: 'DELETE' }),
    evaluations: (userId: string) =>
      request<{ evaluations: import('./types').SalesEvaluation[] }>('/accounting/evaluations/' + userId),
    evaluate: (periodStart: string, periodEnd: string) =>
      request<{ success: boolean; results: any[] }>('/accounting/evaluate', { method: 'POST', body: JSON.stringify({ period_start: periodStart, period_end: periodEnd }) }),
    alerts: () =>
      request<{ alerts: import('./types').SalesEvaluation[]; demotion_candidates: import('./types').SalesEvaluation[]; current_period_alerts: import('./types').SalesEvaluation[]; current_period: { start: string; end: string } }>('/accounting/alerts/dashboard'),
    cardSettlements: (month?: string) =>
      request<{ pending_sales: import('./types').SalesRecord[]; settlement_deposits: any[] }>('/accounting/card-settlements/list' + (month ? '?month=' + month : '')),
    confirmCardSettlement: (id: string, data: { settlement_date?: string; settlement_amount?: number; staging_id?: string; note?: string }) =>
      request<{ success: boolean; sales_id: string; settlement_amount: number; fee_amount: number; settlement_date: string }>('/accounting/card-settlements/' + id + '/confirm', { method: 'POST', body: JSON.stringify(data) }),
    session2Draft: () =>
      request<{ session: any | null; updated_at: string }>('/accounting/session2/draft'),
    saveSession2Draft: (session: any) =>
      request<{ success: boolean }>('/accounting/session2/draft', { method: 'PUT', body: JSON.stringify({ session }) }),
    clearSession2Draft: () =>
      request<{ success: boolean }>('/accounting/session2/draft', { method: 'DELETE' }),
    commitSession2: (data: { batch_hash: string; file_name?: string; rows: any[] }) =>
      request<{ success: boolean; batch_id: string; source_inserted: number; source_skipped: number; reconciliation_upserted: number; ledger_inserted: number; ledger_skipped: number; matched_sales: number; unmatched_income: number; card_duplicates: number }>('/accounting/session2/commit', { method: 'POST', body: JSON.stringify(data) }),
    createSession2LedgerRow: (data: Record<string, unknown>) =>
      request<{ success: boolean; id: string }>('/accounting/session2/ledger-row', { method: 'POST', body: JSON.stringify(data) }),
    updateSession2LedgerRow: (id: string, data: Record<string, unknown>) =>
      request<{ success: boolean }>('/accounting/session2/ledger-row/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    deleteSession2LedgerRow: (id: string) =>
      request<{ success: boolean }>('/accounting/session2/ledger-row/' + id, { method: 'DELETE' }),
    session2Report: (params: { report_type: string; month?: string; branch?: string }) => {
      const query = new URLSearchParams();
      query.set('report_type', params.report_type);
      if (params.month) query.set('month', params.month);
      if (params.branch) query.set('branch', params.branch);
        return request<{ rows: any[]; summary: any; months: string[]; latest_import?: any; profit_loss_statement?: any }>('/accounting/session2/reports?' + query.toString());
      },
    forecastAdjustments: (params: { month: string; branch?: string }) => {
      const query = new URLSearchParams();
      query.set('month', params.month);
      if (params.branch) query.set('branch', params.branch);
      return request<{ rows: any[]; updated_at?: string; updated_by?: string }>('/accounting/session2/forecast-adjustments?' + query.toString());
    },
    saveForecastAdjustments: (data: { month: string; branch?: string; rows: any[] }) =>
      request<{ success: boolean; rows: any[] }>('/accounting/session2/forecast-adjustments', { method: 'PUT', body: JSON.stringify(data) }),
    uploadBank: (rows: any[]) =>
      request<{ success: boolean; total: number; inserted: number; autoExpenses: number; dupSales: number; dupStaging: number; skipped: string[] }>('/accounting/upload-bank', { method: 'POST', body: JSON.stringify({ rows }) }),
    staging: (month?: string) =>
      request<{ items: any[] }>('/accounting/staging' + (month ? '?month=' + month : '')),
    stagingToSales: (id: string, data: { type: string; user_id?: string; type_detail?: string; direction?: string }) =>
      request<{ success: boolean; sales_id: string }>('/accounting/staging/' + id + '/to-sales', { method: 'POST', body: JSON.stringify(data) }),
    stagingDelete: (id: string) =>
      request('/accounting/staging/' + id, { method: 'DELETE' }),
  },

  briefingMaterials: {
    uploadOptions: () => request<{ current_user_id: string; users: Array<{ id: string; name: string; branch: string }> }>('/briefing-materials/upload-options'),
    upload: (file: File, assigneeUserId: string, caseNumber = '', sourceAdminNoteId = '') => {
      const form = new FormData();
      form.append('file', file);
      form.append('assignee_user_id', assigneeUserId);
      form.append('case_number', caseNumber);
      if (sourceAdminNoteId) form.append('source_admin_note_id', sourceAdminNoteId);
      return formRequest<{ success: boolean; id: string; file_name: string; file_size: number; drive_status: string }>('/briefing-materials', form);
    },
    list: (params: { month?: string; branch?: string; assignee?: string; search?: string; page?: number; page_size?: number } = {}) => {
      const q = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => { if (value !== undefined && value !== '') q.set(key, String(value)); });
      return request<{ materials: Array<{
        id: string; uploader_name: string; branch: string; assignee_user_id?: string; assignee_name: string;
        case_number: string; material_month: string; file_name: string; file_type: string; file_size: number;
        drive_status: 'pending' | 'success' | 'failed'; drive_folder_path: string; drive_backed_up_at?: string; created_at: string;
      }>; total: number; page: number; page_size: number }>(`/briefing-materials${q.toString() ? `?${q}` : ''}`);
    },
    download: (id: string, fileName: string) => authenticatedDownload(`/briefing-materials/${id}/download`, fileName),
  },

  briefings: {
    list: (params: { site?: string; type?: 'weekly' | 'monthly'; month?: string; date_from?: string; date_to?: string; limit?: number; offset?: number } = {}) => {
      const query = new URLSearchParams();
      if (params.site) query.set('site', params.site);
      if (params.type) query.set('type', params.type);
      if (params.month) query.set('month', params.month);
      if (params.date_from) query.set('date_from', params.date_from);
      if (params.date_to) query.set('date_to', params.date_to);
      if (params.limit) query.set('limit', String(params.limit));
      if (params.offset) query.set('offset', String(params.offset));
      return request<{ briefings: any[]; has_more: boolean }>(`/briefings?${query.toString()}`);
    },
    byDate: (site: string, reportDate: string, type?: 'weekly' | 'monthly') =>
      request<{ briefing: any; previous?: any; next?: any; previous_checks: any[] }>(`/briefings/by-date/${encodeURIComponent(site)}/${encodeURIComponent(reportDate)}${type ? `?type=${type}` : ''}`),
    revisions: (id: string) => request<{ revisions: any[] }>(`/briefings/${encodeURIComponent(id)}/revisions`),
    keys: () => request<{ api_keys: any[] }>('/briefings/keys'),
    createKey: (data: { name: string; site?: string }) =>
      request<{ api_key: any; token: string }>('/briefings/keys', { method: 'POST', body: JSON.stringify(data) }),
    revokeKey: (id: string) => request<{ success: boolean }>(`/briefings/keys/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },

  mentions: {
    list: (params: { date?: string; date_from?: string; date_to?: string; source_type?: string; sentiment?: string; risk?: string; workflow_status?: string; limit?: number } = {}) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value));
      return request<{ mentions: any[] }>(`/mentions?${query.toString()}`);
    },
    digests: (params: { date?: string; date_from?: string; date_to?: string; limit?: number } = {}) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value));
      return request<{ digests: any[] }>(`/mention-digests?${query.toString()}`);
    },
    monthly: (params: { month?: string; limit?: number } = {}) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value));
      return request<{ monthly_summaries: any[] }>(`/mention-digests/monthly?${query.toString()}`);
    },
    rebuildMonthly: (month: string) => request<{ monthly_summary: any }>('/mention-digests/monthly/rebuild', { method: 'POST', body: JSON.stringify({ month }) }),
    digestRevisions: (id: string) => request<{ revisions: any[] }>(`/mention-digests/${encodeURIComponent(id)}/revisions`),
    runs: (limit = 20) => request<{ runs: any[] }>(`/mentions/runs?limit=${limit}`),
    updateStatus: (id: string, data: { workflow_status: string; internal_note?: string; exclusion_reason?: string }) =>
      request<{ success: boolean }>(`/mentions/${encodeURIComponent(id)}/status`, { method: 'PATCH', body: JSON.stringify(data) }),
    keys: () => request<{ api_keys: any[] }>('/mentions/keys'),
    createKey: (data: { name: string }) =>
      request<{ api_key: any; token: string }>('/mentions/keys', { method: 'POST', body: JSON.stringify(data) }),
    revokeKey: (id: string) => request<{ success: boolean }>(`/mentions/keys/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  },

  announcementPopups: {
    active: () =>
      request<{ popup: any | null }>('/announcement-popups/active'),
    list: () =>
      request<{ popups: any[] }>('/announcement-popups'),
    create: (data: Record<string, unknown>) =>
      request<{ success: boolean; id: string }>('/announcement-popups', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: Record<string, unknown>) =>
      request<{ success: boolean }>('/announcement-popups/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    end: (id: string) =>
      request<{ success: boolean }>('/announcement-popups/' + id + '/end', { method: 'POST' }),
    delete: (id: string) =>
      request<{ success: boolean }>('/announcement-popups/' + id, { method: 'DELETE' }),
  },

  cooperation: {
    list: (filter?: string) =>
      request<{ requests: any[] }>('/cooperation' + (filter ? '?filter=' + filter : '')),
    dashboard: () =>
      request<{ alerts: any[] }>('/cooperation/dashboard'),
    get: (id: string) =>
      request<{ request: any; replies: any[]; photos: any[] }>('/cooperation/' + id),
    create: (data: { receiver_id: string; court?: string; case_year?: string; case_type?: string; case_number?: string; content?: string }) =>
      request<{ success: boolean; id: string }>('/cooperation', { method: 'POST', body: JSON.stringify(data) }),
    accept: (id: string) =>
      request('/cooperation/' + id + '/accept', { method: 'POST' }),
    complete: (id: string) =>
      request('/cooperation/' + id + '/complete', { method: 'POST' }),
    reply: (id: string, data: { content?: string; photos?: { file_name: string; file_data: string; file_size: number }[] }) =>
      request<{ success: boolean; reply_id: string }>('/cooperation/' + id + '/reply', { method: 'POST', body: JSON.stringify(data) }),
    getPhoto: (photoId: string) =>
      request<{ photo: { id: string; file_name: string; file_data: string; file_size: number } }>('/cooperation/photos/' + photoId),
    delete: (id: string) =>
      request('/cooperation/' + id, { method: 'DELETE' }),
  },

  drive: {
    settings: () =>
      request<{ settings: any; last_backup_at: string | null; pending_count: number; failed_last_7d: number }>('/drive/settings'),
    saveSettings: (data: Partial<{ root_folder_name: string; folder_pattern: string; filename_pattern: string; auto_enabled: boolean }>) =>
      request<{ success: boolean }>('/drive/settings', { method: 'PUT', body: JSON.stringify(data) }),
    disconnect: () =>
      request<{ success: boolean }>('/drive/disconnect', { method: 'POST' }),
    oauthStart: () =>
      request<{ url: string; state: string }>('/drive/oauth/start'),
    pending: () =>
      request<{ documents: Array<{ id: string; title: string; template_id: string | null; template_name: string | null; branch: string; department: string; author_name: string; author_branch: string; author_department: string; author_position: string | null; approved_at: string; created_at: string; updated_at: string }> }>('/drive/pending'),
    logs: (limit = 30) =>
      request<{ logs: any[] }>('/drive/logs?limit=' + limit),
    runNow: (limit?: number) =>
      request<{ processed: number; success: number; failed: number; skipped: number; error?: string; details?: Array<{ id: string; title: string; status: 'success' | 'failed'; folder?: string; file_id?: string; error?: string }> }>(
        `/drive/run-now${limit ? `?limit=${limit}` : ''}`,
        { method: 'POST' },
      ),
    testSend: (document_ids: string[]) =>
      request<{ processed: number; success: number; failed: number; error?: string; details?: Array<{ id: string; title: string; status: 'success' | 'failed'; folder?: string; file_id?: string; error?: string }> }>('/drive/test-send', {
        method: 'POST',
        body: JSON.stringify({ document_ids }),
      }),
    testToken: () =>
      request<{ success: boolean; expires_in?: number; error?: string }>('/drive/test-access-token'),
    retryFailed: (params: { document_ids?: string[]; all?: boolean }) =>
      request<{ success: boolean; deleted?: number; error?: string }>('/drive/retry-failed', {
        method: 'POST',
        body: JSON.stringify(params),
      }),
    errorSummary: () =>
      request<{ summary: Array<{ category: string; cnt: number; sample_message: string }> }>('/drive/error-summary'),
    documentRetention: () =>
      request<{
        retention_months: number; cutoff: string; dry_run: boolean; documents: number;
        approval_steps: number; signatures: number; document_logs: number; drive_backup_logs: number;
        alert_approval_pending: number; document_journal_links: number; document_journal_link_candidates: number;
        document_journal_link_backfill_log: number; orphan_drive_backup_logs: number;
      }>('/drive/document-retention'),
    runDocumentRetention: () =>
      request<{
        retention_months: number; cutoff: string; dry_run: boolean; documents: number;
        approval_steps: number; signatures: number; document_logs: number; drive_backup_logs: number;
        alert_approval_pending: number; document_journal_links: number; document_journal_link_candidates: number;
        document_journal_link_backfill_log: number; orphan_drive_backup_logs: number;
      }>('/drive/document-retention/run', { method: 'POST' }),
  },

  cases: {
    list: (params: { search?: string; period?: string; manager_id?: string; limit?: number } = {}) => {
      const q = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') q.set(k, String(v)); });
      return request<{ cases: any[] }>(`/cases${q.toString() ? '?' + q.toString() : ''}`);
    },
    detail: (id: string) => request<{ case: any }>(`/cases/${id}`),
    update: (id: string, data: { registered_at?: string; consultant_name?: string | null; consultant_position?: string | null; manager_username?: string; manager_name?: string; client_name?: string; fee_type?: 'fixed' | 'actual'; fee_amount?: number }) =>
      request<{ success: boolean; case: any }>(`/cases/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
    bonusSummary: (period: string, opts?: { salary_only_month?: string }) => {
      const q = new URLSearchParams({ period });
      if (opts?.salary_only_month) q.set('salary_only_month', opts.salary_only_month);
      return request<{ period: string; period_label: string; summary: Array<{ consultant_user_id: string | null; consultant_name: string; consultant_position: string | null; consultant_branch: string | null; consultant_department: string | null; cnt: number; total_fee: number; total_fee_raw: number; total_fee_adjusted: number; bonus: number; case_allowance_excluded?: boolean; case_allowance_exclusion_reason?: string | null }> }>(`/cases/bonus/summary?${q.toString()}`);
    },
    bonusMe: (period: string) => request<{ period: string; period_label: string; total_fee: number; total_fee_raw: number; total_fee_adjusted: number; case_count: number; bonus: number; case_allowance_excluded?: boolean; case_allowance_exclusion_reason?: string | null }>(`/cases/bonus/me?period=${period}`),
    delete: (id: string, reason?: string) =>
      request<{ success: boolean }>(`/cases/${id}${reason ? '?reason=' + encodeURIComponent(reason) : ''}`, { method: 'DELETE' }),
    finalizeBonus: (period: string) =>
      request<{ success: boolean; period: string; period_label: string; inserted: number; skipped: number; ineligible: number; details: Array<{ user_id: string; user_name: string; bonus: number; status: string; reason?: string }> }>(`/cases/finalize-bonus`, { method: 'POST', body: JSON.stringify({ period }) }),
  },

  lawitgoSettlementLedger: {
    list: (params: { month?: string; status?: 'active' | 'deleted' | 'all'; search?: string; limit?: number } = {}) => {
      const q = new URLSearchParams();
      Object.entries(params).forEach(([key, value]) => { if (value !== undefined && value !== '') q.set(key, String(value)); });
      return request<{ items: any[] }>(`/lawitgo-settlement-ledger${q.toString() ? '?' + q.toString() : ''}`);
    },
    history: (id: string) => request<{ history: any[] }>(`/lawitgo-settlement-ledger/${encodeURIComponent(id)}/history`),
    update: (id: string, data: {
      consultant_user_id: string; client_name: string; settlement_date: string; amount: number;
      statement_title?: string; statement_content?: string | null; reason?: string;
    }) => request<{ success: boolean }>(`/lawitgo-settlement-ledger/${encodeURIComponent(id)}`, {
      method: 'PUT', body: JSON.stringify(data),
    }),
    delete: (id: string, reason: string) => request<{ success: boolean }>(`/lawitgo-settlement-ledger/${encodeURIComponent(id)}`, {
      method: 'DELETE', body: JSON.stringify({ reason }),
    }),
  },

  rooms: {
    config: () =>
      request<{ config: Record<string, string[]> }>('/rooms/config'),
    list: (params: { branch: string; room?: string; date?: string; from?: string; to?: string; include_cancelled?: boolean }) => {
      const q = new URLSearchParams();
      q.set('branch', params.branch);
      if (params.room) q.set('room', params.room);
      if (params.date) q.set('date', params.date);
      if (params.from) q.set('from', params.from);
      if (params.to) q.set('to', params.to);
      if (params.include_cancelled) q.set('include_cancelled', '1');
      return request<{ reservations: Array<{ id: string; user_id: string; branch: string; room_name: string; reservation_date: string; start_time: string; end_time: string; title: string; note: string; status: string; user_name?: string; user_department?: string; user_position?: string; user_branch?: string; created_at: string }> }>('/rooms/reservations?' + q.toString());
    },
    create: (data: { branch: string; room_name: string; reservation_date: string; start_time: string; end_time: string; title?: string; note?: string }) =>
      request<{ success: boolean; id: string }>('/rooms/reservations', { method: 'POST', body: JSON.stringify(data) }),
    cancel: (id: string) =>
      request('/rooms/reservations/' + id, { method: 'DELETE' }),
  },

  journal: {
    holidays: (year: string) =>
      request<{ holidays: Array<{ holiday_date: string }> }>('/journal/holidays?year=' + encodeURIComponent(year)),
    members: () =>
      request<{ members: { id: string; name: string; role: string; branch: string; department: string; position_title?: string; login_type?: string }[] }>('/journal/members'),
    list: (params?: { date?: string; range?: string; from?: string; to?: string }) => {
      const q = new URLSearchParams();
      if (params?.date) q.set('date', params.date);
      if (params?.range) q.set('range', params.range);
      if (params?.from) q.set('from', params.from);
      if (params?.to) q.set('to', params.to);
      const qs = q.toString();
      return request<{ entries: import('./journal/types').JournalEntry[] }>('/journal' + (qs ? '?' + qs : ''));
    },
    create: (data: { target_date: string; activity_type: string; activity_subtype?: string; data: Record<string, unknown>; user_id?: string }) =>
      request<{ entry: { id: string } }>('/journal', { method: 'POST', body: JSON.stringify(data) }),
    update: (id: string, data: { activity_subtype?: string; data?: Record<string, unknown>; completed?: number; fail_reason?: string; bid_field_only?: boolean; user_id?: string }) =>
      request('/journal/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    delete: (id: string) =>
      request('/journal/' + id, { method: 'DELETE' }),
    dismissAlert: (alert_type: string, alert_key: string) =>
      request('/journal/dismiss-alert', { method: 'POST', body: JSON.stringify({ alert_type, alert_key }) }),
    dismissAlertsBulk: (keys: { alert_type: string; alert_key: string }[]) =>
      request('/journal/dismiss-alerts-bulk', { method: 'POST', body: JSON.stringify({ keys }) }),
    dismissedAlerts: () =>
      request<{ keys: string[] }>('/journal/dismissed-alerts'),
    checkCaseNo: (caseNo: string, court?: string, itemNo?: string, ownerId?: string) => {
      const q = new URLSearchParams({ case_no: caseNo });
      if (court) q.set('court', court);
      if (itemNo !== undefined) q.set('item_no', itemNo);
      if (ownerId) q.set('owner_id', ownerId);
      return request<{ exists: boolean; entries: { id: string; user_id: string; user_name: string; target_date: string; court: string }[] }>('/journal/check-case-no?' + q.toString());
    },
    duplicateInspections: (all?: boolean) =>
      request<{ duplicates: { case_no: string; court: string; item_no: string; branch: string; user_names: string; user_count: number; first_date: string; last_date: string }[] }>('/journal/duplicate-inspections' + (all ? '?all=true' : '')),
  },

  freelancerBids: {
    list: (params: { branch?: string; assignee?: string } = {}) => {
      const q = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => { if (v !== undefined && v !== '') q.set(k, String(v)); });
      return request<{ rows: Array<{
        id: string; user_id: string; owner_name?: string; owner_branch?: string; owner_department?: string; owner_position_title?: string;
        can_edit?: number; can_delete?: number;
        bid_date: string; court: string; case_number: string; item_no: string;
        client_name: string; bidder_name: string; property_type: string;
        suggested_price: number | null; actual_bid_price: number | null; winning_price: number | null;
        bid_result: '대기' | '실패' | '낙찰' | '취소'; deviation_reason: string; created_at: string; updated_at: string;
        sales_record_id?: string; sales_status?: string; sales_amount?: number;
        source_type?: 'legacy' | 'auction_schedule'; source_id?: string; schedule_id?: string;
      }>; filters?: {
        branches: Array<{ branch: string }>;
        assignees: Array<{ id: string; name: string; branch: string }>;
      } }>(`/freelancer-bids${q.toString() ? '?' + q.toString() : ''}`);
    },
  },

  auctionSchedule: {
    createOptions: () => request<{ assignees: Array<{
      id: string; name: string; role: string; branch: string; department: string; position_title?: string;
    }> }>('/auction-schedule/create-options'),
    inspectionSuggestions: (query: string, ownerId?: string) => {
      const q = new URLSearchParams({ q: query });
      if (ownerId) q.set('owner_id', ownerId);
      return request<{ suggestions: Array<{
        id: string;
        target_date: string;
        bid_date: string;
        case_no: string;
        item_no: string;
        client: string;
        court: string;
        place: string;
        property_category: string;
        property_type: string;
      }> }>('/auction-schedule/inspection-suggestions?' + q.toString());
    },
    myBidResultRequirements: () => request<{ entries: Array<{
      id: string;
      user_id: string;
      user_name: string;
      target_date: string;
      activity_subtype: string;
      data: string;
      missing_fields: string[];
    }>; inspection_entries?: AuctionBidResultEntry[] }>('/auction-schedule/my-bid-result-requirements'),
    bidResultEntry: (id: string) => request<{ entry: AuctionBidResultEntry }>(
      '/auction-schedule/' + encodeURIComponent(id) + '/bid-result-entry',
    ),
    list: (params: { start: string; end: string; branch?: string }) => {
      const q = new URLSearchParams(params);
      return request<{ entries: Array<{
        id: string;
        user_id: string;
        user_name: string;
        user_role?: string;
        position_title?: string;
        target_date: string;
        activity_type: '입찰' | '임장' | '미팅';
        activity_subtype: string;
        data: string;
        branch: string;
        department: string;
        created_at: string;
        updated_at: string;
        source_type?: 'auction_schedule' | 'employee_journal' | 'inspection_projection';
        bid_result_block_reason?: string;
        read_only?: number;
      }>; holidays: string[] }>('/auction-schedule?' + q.toString());
    },
    create: (data: {
      user_id?: string;
      target_date: string;
      activity_type: string;
      activity_subtype?: string;
      data: Record<string, unknown>;
    }) => request<{ entry: { id: string; user_id: string; target_date: string; activity_type: string } }>(
      '/auction-schedule',
      { method: 'POST', body: JSON.stringify(data) },
    ),
    update: (id: string, data: Record<string, unknown>) =>
      request<{ success: boolean }>('/auction-schedule/' + id, { method: 'PUT', body: JSON.stringify(data) }),
    updateBidPrices: (id: string, data: { suggested_price?: number; actual_bid_price?: number; winning_price?: number }) =>
      request<AuctionBidPriceSaveResponse>('/auction-schedule/' + id + '/bid-prices', { method: 'PUT', body: JSON.stringify(data) }),
    setBidResult: (id: string, data: {
      result: 'won' | 'failed' | 'withdrawn' | 'cancelled' | 'pending';
      suggested_price?: number;
      actual_bid_price?: number;
      winning_price?: number;
      client_phone?: string;
      bid_proxy?: boolean;
      proxy_agent?: string;
    }) => request<AuctionBidResultSaveResponse>(
      '/auction-schedule/' + id + '/bid-result',
      { method: 'POST', body: JSON.stringify(data) },
    ),
    delete: (id: string) =>
      request<{ success: boolean }>('/auction-schedule/' + id, { method: 'DELETE' }),
    checkCaseNo: (caseNo: string, court?: string, itemNo?: string, ownerId?: string) => {
      const q = new URLSearchParams({ case_no: caseNo });
      if (court) q.set('court', court);
      if (itemNo !== undefined) q.set('item_no', itemNo);
      if (ownerId) q.set('owner_id', ownerId);
      return request<{ exists: boolean; entries: { id: string; user_id: string; user_name: string; target_date: string; court: string }[] }>(
        '/auction-schedule/check-case-no?' + q.toString(),
      );
    },
  },

  alimtalk: {
    logs: (params?: { template?: string; search?: string; limit?: number }) => {
      const q = new URLSearchParams();
      if (params?.template) q.set('template', params.template);
      if (params?.search) q.set('search', params.search);
      if (params?.limit) q.set('limit', String(params.limit));
      return request<{ logs: any[] }>('/alimtalk/logs' + (q.toString() ? '?' + q.toString() : ''));
    },
    status: () => request<{ configured: boolean; templates: any[]; categories: any[] }>('/alimtalk/status'),
    refreshStatus: () => request<{ success: boolean; checked: number }>('/alimtalk/refresh-status', { method: 'POST' }),
    resendFailed: () => request<{ success: boolean; reset: number; dispatch: { picked: number; sent: number; failed: number; skipped_no_phone: number } }>('/alimtalk/resend-failed', { method: 'POST' }),
  },
};
