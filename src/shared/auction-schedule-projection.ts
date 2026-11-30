// 임장 일정의 입찰기일만 있고 아직 입찰 행이 저장되지 않은 '임장 연동' 입찰.
// 화면 식별자는 원본 임장 id와 겹치지 않게 접두어를 붙이고, API 호출에는 원본 id를 쓴다.
const INSPECTION_PROJECTION_PREFIX = 'inspection-projection:';

export function inspectionProjectionId(inspectionId: string): string {
  return `${INSPECTION_PROJECTION_PREFIX}${String(inspectionId || '').trim()}`;
}

export function isInspectionProjectionId(id: unknown): boolean {
  return String(id || '').startsWith(INSPECTION_PROJECTION_PREFIX);
}

/** 결과·입찰가 API에 넘길 원본 일정 id. 저장된 일정이면 그대로 돌려준다. */
export function auctionScheduleSourceId(id: string): string {
  return isInspectionProjectionId(id) ? id.slice(INSPECTION_PROJECTION_PREFIX.length) : id;
}
