import { useEffect } from 'react';
import { useIntroductionView } from '../hooks/useIntroductionView';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUpRight } from 'lucide-react';
import serviceFilm from '../../../my-auction-landing/myauction-ver2.mp4?url';
import { serviceContent as content } from './myAuctionServiceContent';
import './MyAuctionServices.css';
import './MyAuctionMobile.css';

const expertise = [
  { title: '전문가 권리분석', label: 'RIGHTS ANALYSIS', text: '등기부와 임차인현황을 검토하고, 말소기준권리와 인수할 수 있는 권리 등 입찰 전 확인할 사항을 정리합니다.' },
  { title: '변호사의 특수물건 자문', label: 'LEGAL ADVICE', text: '유치권·법정지상권 등 법적 판단이 필요한 특수물건은 제휴 법무법인 변호사의 자문을 통해 검토합니다.' },
  { title: '현장조사와 분석자료', label: 'FIELD RESEARCH', text: '물건의 현황과 주변 시세를 조사하고, 컨설팅 브리핑자료와 현장분석 영상으로 검토 내용을 전달합니다.' },
  { title: '경매 가이드와 콘텐츠', label: 'AUCTION GUIDE', text: '경매절차·입찰방법·용어를 안내하고 마이옥션TV로 사례를 전합니다. AI 챗봇과 담당 컨설턴트 톡상담으로 궁금한 내용을 확인할 수 있습니다.' },
];



export default function MyAuctionServices() {
  useIntroductionView('services');
  useEffect(() => {
    const root = document.documentElement;
    const sections = Array.from(document.querySelectorAll<HTMLElement>('.svc-intro main > section'));
    const footer = document.querySelector<HTMLElement>('.svc-footer');
    const pages = footer ? [...sections, footer] : sections;
    let lockedUntil = 0;
    let wheelTotal = 0;
    let lastWheel = 0;
    const updatePaging = () => {
      root.classList.toggle('myauction-services-fullpage', window.innerWidth > 1120);
      wheelTotal = 0;
    };
    const onWheel = (event: WheelEvent) => {
      if (!root.classList.contains('myauction-services-fullpage') || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || !event.deltaY) return;
      // Leave controls and independently scrollable areas to their native behavior.
      let element = event.target instanceof Element ? event.target : null;
      if (element?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
      while (element && element !== document.body) {
        if (/(auto|scroll)/.test(getComputedStyle(element).overflowY) && element.scrollHeight > element.clientHeight + 1) return;
        element = element.parentElement;
      }
      const now = performance.now();
      if (now < lockedUntil) { event.preventDefault(); return; }
      const direction = Math.sign(event.deltaY);
      const bounds = pages.map(page => page.getBoundingClientRect());
      let current = 0;
      bounds.forEach((bounds, index) => { if (bounds.top <= 2) current = index; });
      if (footer && bounds[bounds.length - 1].bottom <= window.innerHeight + 2) current = bounds.length - 1;
      const active = bounds[current];
      // A short viewport may need ordinary scrolling inside a tall section.
      if ((direction > 0 && active.bottom > window.innerHeight + 2) || (direction < 0 && active.top < -2)) {
        wheelTotal = 0;
        return;
      }
      const next = current + direction;
      if (next < 0 || next >= pages.length) return;
      event.preventDefault();
      if (now - lastWheel > 180 || Math.sign(wheelTotal) !== direction) wheelTotal = 0;
      lastWheel = now;
      wheelTotal += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1);
      if (Math.abs(wheelTotal) < 32) return;
      wheelTotal = 0;
      lockedUntil = now + 850;
      const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      pages[next].scrollIntoView({ block: pages[next] === footer ? 'end' : direction < 0 && bounds[next].height > window.innerHeight ? 'end' : 'start', behavior: reducedMotion ? 'instant' : 'smooth' });
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('resize', updatePaging);
    updatePaging();
    return () => {
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('resize', updatePaging);
      root.classList.remove('myauction-services-fullpage');
    };
  }, []);


  useEffect(() => {
    const previousTitle = document.title;
    document.title = '서비스 소개 | 마이옥션';
    const target = window.location.hash && document.getElementById(window.location.hash.slice(1));
    if (target) target.scrollIntoView({ block: 'start' });
    else window.scrollTo({ top: 0, behavior: 'instant' });
    return () => { document.title = previousTitle; };
  }, []);

  return <div className="myauction-services svc-intro" id="services-top">
    <header className="svc-header"><div className="svc-shell"><Link className="svc-brand" to="/my-auction"><img src="/brand/myauction-logo-light.png" width="136" height="72" alt="마이옥션 · 모두의 부동산경매" /></Link><nav aria-label="서비스 소개 메뉴"><a href="#search">경매·공매 검색</a><a href="#information">제공 정보</a><a href="#apps">모바일·앱</a><Link to="/my-auction">회사소개 <ArrowUpRight size={16} /></Link></nav></div></header>
    <main>
      <section className="svc-hero"><div className="svc-shell svc-hero-grid"><div><p className="svc-eyebrow">MY AUCTION · SERVICES</p><h1 className="svc-hero-type" aria-label="찾는 순간부터, 이해하고 마무리하는 모든 과정까지."><span>찾는 순간부터,</span><span>이해하고 마무리하는</span><span><em>모든 과정까지.</em></span></h1><p className="svc-lead">경매·공매 정보와 AI 검색, 전문가의 권리분석과 컨설팅.<br />마이옥션의 서비스를 하나씩 소개합니다.</p><a className="svc-explore" href="#search">서비스 살펴보기 <ArrowDown size={18} /></a></div><div className="svc-film"><span className="svc-film-label">MY AUCTION · SERVICE FILM</span><video autoPlay loop muted playsInline preload="auto" poster="/my-auction/service-film-poster.jpg" aria-label="마이옥션 서비스 소개 영상"><source src={serviceFilm} type="video/mp4" />브라우저에서 서비스 소개 영상을 재생할 수 없습니다.</video></div></div></section>

      <section className="svc-section" id="search"><div className="svc-shell"><div className="svc-heading"><div><p className="svc-eyebrow">01 · SEARCH</p><h2>관심 있는 부동산을,<br /><em>나에게 익숙한 방식으로.</em></h2></div><p>대한민국 법원경매와 온비드 공매, 신탁사 공매까지.<br />마이옥션은 다양한 물건 정보를 모으고,<br />조건과 위치, 문장으로 탐색하는 방법을 제공합니다.</p></div><div className="svc-editorial svc-search-story"><article><span>CONDITIONS</span><h3>원하는 조건으로 찾기</h3><p>지역과 법원, 가격과 면적을 기준으로 물건을 찾습니다. 매각기일과 물건종류를 함께 살피고, 관심 있는 검색조건을 저장할 수 있습니다.</p></article><article><span>AI & MAP</span><h3>문장과 지도로 탐색하기</h3><p>AI 검색에 원하는 지역과 조건을 문장으로 입력합니다. 지도에서는 물건의 위치를 살피고, 역세권 검색으로 역과의 거리도 확인합니다.</p></article><article><span>AUCTION & PUBLIC SALE</span><h3>다양한 물건 살펴보기</h3><p>주거용 부동산부터 상가·공장·토지까지 탐색합니다. 공매 물건과 유치권·지분매각 등 별도 검토가 필요한 특수물건도 찾아볼 수 있습니다.</p></article></div><div className="svc-section-note"><strong>일정과 관심 분야도 한눈에.</strong><p>경매일정표로 날짜·법원별 매각일을 확인하고, 예정물건과 추천·테마물건으로 탐색 범위를 넓힙니다. 회원가입 후 전국 경매물건 정보를 무료로 열람할 수 있습니다.</p></div></div></section>

      <section className="svc-section svc-pale" id="information"><div className="svc-shell"><div className="svc-heading"><div><p className="svc-eyebrow">02 · INFORMATION</p><h2>하나의 사건을,<br /><em>여러 자료로 살펴봅니다.</em></h2></div><p>사건 기본정보에서 공적 서류, 시세와 주변 여건까지.<br />입찰을 검토하는 데 필요한 자료를<br />사건 상세페이지에서 함께 확인합니다.</p></div><div className="svc-editorial svc-information-story"><article><span>PROPERTY</span><h3>물건의 기본과 진행 상황</h3><p>사진과 감정가, 최저가로 물건의 개요를 파악합니다. 매각일정과 입찰보증금, 문건접수·송달내역으로 사건의 진행 상황을 확인합니다.</p></article><article><span>DOCUMENTS</span><h3>권리관계와 공적 자료</h3><p>등기부와 임차인현황을 함께 살피고, 건축물대장·감정평가서·매각물건명세서·현황조사서 등 입찰 검토에 필요한 자료를 열람합니다.</p></article><article><span>LOCATION & VALUE</span><h3>시세와 지역의 변화</h3><p>실거래가와 인근 낙찰사례로 주변 가격을 비교합니다. 로드뷰·지적도로 주변을 확인하고, 토지이용계획·개발정보·재개발 구역으로 지역의 변화를 살펴봅니다.</p></article><article><span>ANALYSIS</span><h3>비교 분석과 입찰 준비</h3><p>인근 진행물건과 매각사례를 비교하고, 예상배당표와 수익률 분석을 참고합니다. 입찰표 작성 기능도 함께 제공합니다.</p></article></div></div></section>

      <section className="svc-section svc-consulting" id="apps"><div className="svc-shell"><div className="svc-heading"><div><p className="svc-eyebrow">03 · PC & MOBILE</p><h2>어디에서든,<br /><em>익숙한 화면으로.</em></h2></div><p>PC부터 손안의 스마트폰까지.<br />마이옥션은 다양한 환경에서 경매정보를 제공합니다.</p></div><div className="svc-platform-layout"><figure className="svc-platform-capture svc-live-devices"><div className="svc-device-pair"><div className="svc-monitor"><div className="svc-screen-bar"><i /><i /><i /><span>my-auction.co.kr</span></div><a className="svc-live-screen" href="/my-auction/platform-desktop-live.png" target="_blank" rel="noopener noreferrer" aria-label="마이옥션 PC 실제 화면 크게 보기"><img src="/my-auction/platform-desktop-live.png" width="4320" height="2700" alt="마이옥션 PC 홈페이지 실제 화면" loading="lazy" /></a><div className="svc-monitor-chin" /><div className="svc-monitor-stand" /></div><div className="svc-phone"><div className="svc-phone-speaker" /><a className="svc-live-screen" href="/my-auction/platform-mobile-live.png" target="_blank" rel="noopener noreferrer" aria-label="마이옥션 모바일 실제 화면 크게 보기"><img src="/my-auction/platform-mobile-live.png" width="1170" height="2532" alt="마이옥션 모바일 홈페이지 실제 화면" loading="lazy" /></a><div className="svc-phone-home" /></div></div><figcaption>실제 PC · 모바일 화면 <span>화면을 누르면 원본을 크게 볼 수 있습니다.</span></figcaption></figure><div className="svc-app-support"><article><span>DESKTOP</span><h3>PC 지원</h3><p>넓은 화면에서 경매물건을 검색하고 사건정보와 공적 자료를 살펴봅니다.</p></article><article><span>MOBILE WEB</span><h3>모바일 웹 지원</h3><p>별도의 앱 설치 없이 스마트폰 브라우저에서 경매정보를 확인합니다.</p></article><article><span>ANDROID</span><h3>안드로이드 앱</h3><p>안드로이드 스마트폰에서 마이옥션 전용 앱으로 물건을 검색하고 정보를 열람합니다.</p></article><article><span>iOS</span><h3>아이폰 앱</h3><p>아이폰에서도 마이옥션 전용 앱을 통해 경매정보를 이용할 수 있습니다.</p></article></div></div></div></section>

      <section className="svc-section" id="expertise"><div className="svc-shell"><div className="svc-heading"><div><p className="svc-eyebrow">04 · EXPERTISE</p><h2>정보의 이해를 돕는,<br /><em>분석과 전문 자문.</em></h2></div><p>사건자료의 검토부터 특수물건의 법률 자문까지.<br />경매를 이해하는 데 필요한 전문 정보를 제공합니다.</p></div><div className="svc-expertise">{expertise.map(item => <article key={item.label}><div><span>{item.label}</span><h3>{item.title}</h3></div><p>{item.text}</p></article>)}</div></div></section>

    </main>
    <footer className="svc-footer"><div className="svc-shell"><p className="svc-eyebrow">MY AUCTION</p><h2>경매를 알아가는 모든 순간에.</h2><div className="svc-channel-links"><a href={content.channels.site} target="_blank" rel="noopener noreferrer"><img src="/brand/channel-myauction.png" alt="" />마이옥션 홈페이지<ArrowUpRight size={17} /></a><a href={content.channels.youtube} target="_blank" rel="noopener noreferrer"><img src="/brand/channel-youtube.png" alt="" />유튜브<ArrowUpRight size={17} /></a><a href={content.channels.instagram} target="_blank" rel="noopener noreferrer"><img src="/brand/channel-instagram.jpg" alt="" />인스타그램<ArrowUpRight size={17} /></a></div><Link className="svc-company-link" to="/my-auction">마이옥션 회사소개 <ArrowUpRight size={17} /></Link><div className="svc-footer-details"><p>{content.company.name} · 대표자 {content.company.ceo}</p><p>사업자등록번호 {content.company.registration} · 부동산등록번호 {content.company.realtyRegistration}</p><p>대표번호 <a href={`tel:${content.company.phone}`}>{content.company.phone}</a> · <a href={`mailto:${content.company.email}`}>{content.company.email}</a></p><p>© MY AUCTION. ALL RIGHTS RESERVED.</p></div></div></footer>
  </div>;
}
