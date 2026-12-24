# 회사·서비스 소개 배포 기록

- 기준 커밋: `1fcb4e19de0fa5abd310685f4c666b775cb43ba4` (기존 운영 배포 검증 기록과 일치)
- 별도 배포 폴더: `.tmp/deploy-introduction-20261224`
- 포함: 소개 페이지 두 개, 공개 라우트, 관련 이미지·영상·로컬 폰트 및 모바일 전용 스타일
- 제외: 별도 작업 중인 Capacitor/모바일 앱, API·Worker·업무 화면 수정과 CORS 설정 변경
- 데이터베이스 마이그레이션 없음

## 검증

- TypeScript 및 Vite production build 통과, Wrangler dry-run 통과
- 운영 최초 검증에서 외부 폰트의 CSP 차단 확인. 보안 정책은 유지하고 폰트와 OFL 라이선스를 `public/fonts/introduction`에 저장하여 해결
- 운영 HTML·영상·이미지 HTTP 200, `/api/health` 정상
- 새 브라우저 프로필에서 회사소개·서비스 소개 렌더링, 음소거 영상, 이미지 로딩 확인
- 모바일 320/360/390/430/768px 및 844px 가로 화면: 가로 넘침·이미지 오류 없음, 모든 상단 메뉴 표시
- 모바일 재구성 전후 `main.textContent` 일치: 본문 내용 변경 없음
- 데스크톱 1920px, 높이 1080/969/900px에서 모든 본문 섹션 한 화면 유지
- 기존 Claude 리뷰는 과거 커밋 기준. 외부 Claude 검토는 별도 승인 없이 실행하지 않음

모바일 개선은 `MyAuctionMobile.css`로 분리했으며 900px 이하에서만 적용한다.

- 최종 운영 버전: `67d638dc-2d91-41be-8f07-455bec127210`
- 배포 주소: `https://my-docs.kr/my-auction`, `https://my-docs.kr/my-auction/services`
