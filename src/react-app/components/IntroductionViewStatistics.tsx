import { useEffect, useState } from 'react';
import { LineChart, Line, XAxis, YAxis, Tooltip, CartesianGrid, ResponsiveContainer, Legend } from 'recharts';
import { INTRODUCTION_PAGES, kstViewDate, validViewRange, type IntroductionViewReport } from '../../shared/introduction-views';
import { api } from '../api';
import './IntroductionViewStatistics.css';

export default function IntroductionViewStatistics() {
  const [from, setFrom] = useState(() => kstViewDate(Date.now() - 29 * 86400000));
  const [to, setTo] = useState(() => kstViewDate());
  const [report, setReport] = useState<IntroductionViewReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    let active = true;
    setReport(null); setError('');
    if (!validViewRange(from, to)) { setError('시작일과 종료일을 확인해 주세요. 최대 366일까지 조회할 수 있습니다.'); setLoading(false); return; }
    setLoading(true);
    api.introductionViews.report(from, to).then(data => { if (active) setReport(data); }).catch(e => { if (active) setError(e.message || '조회수를 불러오지 못했습니다.'); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [from, to, refresh]);
  const rows: { date: string; company: number; services: number }[] = [];
  if (report) {
    const counts = new Map(report.daily.map(r => [`${r.view_date}:${r.page}`, Number(r.views)]));
    for (let day = Date.parse(report.from); day <= Date.parse(report.to); day += 86400000) {
      const date = new Date(day).toISOString().slice(0, 10);
      rows.push({ date, company: counts.get(`${date}:company`) || 0, services: counts.get(`${date}:services`) || 0 });
    }
  }
  return <section className="intro-view-stats">
    <h3>소개 페이지 조회수</h3>
    <p>회사소개와 서비스 소개 페이지의 조회 현황입니다. 한국 시간 기준이며, 새로고침·재방문은 각각 집계합니다. 방문자 수와는 다릅니다.</p>
    <div className="intro-view-filters">
      <label>시작일<input type="date" value={from} onChange={e => setFrom(e.target.value)} /></label>
      <label>종료일<input type="date" value={to} onChange={e => setTo(e.target.value)} /></label>
      <button className="btn" onClick={() => { setFrom(kstViewDate(Date.now() - 29 * 86400000)); setTo(kstViewDate()); }}>최근 30일</button>
      <button className="btn btn-primary" onClick={() => setRefresh(n => n + 1)} disabled={loading}>새로고침</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {loading && <p role="status">조회수를 불러오는 중입니다...</p>}
    {report && <>
      <div className="intro-view-cards">{(Object.keys(INTRODUCTION_PAGES) as (keyof typeof INTRODUCTION_PAGES)[]).map(page => <article key={page}>
        <h4>{INTRODUCTION_PAGES[page]}</h4><strong>{rows.reduce((n, r) => n + r[page], 0).toLocaleString()}<small>회</small></strong>
        <p>선택 기간 조회수</p><span>누적 {(Number(report.totals.find(r => r.page === page)?.views) || 0).toLocaleString()}회</span>
      </article>)}</div>
      <p>{report.firstDate ? `최초 집계일 ${report.firstDate} · 집계 도입 이전의 조회수는 포함되지 않습니다.` : '아직 기록된 조회수가 없습니다. 배포 후 페이지가 열리면 집계를 시작합니다.'}</p>
      <div className="intro-view-chart"><ResponsiveContainer width="100%" height="100%"><LineChart data={rows} margin={{ top: 12, right: 20, left: 0, bottom: 8 }}><CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="date" tickFormatter={v => v.slice(5)} minTickGap={30} /><YAxis allowDecimals={false} /><Tooltip /><Legend /><Line dataKey="company" name="회사소개" stroke="#0E61A7" strokeWidth={2} dot={false} /><Line dataKey="services" name="서비스 소개" stroke="#EE7823" strokeWidth={2} dot={false} /></LineChart></ResponsiveContainer></div>
      <div className="intro-view-table"><table><caption>일별 페이지 조회수</caption><thead><tr><th>날짜</th><th>회사소개</th><th>서비스 소개</th><th>합계</th></tr></thead><tbody>{[...rows].reverse().map(r => <tr key={r.date}><th scope="row">{r.date}</th><td>{r.company.toLocaleString()}</td><td>{r.services.toLocaleString()}</td><td>{(r.company + r.services).toLocaleString()}</td></tr>)}</tbody></table></div>
    </>}
  </section>;
}
