import { useEffect, type CSSProperties } from 'react';
import { useIntroductionView } from '../hooks/useIntroductionView';
import { Link } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUpRight,
  BookOpen,
  Building2,
  Database,
  ShieldCheck,
} from 'lucide-react';
import brandFilm from '../../../my-auction-landing/myauction-mark.mp4?url';
import './MyAuctionLanding.css';
import './MyAuctionMobile.css';

const branches = [
  { code: 'HEAD OFFICE', name: '의정부 본사', address: '경기도 의정부시 녹양로 41 (가능동) 풍전빌딩 2층', marker: 'uijeongbu' },
  { code: 'SEOUL', name: '강남지사', address: '서울특별시 서초구 서초대로 347 서초크로바타워 6층', marker: 'gangnam' },
  { code: 'DAEJEON', name: '대전지사', address: '대전시 서구 둔산로 123번길 43 PJ빌딩 302호', marker: 'daejeon' },
  { code: 'BUSAN', name: '부산지사', address: '부산시 연제구 법원로32번길 9 고려빌딩 2층', marker: 'busan' },
];

const businessAreas = [
  {
    label: 'INFORMATION',
    title: '경매정보 서비스 ‘마이옥션’',
    text: '전국 법원경매와 공매 정보를 PC, 모바일, 앱에서 무료로 제공합니다. 사건정보부터 등기부, 건축물대장, 실거래가, 인근 낙찰사례, 토지이용계획까지 입찰 판단에 필요한 자료를 한 화면에 모았습니다.',
    points: ['회원 누구나 무료 열람', 'PC · 모바일 웹 · Android · iOS 앱', '카카오톡 · 네이버톡 상담'],
    icon: Database,
  },
  {
    label: 'CONSULTING',
    title: '경매 컨설팅',
    text: '주거용·수익형 부동산부터 공장까지, 사건자료와 현장을 함께 살핍니다. 물건 선정에서 입찰·명도까지의 실무 경험을 쌓아 왔습니다.',
    points: ['권리분석 의뢰', '입찰 대리 · 명도 의뢰', '업무 범위와 수수료는 계약 전 안내'],
    icon: ShieldCheck,
  },
  {
    label: 'NPL · ASSET MANAGEMENT',
    title: '부실채권(NPL) · 자산관리',
    text: '자산관리회사를 통해 부실채권 물건을 검토합니다. 투자 물건 선정부터 채권 매입 협상까지 사업영역을 넓혀 왔습니다.',
    // TODO(확인): 자산관리회사 보유/전속제휴 관계. 확정 전 소유·자본금 문구 미사용.
    points: ['부실채권 물건 검토', '채권 매입 협상', '기업 공장·사옥 관련 채권 검토'],
    icon: Building2,
  },
  {
    label: 'EDUCATION',
    title: '경매 교육 콘텐츠',
    text: '경매 절차와 입찰 방법을 안내하고, 마이옥션TV로 실제 사례와 경매 지식을 쉽게 전합니다.',
    points: ['경매가이드 · 입찰방법 안내', '마이옥션TV', '처음 시작하는 분을 위한 기초 콘텐츠'],
    icon: BookOpen,
  },
];

const timeline = [
  { year: '2004', phase: '시작', title: '현장에서 시작한 경매정보', text: '2월 1일, 경매정보와 컨설팅 사업의 첫걸음을 내디뎠습니다. 현장에서 얻은 경험이 마이옥션의 기반이 되었습니다.' },
  { year: '2011', phase: '법인 설립', title: '지속할 수 있는 기반을 세우다', text: '2월 16일, (주)엘앤씨부동산중개법인을 설립했습니다. 사업 초기의 경험을 이어 조직과 사업의 기반을 다졌습니다.' },
  { year: '성장', phase: '사업과 거점의 확장', title: '더 넓은 지역, 더 다양한 자산', text: '의정부·강남·대전·부산으로 거점을 넓히고, 자산관리회사를 통한 부실채권 사업으로 사업영역을 확장해 왔습니다.' },
  { year: '현재', phase: '디지털 플랫폼', title: '55만 회원과 함께하는 마이옥션', text: 'PC와 모바일 웹, 전용 앱으로 정보를 전합니다. AI 경매검색을 더하며 사람들이 경매정보를 만나는 방식을 넓혀 갑니다.' },
];

const platformDetails = [
  { number: '01', title: '사건과 공적 자료', keywords: '사건 기본정보 · 매각일정 · 등기부등본 · 건축물대장', text: '흩어진 자료를 모아 물건의 현황과 입찰에 필요한 기본 사항을 한곳에서 확인합니다.' },
  { number: '02', title: '가격과 개발 여건', keywords: '실거래가 · 인근낙찰사례 · 토지이용계획 · 개발정보 · 재개발 구역', text: '주변 거래와 낙찰 기록을 비교하고, 지역의 이용 여건과 정비사업 정보를 함께 살핍니다.' },
  { number: '03', title: '권리관계와 분석', keywords: '등기부 검토 · 권리관계 확인 · 전문가 권리분석', text: '사건자료 속 확인할 사항을 짚고, 판단이 어려운 물건은 전문가의 권리분석으로 연결합니다.' },
  { number: '04', title: '검색과 접근성', keywords: 'AI 검색 · PC · 모바일 웹 · iOS · Android', text: '지역과 조건을 문장으로 검색하고, PC와 모바일에서 일상 어디서나 경매정보를 만납니다.' },
];

const companyOverview = [
  ['회사명', '(주)엘앤씨부동산중개법인'],
  ['서비스명', '마이옥션 (www.my-auction.co.kr)'],
  ['대표자', '정민준'],
  ['사업 개시', '2004년 2월 1일 · 모태법인 ㈜태광, ㈜천후'],
  ['법인 설립', '2011년 2월 16일'],
  ['주요 사업', '경매정보 서비스, 경매 컨설팅, 부실채권(NPL) · 자산관리, 부동산 중개'],
  ['사업자등록번호', '127-86-29704'],
  ['부동산 등록번호', '제41150-2023-00040호'],
  ['대표번호', '1544-6542'],
];

const officialChannels = [
  {
    label: 'OFFICIAL WEBSITE',
    title: '마이옥션',
    text: '전국 법원경매 정보와 마이옥션의 주요 소식을 확인할 수 있습니다.',
    href: 'https://www.my-auction.co.kr',
    logo: '/brand/channel-myauction.png',
    logoAlt: '마이옥션',
    logoClass: 'is-myauction',
  },
  {
    label: 'YOUTUBE',
    title: '마이옥션TV',
    text: '경매 현장과 실제 사례, 알아 두면 좋은 경매 지식을 영상으로 전합니다.',
    href: 'https://www.youtube.com/channel/UCsB4-8k5DBRkzC1lk02-aoQ',
    logo: '/brand/channel-youtube.png',
    logoAlt: 'YouTube',
    logoClass: 'is-youtube',
  },
  {
    label: 'INSTAGRAM',
    title: '마이옥션 인스타그램',
    text: '마이옥션의 일상과 새로운 콘텐츠를 소개하는 공식 채널입니다.',
    href: 'https://www.instagram.com/myauction_official/',
    logo: '/brand/channel-instagram.jpg',
    logoAlt: 'Instagram',
    logoClass: 'is-instagram',
  },
];

const heroTypography = [
  { text: '어렵기만 했던 경매,', offset: 0, accentUntil: 0 },
  { text: '누구나 쉽게 할 수 있도록.', offset: 13, accentUntil: 6 },
];

function HeroTypography() {
  return (
    <>
      {heroTypography.map(({ text, offset, accentUntil }) => (
        <span className="myauction-type-line" aria-hidden="true" key={text}>
          {Array.from(text).map((character, index) => (
            <span
              className={`myauction-type-char${index < accentUntil ? ' is-accent' : ''}`}
              key={`${text}-${index}`}
              style={{ '--char-delay': `${160 + ((offset + index) * 52)}ms` } as CSSProperties}
            >
              {character === ' ' ? '\u00a0' : character}
            </span>
          ))}
        </span>
      ))}
    </>
  );
}

function PlatformDevices() {
  return (
    <figure className="myauction-devices" aria-label="마이옥션 PC와 모바일 실제 서비스 화면">
      <div className="myauction-device-pair">
        <div className="myauction-device-pc">
          <a className="myauction-device-capture" href="/my-auction/platform-desktop-live.png" target="_blank" rel="noopener noreferrer" aria-label="마이옥션 PC 실제 화면 크게 보기 (새 탭)">
            <img src="/my-auction/platform-desktop-live.png" width="2880" height="1800" alt="마이옥션 PC 홈페이지의 경매검색과 AI 검색 화면" loading="eager" decoding="async" />
          </a>
          <div className="myauction-device-chin" aria-hidden="true"><span /></div>
          <div className="myauction-device-base" aria-hidden="true" />
        </div>
        <div className="myauction-device-phone">
          <div className="myauction-device-speaker" aria-hidden="true" />
          <a className="myauction-device-capture" href="/my-auction/platform-mobile-live.png" target="_blank" rel="noopener noreferrer" aria-label="마이옥션 모바일 실제 화면 크게 보기 (새 탭)">
            <img src="/my-auction/platform-mobile-live.png" width="780" height="1688" alt="마이옥션 모바일 홈페이지의 AI 경매검색 화면" loading="eager" decoding="async" />
          </a>
          <div className="myauction-device-home" aria-hidden="true" />
        </div>
      </div>
      <figcaption>PC · MOBILE <span>실제 화면 · 클릭하여 확대</span></figcaption>
    </figure>
  );
}

export default function MyAuctionLanding() {
  useIntroductionView('company');

  useEffect(() => {
    const root = document.documentElement;
    const sections = Array.from(document.querySelectorAll<HTMLElement>('.myauction-landing main > section'));
    const footer = document.querySelector<HTMLElement>('.myauction-footer');
    const pages = footer ? [...sections, footer] : sections;
    let lockedUntil = 0;
    let wheelTotal = 0;
    let lastWheel = 0;
    const updatePaging = () => {
      root.classList.toggle('myauction-fullpage', window.innerWidth > 1120);
      wheelTotal = 0;
    };
    const onWheel = (event: WheelEvent) => {
      if (!root.classList.contains('myauction-fullpage') || event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY) || !event.deltaY) return;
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
      root.classList.remove('myauction-fullpage');
    };
  }, []);

  useEffect(() => {
    if (!window.location.hash) return;
    const target = document.getElementById(window.location.hash.slice(1));
    if (!target) return;
    window.requestAnimationFrame(() => target.scrollIntoView({ block: 'start' }));
  }, []);

  return (
    <div className="myauction-landing" id="top">
      <header className="myauction-header">
        <div className="myauction-header-inner">
          <a className="myauction-brand" href="/my-auction" aria-label="마이옥션 회사소개 홈">
            <img src="/brand/myauction-logo-light.png" alt="마이옥션 모두의 부동산경매" />
          </a>
          <nav aria-label="회사소개 페이지 메뉴">
            <a href="#motto">회사소개</a>
            <a href="#network">지사안내</a>
            <a href="#business">사업영역</a>
            <a href="#platform">플랫폼</a>
            <a className="myauction-nav-cta" href="#channels">공식 채널</a>
          </nav>
        </div>
      </header>

      <main>
        <section className="myauction-hero" aria-labelledby="hero-title">
          <div className="myauction-hero-inner">
            <div className="myauction-hero-copy">
              <p className="myauction-eyebrow">(주)엘앤씨부동산중개법인 · 마이옥션</p>
              <h1 id="hero-title" aria-label="어렵기만 했던 경매, 누구나 쉽게 할 수 있도록.">
                <HeroTypography />
              </h1>
              <p className="myauction-hero-description">
                물건 탐색부터 입찰과 명도까지, 경매가 처음인 분도 한곳에서 차근차근 시작할 수 있도록 돕습니다.
              </p>
            </div>
            <div className="myauction-film">
              <span className="myauction-film-badge">15 SEC · BRAND FILM</span>
              <video aria-label="15초 마이옥션 브랜드 필름" autoPlay loop muted playsInline preload="auto" poster="/my-auction/brand-film-poster.png">
                <source src={brandFilm} type="video/mp4" />
                브라우저에서 브랜드 영상을 재생할 수 없습니다.
              </video>
            </div>
          </div>
          <a className="myauction-scroll" href="#motto" aria-label="회사소개 내용으로 이동"><ArrowDown size={20} /><span>SCROLL</span></a>
        </section>

        <section className="myauction-motto myauction-section" id="motto">
          <div className="myauction-shell">
            <p className="myauction-section-label">01 · ABOUT MY AUCTION</p>
            <div className="myauction-heading-grid">
              <h2>경매를 더 가까이,<br /><strong>2004년부터 마이옥션.</strong></h2>
              <div className="myauction-body-copy">
                <p>마이옥션은 2004년 경매 사업을 시작한 뒤 현장과 고객 곁을 지켜 왔습니다. 오랜 시간 쌓아 온 사건정보와 실무 경험을 바탕으로, 처음 경매를 접하는 분도 필요한 내용을 차분히 이해할 수 있도록 안내합니다.</p>
                <p>빠른 판단보다 정확한 설명을, 한 번의 거래보다 오래 이어지는 신뢰를 중요하게 생각합니다. 변하지 않는 이 원칙이 마이옥션의 오늘을 만들었습니다.</p>
              </div>
            </div>
            <div className="myauction-members">
              <div><span>누적 회원</span><strong>55만 명</strong></div>
              <p>마이옥션은 경매정보를 찾는 사람들과 함께 성장해 왔습니다. 전국의 사건정보를 모으고 현장의 경험을 더하며, 더 많은 사람이 경매를 이해할 수 있는 기반을 만들어 갑니다.</p>
            </div>
            <p className="myauction-signature">(주)엘앤씨부동산중개법인 임직원 일동</p>
          </div>
        </section>

        <section className="myauction-network myauction-section" id="network">
          <div className="myauction-shell myauction-network-layout">
            <div className="myauction-network-copy">
              <p className="myauction-section-label">02 · NATIONAL NETWORK</p>
              <h2>가까운 곳에서<br /><strong>더 정확하게 봅니다.</strong></h2>
              <p className="myauction-section-description">서울에서 부산 물건을 살피기는 쉽지 않습니다. 의정부 본사와 강남·대전·부산의 네 거점에서 지역 물건을 더 가까이 살핍니다.</p>
              <div className="myauction-branch-list">
                {branches.map((branch) => (
                  <article key={branch.code}>
                    <span>{branch.code}</span><h3>{branch.name}</h3><p>{branch.address}</p>
                  </article>
                ))}
              </div>
            </div>
            <div className="myauction-map-card" aria-label="대한민국 마이옥션 4개 지사 네트워크">
              <img src="/my-auction/branch-network-korea-mono.png" alt="" />
              {branches.map((branch) => <span className={`myauction-map-label ${branch.marker}`} key={branch.code}>{branch.name}</span>)}
            </div>
          </div>
        </section>

        <section className="myauction-onestop myauction-section" id="onestop">
          <div className="myauction-shell">
            <div className="myauction-section-heading">
              <div><p className="myauction-section-label">03 · OUR APPROACH</p><h2>정보와 현장을 잇는<br />마이옥션의 일.</h2></div>
              <p>경매는 하나의 사건을 여러 관점에서 살피는 일입니다. 마이옥션은 정보와 현장, 입찰과 낙찰 이후의 과정을 연결하며 경험을 쌓아 왔습니다.</p>
            </div>
            <div className="myauction-editorial">
              <p>전국의 경매·공매 자료를 정리하는 일에서 시작합니다. 사건정보와 공시자료를 살피고, 시세와 입지에 관한 현장의 정보를 함께 확인합니다. 문서에 담긴 정보와 실제 현장의 모습을 연결하는 과정입니다.</p>
              <p>입찰을 준비하는 단계부터 낙찰 이후 잔금과 명도에 이르기까지, 각 과정은 서로 이어져 있습니다. 마이옥션은 이 전체 흐름을 이해하는 경험을 바탕으로 경매정보와 컨설팅 사업을 운영하고 있습니다.</p>
              <p className="myauction-process-caption">정보 수집 · 자료 검토 · 현장 확인 · 입찰 · 낙찰 이후</p>
            </div>
          </div>
        </section>

        <section className="myauction-business myauction-section" id="business">
          <div className="myauction-shell">
            <div className="myauction-section-heading">
              <div><p className="myauction-section-label">04 · BUSINESS</p><h2>정보에서 시작해<br /><strong>컨설팅과 채권 투자까지.</strong></h2></div>
              <p>경매정보, 실무 컨설팅, NPL·자산관리, 교육 콘텐츠를 하나의 전문 체계로 운영합니다.</p>
            </div>
            <div className="myauction-business-composition">
              <article className="myauction-information-feature" id="platform">
                <div className="myauction-feature-kicker"><Database size={24} aria-hidden="true" /><span>OUR CORE PLATFORM</span></div>
                <div className="myauction-feature-identity">
                  <div><p className="myauction-feature-category">경매정보 플랫폼</p><h3>마이옥션</h3><p className="myauction-feature-lead">물건을 찾는 순간부터<br />입찰을 이해하는 순간까지.</p></div>
                  <PlatformDevices />
                </div>
                <p className="myauction-feature-description">대한민국 법원경매부터 한국자산관리공사 온비드 공매, 신탁사 공매까지. 마이옥션은 입찰에 필요한 자료에 현장의 경험과 검색 기술을 더해, 누구나 경매를 이해할 수 있는 정보 기반을 만들어 갑니다.</p>
                <div className="myauction-platform-coverage" aria-label="제공 정보 범위"><span>법원경매</span><span>온비드 공매</span><span>신탁사 공매</span></div>
                <div className="myauction-platform-pillars">
                  <div><h4>폭넓은 정보</h4><p>사건자료부터 시세와<br />재개발 구역 정보까지</p></div>
                  <div><h4>이해를 돕는 분석</h4><p>권리관계 확인에서<br />전문가 권리분석까지</p></div>
                  <div><h4>어디서나 접근</h4><p>AI 검색과 함께하는<br />PC·모바일·앱 서비스</p></div>
                </div>
                <div className="myauction-feature-footer"><span>누적 회원 <strong>55만 명</strong></span><span>PC · 모바일 웹 · iOS · Android</span></div>
              </article>
              <div className="myauction-business-areas">
              {businessAreas.slice(1).map(({ label, title, text, icon: Icon }, index) => (
                <article key={label}>
                  <div className="myauction-business-heading"><span className="myauction-business-number">0{index + 1}</span><Icon size={24} aria-hidden="true" /><span>{label}</span></div>
                  <h3>{title}</h3><p>{text}</p>
                </article>
              ))}
              </div>
            </div>
          </div>
        </section>

        <section className="myauction-platform-information myauction-section" id="platform-information">
          <div className="myauction-shell myauction-information-layout">
            <div className="myauction-information-intro">
              <p className="myauction-section-label">05 · PLATFORM INFORMATION</p>
              <h2>좋은 판단은<br /><strong>충분한 정보에서.</strong></h2>
              <p className="myauction-information-summary">물건의 기본을 확인하고,<br />가격과 입지를 비교하고,<br />권리관계를 이해하는 일.</p>
              <p className="myauction-information-note">마이옥션은 입찰을 준비하는 과정에 맞춰<br />필요한 정보를 연결합니다.</p>
            </div>
            <div className="myauction-information-grid">
              {platformDetails.map(({ number, title, keywords, text }) => <article key={number}><div className="myauction-information-title"><span>{number}</span><h3>{title}</h3></div><div><p className="myauction-information-keywords">{keywords}</p><p>{text}</p></div></article>)}
            </div>
          </div>
        </section>

        <section className="myauction-history myauction-section" id="history">
          <div className="myauction-shell">
            <p className="myauction-section-label">06 · HISTORY</p>
            <h2>2004년부터 이어 온<br /><strong>마이옥션의 길.</strong></h2>
            <p className="myauction-history-lead">현장의 경험이 회사의 기반으로, 회사의 성장이 더 많은 사람을 위한 플랫폼으로 이어집니다.</p>
            <ol className="myauction-journey">
              {timeline.map((item, index) => <li key={item.year} className={index === timeline.length - 1 ? 'is-current' : undefined} aria-current={index === timeline.length - 1 ? 'step' : undefined}><span className="myauction-journey-year">{item.year}</span><span className="myauction-journey-node" aria-hidden="true" /><span className="myauction-journey-phase">{item.phase}</span><h3>{item.title}</h3><p>{item.text}</p></li>)}
            </ol>
          </div>
        </section>

        <section className="myauction-overview myauction-section">
          <div className="myauction-shell myauction-overview-layout">
            <div><p className="myauction-section-label">07 · COMPANY OVERVIEW</p><h2>회사 개요</h2></div>
            <dl>{companyOverview.map(([term, detail]) => <div key={term}><dt>{term}</dt><dd>{detail}</dd></div>)}</dl>
          </div>
        </section>

        <section className="myauction-channels myauction-section" id="channels">
          <div className="myauction-shell">
            <p className="myauction-section-label">MY AUCTION CHANNELS</p>
            <h2>마이옥션의 이야기는 <strong>계속됩니다.</strong></h2>
            <div className="myauction-channel-list">
              {officialChannels.map(({ label, title, text, href, logo, logoAlt, logoClass }) => (
                <div key={label}>
                  <div className="myauction-channel-logo">
                    {href ? <a href={href} target="_blank" rel="noreferrer" aria-label={`${title} 바로가기`}><img className={logoClass} src={logo} alt={logoAlt} /></a> : <img className={logoClass} src={logo} alt={logoAlt} />}
                  </div>
                  <span>{label}</span>
                  {href ? <a href={href} target="_blank" rel="noreferrer">{title}<ArrowUpRight size={18} aria-hidden="true" /></a> : <strong>{title}</strong>}
                  <p>{text}</p>
                </div>
              ))}
            </div>
            <div className="myauction-services-link"><Link to="/my-auction/services">서비스 소개 바로가기 <ArrowUpRight size={20} aria-hidden="true" /></Link></div>
          </div>
        </section>
      </main>

      <footer className="myauction-footer">
        <div className="myauction-shell"><img src="/brand/myauction-logo-light.png" alt="마이옥션" /><p>© MY AUCTION. ALL RIGHTS RESERVED.</p><a href="#top">맨 위로</a></div>
      </footer>
    </div>
  );
}
