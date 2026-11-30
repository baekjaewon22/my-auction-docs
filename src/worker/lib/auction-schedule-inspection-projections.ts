import {
  auctionScheduleBidResultMissingFields,
  isAuctionScheduleAutoCancellationDue,
  isAuctionScheduleBidResultDue,
  isPublicAuctionPriceEditOpen,
} from '../../shared/auction-schedule.ts';
import { inspectionProjectionId } from '../../shared/auction-schedule-projection.ts';
import { isValidAuctionScheduleDate } from '../../shared/auction-schedule-write-access.ts';
import {
  buildPersonalCalendarAuctionEvents,
  INSPECTION_BID_RESULT_BLOCK_REASON,
  loadPersonalCalendarAuctionRows,
  type CalendarAuctionScheduleRow,
} from './personal-calendar-auction-events.ts';

export interface InspectionBidProjection {
  id: string;
  source_id: string;
  user_id: string;
  user_name: string;
  position_title: string;
  owner_branch: string;
  target_date: string;
  activity_type: '입찰';
  activity_subtype: string;
  data: string;
  branch: string;
  department: string;
  created_at: string;
  updated_at: string;
  bid_result_block_reason?: string;
}

function parseData(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(String(value || '{}'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * 캘린더·제공 API와 같은 병합 규칙으로, 저장된 입찰이 없는 임장 파생 입찰만 고른다.
 * rows에는 같은 기간의 입찰 행도 들어 있어야 이미 저장된 입찰과 중복되지 않는다.
 */
export function selectInspectionBidProjections(rows: CalendarAuctionScheduleRow[]): InspectionBidProjection[] {
  const rowsById = new Map(rows
    .filter(row => row.source_kind === 'inspection')
    .map(row => [row.id, row]));
  return buildPersonalCalendarAuctionEvents(rows).flatMap((event) => {
    if (event.source_kind !== 'inspection' || !isValidAuctionScheduleDate(event.event_date)) return [];
    const row = rowsById.get(event.source_id);
    if (!row) return [];
    return [{
      id: inspectionProjectionId(row.id),
      source_id: row.id,
      user_id: row.user_id,
      user_name: row.user_name || '',
      position_title: row.position_title || '',
      owner_branch: row.branch || '',
      target_date: event.event_date,
      activity_type: '입찰' as const,
      activity_subtype: row.activity_subtype || String(parseData(row.data).caseNo || ''),
      data: row.data,
      branch: row.source_branch || row.branch || '',
      department: row.department || '',
      created_at: row.created_at,
      updated_at: row.updated_at,
      ...(event.inspection_bid_materialization_ready
        ? {}
        : { bid_result_block_reason: INSPECTION_BID_RESULT_BLOCK_REASON }),
    }];
  });
}

/** 지사 필터와 무관하게 전체 원본으로 중복을 판정한다(지사 이동 이력이 있어도 이중 표시하지 않음). */
export async function loadInspectionBidProjections(
  db: D1Database,
  from: string,
  to: string,
  ownerId?: string,
): Promise<InspectionBidProjection[]> {
  const rows = await loadPersonalCalendarAuctionRows(
    db, from, to, ownerId ? { mode: 'self', value: ownerId } : { mode: 'all' },
  );
  return selectInspectionBidProjections(rows);
}

/**
 * 결과 입력 시각이 지난 파생 입찰. 자동취소 대상이 아니어서 과거 건이 계속 남으므로,
 * 저장된 입찰의 입력 기간(일반 5일·공매 7일)이 지난 건은 안내하지 않는다.
 */
export function dueInspectionBidProjections(
  projections: InspectionBidProjection[],
  now: Date = new Date(),
): Array<InspectionBidProjection & { missing_fields: string[] }> {
  return projections.flatMap((entry) => {
    const data = parseData(entry.data);
    if (!isAuctionScheduleBidResultDue(entry.target_date, now)) return [];
    if (
      isAuctionScheduleAutoCancellationDue(entry.target_date, now)
      && !isPublicAuctionPriceEditOpen(data, entry.target_date, now)
    ) return [];
    return [{ ...entry, missing_fields: auctionScheduleBidResultMissingFields(data) }];
  });
}
