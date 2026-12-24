// Source: owner-supplied service memo, 2026-12-24. No source-site crawling.
// Names, prices, destinations and visibility are maintained here.
export type ServiceId = 'search' | 'allinone' | 'analysis' | 'bid' | 'eviction' | 'npl' | 'presale' | 'consultation';
export type Service = {
  id: ServiceId; enabled: boolean; name: string; href: string; action: string;
  situation: string; summary: string; price: string; tax: string;
  points: string[]; conditions: { label: string; text: string }[];
};
const site = 'https://www.my-auction.co.kr';
export const serviceContent = {
  date: '2026-12-24',
  brand: { name: '마이옥션', logo: '/brand/myauction-logo-dark.png', tagline: '모두의 부동산경매' },
  // TODO(확인): /images/logo.svg 원본 파일을 전달받으면 로컬 로고 경로 교체. 원본을 다시 그리지 않음.
  company: { name: '(주)엘앤씨부동산중개법인', ceo: '정민준', registration: '127-86-29704', realtyRegistration: '제 41150-2023-00040 호', email: 'lnccorp433@my-auction.co.kr', phone: '1544-6542', paymentPhone: '031-928-4711' },
  channels: { site, mobile: 'https://m.my-auction.co.kr', app: `${site}/company/app.php`, ios: 'https://apps.apple.com/kr/app/id1561075521', youtube: 'https://www.youtube.com/@my-auction', instagram: 'https://www.instagram.com/myauction_official', blog: 'https://blog.naver.com/my_lnc' },
  // TODO(확인): Google Play 앱 ID. 확인 전에는 앱 안내 페이지로만 연결.
  refundNotice: '법령에 따른 청약철회·환불 권리가 인정되는 경우에는 해당 규정이 우선 적용됩니다.',
  allinone: {
    plans: [
      { name: '주거용 올인원', price: '550,000원', tax: '부가세 포함', target: '아파트·오피스텔·단독주택·주상복합·다세대·빌라 등' },
      { name: '토지/상업용 올인원', price: '1,100,000원', tax: '부가세 포함', target: '토지·상가·근린주택·다가구·빌딩·숙박시설·공장 등' },
      { name: 'VIP회원 올인원', price: '2,200,000원', tax: '부가세 포함', target: '주거용·토지·상업용 전체 / 낙찰 수수료 할인' },
    ],
    fee: { label: '낙찰 수수료 별도', tax: '부가세 별도', minimum: '2,000,000원', detail: '계약비용과 낙찰 수수료는 서로 다른 비용입니다. 물건·회원 유형에 따른 적용 요율은 계약 전에 안내받으세요.' },
    // TODO(확인): 메모 9장 수수료 페이지 불일치. 확정 전 0.9%/0.7% 등 요율표 및 계산 예시 미노출.
    // TODO(확인): 입찰대리/법원 동행의 지원 범위 및 단품 비용 포함 여부. 포함으로 표시하지 않음.
    // TODO(확인): 명도 별도 수임약정 및 비용 범위. 계약비용에 명도 선임료가 포함된다고 표시하지 않음.
    scopeNote: '입찰 지원과 명도 연계의 구체적인 업무 범위·비용·약정은 신청 전에 확인해 주세요. 명도는 법무법인 명승이 수행합니다.',
    retry: '패찰하면 추가비용 없이 다른 물건으로 컨설팅을 이어갑니다.',
    steps: [
      ['물건 선정', '희망지역·금액대·물건종류를 듣고 검토할 물건을 제안합니다.'],
      ['권리분석', '선순위 임차인, 말소되지 않는 권리, 유치권 등 확인할 사항을 검토합니다.'],
      ['현장조사', '컨설턴트가 현장을 방문해 주변 시세와 현장 문제를 살핍니다.'],
      ['입찰가 분석', '자료와 현장조사를 바탕으로 예상비용과 입찰가를 검토·제안합니다.'],
      ['입찰 준비', '필요서류와 입찰표를 점검하고 입찰 준비를 안내합니다.'],
      ['잔금대출 검토', '대출 가능 여부·금액·이자율을 검토하고 제휴 금융권을 안내합니다.'],
      ['명도 연계·사후상담', '법무법인의 인도 절차로 연계하고, 입주·임대·매각 상담을 이어갑니다.'],
    ],
    outputs: [
      ['컨설팅 브리핑자료', '물건개요·현황, 권리분석, 투자가치 검토, 담당자 의견, 명도 및 입찰 준비 내용을 정리합니다.'],
      ['현장분석 동영상', '진입로·외부전경·제시외건물 등 현장에서 확인한 내용을 영상으로 전달합니다.'],
    ],
  },
  analysisPrices: [
    { name: '감정가 10억 원 미만', price: '110,000원', tax: '부가세 포함' },
    { name: '감정가 10억 원 이상', price: '220,000원', tax: '부가세 포함' },
    { name: '특수물건', price: '220,000원', tax: '부가세 포함' },
  ],
  eviction: {
    provider: '법무법인 명승', phone: '1644-5188',
    plans: [
      { name: '실비제', price: '900,000원', tax: '부가세 별도', detail: '기본 선임료. 실제 발생 비용은 별도입니다.' },
      { name: '정액제', price: '맞춤견적', tax: '세부 견적 안내', detail: '약정 범위 내 제비용을 명승이 부담합니다.' },
      { name: '기타 부동산', price: '개별 검토', tax: '세부 견적 안내', detail: '토지·공장·창고 등 목적물별로 검토합니다.' },
    ],
    notice: '표시 금액은 기본 선임료 기준입니다. 목적물, 점유자 수, 집행 난이도에 따라 비용이 달라질 수 있습니다.',
  },
  searches: [
    { name: '경매종합검색', text: '지역·법원·가격·면적·매각기일 등 조건으로 검색하고 검색조건을 저장합니다.', href: `${site}/auction/search.php` },
    { name: 'AI 경매검색', text: '“강남구 아파트 중에 가격 낮은순으로 보여줘”처럼 문장으로 찾습니다.', href: `${site}/auction/searchai.php` },
    { name: '지도·역세권검색', text: '지도 위치나 노선·역으로 찾고, 역에서 100m~1,000m 거리를 지정합니다.', href: `${site}/auction/map_search.php`, extraHref: `${site}/auction/subway.php`, extraName: '역세권검색' },
    { name: '특수물건검색', text: '유치권·법정지상권·지분매각 등 검토할 조건이 있는 물건을 모아 봅니다.', href: `${site}/auction/special.php` },
    { name: '공매검색', text: '경매 외 공매 물건도 검색하며 검토할 대상을 넓힙니다.', href: `${site}/auction/public.php` },
  ],
  information: [
    ['물건과 일정', '사진 · 감정가 · 최저가 · 입찰보증금 · 매각일정'],
    ['권리관계와 서류', '임차인현황 · 등기부 · 건축물대장 · 매각물건명세서 · 현황조사서'],
    ['시세와 지역', '실거래가 · 아파트 단지정보 · 로드뷰 · 토지이용계획 · 도시계획'],
    ['비교와 입찰 준비', '예상배당표 · 수익률분석 · 입찰표작성 · 인근진행물건 · 인근매각사례'],
  ],
  branches: [
    { name: '의정부 본사', address: '경기도 의정부시 녹양로 41 (가능동) 풍전빌딩 2층', phone: '1544-6542' },
    { name: '강남지사', address: '서울특별시 서초구 서초대로 347 서초크로바타워 6층', phone: '02-6952-4240' },
    { name: '대전지사', address: '대전시 서구 둔산로 123번길 43, PJ빌딩 302호', phone: '042-716-3445' },
    { name: '부산지사', address: '부산시 연제구 법원로32번길 9 고려빌딩 2층', phone: '051-714-1454' },
  ],
};

export const services: Record<ServiceId, Service> = {
  search: { id: 'search', enabled: true, name: '경매·공매 정보 검색', href: `${site}/auction/search.php`, action: '경매물건 검색하기', situation: '어떤 물건이 있는지 먼저 보고 싶어요', summary: '회원가입 후 전국 경매물건 정보를 무료로 검색·열람합니다.', price: '무료', tax: '', points: [], conditions: [] },
  allinone: { id: 'allinone', enabled: true, name: '올인원 컨설팅', href: `${site}/counsel/report03.php`, action: '올인원 상담·신청', situation: '경매가 처음이라 전 과정을 함께하고 싶어요', summary: '담당 컨설턴트가 물건 선정부터 입찰 준비, 명도 연계와 사후상담까지 함께합니다.', price: '계약비용 + 낙찰 수수료', tax: '각 비용의 부가세 구분 확인', points: [], conditions: [] },
  analysis: { id: 'analysis', enabled: true, name: '전문가 권리분석', href: `${site}/counsel/report01.php`, action: '권리분석 신청', situation: '물건은 골랐는데 권리관계가 궁금해요', summary: '공부상 권리관계와 입찰에 필요한 사항을 검토하고 권리분석 보증서를 발행합니다.', price: '110,000원 / 220,000원', tax: '부가세 포함', points: ['사건번호를 톡상담 또는 담당 컨설턴트에게 전달', '유치권·법정지상권·선순위 가등기·가처분 등 특수물건은 별도 구분'], conditions: [
    { label: '진행', text: '신청·결제 → 사건번호 전달 → 영업일 1~2일 내 보증서 발행. 다음 날 입찰이면 먼저 문의해 주세요.' },
    { label: '환불 안내', text: '사이트 안내 기준: 보증서 발행 전에는 결제취소·환불 가능, 발행 후에는 환불 불가.' },
    { label: '확인할 내용', text: '발행 문서의 검토 대상과 범위는 신청 전에 확인해 주세요.' },
  ] },
  // Set enabled=false to hide bidding from the selector, detail, prices and FAQ together.
  bid: { id: 'bid', enabled: true, name: '입찰대리', href: `${site}/proxy/proxy01.php`, action: '입찰대리 신청', situation: '입찰일에 법원에 갈 수 없어요', summary: '입찰일에 직접 출석하기 어려운 분을 위해 등록 매수신청대리인인 공인중개사가 법원 입찰을 대리합니다.', price: '120,000원', tax: '부가세 포함', points: ['제주도를 포함한 전국 법원 대상', '입찰 서류에는 입찰자 본인의 자필서명이 필요합니다.'], conditions: [
    { label: '신청 기한', text: '최소 입찰 2일 전까지 신청하세요. 인감증명서 등 준비 서류를 먼저 확인해 주세요.' },
    { label: '환불 안내', text: '사이트 안내 기준: 당일 취소 시 50% 환불.' },
  ] },
  eviction: { id: 'eviction', enabled: true, name: '명도', href: 'https://lawitgo.com/diagnosis/session3', action: '명승 명도 진단·견적', situation: '낙찰받은 물건에 점유자가 있어요', summary: '법무법인 명승이 점유자 퇴거 협상과 인도 절차를 진행합니다.', price: '900,000원부터', tax: '부가세 별도 · 실제 발생 비용 별도', points: ['강제집행신청·보전처분 서류 대행, 점유자 퇴거 협상, 변호사 내용증명', '전담 카카오톡 상담, 주요 절차별 알림톡과 진행 현황 제공'], conditions: [] },
  npl: { id: 'npl', enabled: true, name: 'NPL 컨설팅', href: `${site}/counsel/npl.php`, action: 'NPL 상담', situation: '경매 경험을 바탕으로 채권 투자를 검토해요', summary: '상환이 이행되지 않아 부실이 발생한 채권을 검토하는 서비스입니다. 경매 경험이 있는 투자자와 공장·사옥이 필요한 기업을 대상으로 합니다.', price: '상담 후 안내', tax: '견적 시 비용·부가세 확인', points: ['매입 가능 물건 선정 → 채권 분석 → 매입 협상 → 양도양수계약 → 낙찰 또는 배당', '채권의 매입 자격과 진행 방식은 개별 상담에서 확인합니다.'], conditions: [] },
  presale: { id: 'presale', enabled: true, name: '사전매각물건', href: `${site}/sale/realty_list.php`, action: '사전매각물건 보기', situation: '', summary: '올인원 회원 전용으로, 경매가 예상되거나 접수된 부동산의 입찰 전후 직접 거래 물건을 확인합니다.', price: '올인원 회원 전용', tax: '', points: [], conditions: [] },
  consultation: { id: 'consultation', enabled: true, name: '경매상담', href: `${site}/counsel/auction.php`, action: '상담 신청하기', situation: '', summary: '물건·입찰·투자에 관해 궁금한 내용을 상담합니다.', price: '무료', tax: '', points: [], conditions: [] },
};

// TODO(확인): 보증금액, 손해배상 범위·보험 적용, 제휴업체 수, 실적, 인원, AMC 관계,
// 순위·수상·다운로드 수, 통신판매업 신고번호는 확정 전 렌더링하지 않음.
// 사전매각의 중개 책임 전면 면제, 회원 자격 영구 유지도 홍보 문구로 사용하지 않음.
export const serviceOrder: ServiceId[] = ['search', 'allinone', 'analysis', 'bid', 'eviction', 'npl', 'presale', 'consultation'];
export const enabledServices = () => serviceOrder.map(id => services[id]).filter(service => service.enabled && (service.id !== 'presale' || services.allinone.enabled));
export const serviceQuestions = () => [
  ...(services.search.enabled ? [{ question: '경매정보는 무료인가요?', answer: '회원가입 후 전국 경매물건 정보를 무료로 볼 수 있습니다.' }] : []),
  ...(services.allinone.enabled ? [
    { question: '올인원 계약비용을 내면 낙찰 수수료는 없나요?', answer: `${serviceContent.allinone.fee.detail} 낙찰 수수료는 부가세 별도이며, 최저 ${serviceContent.allinone.fee.minimum}이 적용됩니다.` },
    { question: '낙찰받지 못하면 다시 비용을 내나요?', answer: serviceContent.allinone.retry },
  ] : []),
  ...(services.analysis.enabled ? [{ question: '권리분석은 얼마나 걸리나요?', answer: services.analysis.conditions[0].text }] : []),
  ...(services.bid.enabled ? [{ question: `${services.bid.name}는 언제까지 신청해야 하나요?`, answer: services.bid.conditions[0].text }] : []),
  ...(services.eviction.enabled ? [{ question: '명도는 누가 진행하나요?', answer: `${serviceContent.eviction.provider}이 진행합니다. 실비제와 정액제 중 상황에 맞게 견적을 확인해 주세요. ${serviceContent.eviction.notice}` }] : []),
];
