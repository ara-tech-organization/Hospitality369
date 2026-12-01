/**
 * Dashboard overview – a management briefing:
 * a glanceable strip of key numbers, the hiring funnel with
 * conversion between stages, what needs attention, applications vs hires by month, where candidates
 * come from, role performance and the latest applications.
 */
import { useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import {
  ArrowRight, RefreshCw, Inbox, Users, Briefcase, MessageSquareText, FileSpreadsheet,
  CheckCircle2, ChevronRight, Clock, Hourglass, Gift, Award, Timer, FileText,
} from 'lucide-react';
import { useApi } from '../../hooks/useApi';
import { useAuth } from '../../context/AuthContext';
import { Alert, EmptyState, StatusBadge, Skeleton } from '../../components/ui/Feedback';
import { PERMISSIONS as P, STATUS_MAP } from '../../lib/constants';
import { formatNumber, formatINR, timeAgo, initials, cx } from '../../lib/format';
import { useLiveRefresh } from '../../context/RealtimeContext';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PIPE = ['new', 'reviewing', 'shortlisted', 'interview', 'offered', 'hired'];
const INDUSTRY = {
  hotel: { label: 'Hotels', color: '#0b57d0' },
  restaurant: { label: 'Restaurants', color: '#e8730f' },
  bar: { label: 'Bars', color: '#8430ce' },
  banquet: { label: 'Banquets', color: '#137333' },
  other: { label: 'Other roles', color: '#9aa0a6' },
};


function greeting() {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
}

function Panel({ title, subtitle, action, children, className }) {
  return (
    <section className={cx('rounded-3xl border border-[#e3e6ea] bg-white', className)}>
      {(title || action) && (
        <header className="flex items-start justify-between gap-3 px-6 pb-2 pt-5">
          <div>
            <h2 className="text-[16px] font-medium text-[#1f1f1f]">{title}</h2>
            {subtitle && <p className="mt-0.5 text-[13px] text-[#5f6368]">{subtitle}</p>}
          </div>
          {action}
        </header>
      )}
      {children}
    </section>
  );
}




function ChartTip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl bg-[#303134] px-3 py-2 text-white shadow-lg">
      <p className="text-[11px] text-[#bdc1c6]">{label}</p>
      {payload.map((p) => <p key={p.dataKey} className="text-sm"><span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: p.color }} />{p.value} {p.name.toLowerCase()}</p>)}
    </div>
  );
}

export default function Overview() {
  const { user, can } = useAuth();
  const navigate = useNavigate();
  const { data, loading, error, reload } = useApi('/dashboard/overview');
  useLiveRefresh(['applications', 'enquiries', 'roles'], reload);
  const s = data?.stats;
  const m = data?.management;
  const byStatus = useMemo(() => Object.fromEntries((data?.byStatus || []).map((x) => [x.status, x.count])), [data]);
  const monthName = m ? MONTH_NAMES[m.month.month - 1] : '';

  // funnel: how many applications reached each stage (rejected are counted only at "Applied")
  const funnel = useMemo(() => {
    if (!s) return [];
    return PIPE.map((st, i) => ({
      status: st,
      label: i === 0 ? 'Applied' : STATUS_MAP[st].label,
      reached: i === 0 ? s.total : PIPE.slice(i).reduce((sum, x) => sum + (byStatus[x] || 0), 0),
      now: byStatus[st] || 0,
    }));
  }, [s, byStatus]);

  const attention = [
    can(P.CANDIDATES_VIEW) && m?.stale.count > 0 && { n: m.stale.count, label: `new applications waiting over ${m.stale.days} days`, hint: m.stale.oldest ? `Oldest: ${timeAgo(m.stale.oldest)}` : '', to: '/admin/candidates?status=new', icon: Hourglass, tone: 'bg-[#fce8e6] text-[#c5221f]' },
    can(P.CANDIDATES_VIEW) && (byStatus.new || 0) > 0 && { n: byStatus.new, label: 'new applications to review', to: '/admin/candidates?status=new', icon: Users, tone: 'bg-[#fef7e0] text-[#b06000]' },
    can(P.CANDIDATES_VIEW) && (byStatus.offered || 0) > 0 && { n: byStatus.offered, label: 'offers waiting for an answer', to: '/admin/candidates?status=offered', icon: Award, tone: 'bg-[#e6f4ea] text-[#137333]' },
    can(P.CANDIDATES_VIEW) && (byStatus.interview || 0) > 0 && { n: byStatus.interview, label: 'candidates at interview', to: '/admin/candidates?status=interview', icon: Briefcase, tone: 'bg-[#e8f0fe] text-[#1967d2]' },
    can(P.ENQUIRIES_VIEW) && s?.newEnquiries > 0 && { n: s.newEnquiries, label: 'new enquiries & messages', to: '/admin/enquiries', icon: MessageSquareText, tone: 'bg-[#f3e8fd] text-[#8430ce]' },
    can(P.ROLES_MANAGE) && m?.idleRoles.count > 0 && { n: m.idleRoles.count, label: 'live roles with no applicants in 30 days', hint: m.idleRoles.titles.join(', '), to: '/admin/roles', icon: Clock, tone: 'bg-[#f1f3f4] text-[#444746]' },
  ].filter(Boolean);

  const chartData = (m?.months || []).map((x) => ({ name: `${MONTHS[x.month - 1]} ${String(x.year).slice(2)}`, Applications: x.applications, Hires: x.hires }));
  const industryTotal = (m?.byIndustry || []).reduce((a, b) => a + b.count, 0);
  const RefBox = can(P.REFERRALS_MANAGE) ? Link : 'div';
  const maxRole = Math.max(1, ...(data?.byRole || []).map((x) => x.count));

  // first days of a month: compare with last month's total instead of a meaningless "%"
  const early = new Date().getDate() <= 3;
  const prev = m?.months[4];
  const prevShort = prev ? MONTHS[prev.month - 1] : '';
  const trendTag = (change, prevValue) => {
    if (!m) return null;
    if (early) return { text: `${prevShort} ${formatNumber(prevValue)}`, tone: 'bg-[#f1f3f4] text-[#444746]' };
    if (change === null || change === undefined) return null;
    return { text: `${change > 0 ? '▲' : change < 0 ? '▼' : '•'} ${Math.abs(change)}%`, tone: change > 0 ? 'bg-[#e6f4ea] text-[#137333]' : change < 0 ? 'bg-[#fce8e6] text-[#c5221f]' : 'bg-[#f1f3f4] text-[#444746]' };
  };
  const inProgress = ['reviewing', 'shortlisted', 'interview', 'offered'].reduce((a, k) => a + (byStatus[k] || 0), 0);
  const tiles = [
    { label: `Applications · ${monthName.slice(0, 3)}`, value: m && formatNumber(m.applications.thisMonth), tag: trendTag(m?.applications.change, prev?.applications), icon: FileText, color: '#0b57d0', to: can(P.CANDIDATES_VIEW) && '/admin/candidates' },
    { label: `Hires · ${monthName.slice(0, 3)}`, value: m && formatNumber(m.hires.thisMonth), tag: trendTag(m?.hires.change, prev?.hires), icon: Award, color: '#137333', to: can(P.CANDIDATES_VIEW) && '/admin/candidates?status=hired' },
    { label: 'To review', value: s && formatNumber(byStatus.new || 0), tag: m?.stale.count ? { text: `${m.stale.count} late`, tone: 'bg-[#fce8e6] text-[#c5221f]' } : null, icon: Hourglass, color: '#b06000', to: can(P.CANDIDATES_VIEW) && '/admin/candidates?status=new' },
    { label: 'In progress', value: s && formatNumber(inProgress), icon: Briefcase, color: '#8430ce', to: can(P.CANDIDATES_VIEW) && '/admin/candidates' },
    { label: 'Time to hire', value: m && (m.timeToHire ? (m.timeToHire.days < 1 ? '<1 d' : `${m.timeToHire.days} d`) : '–'), tag: m ? { text: `${m.hireRate}% hired`, tone: 'bg-[#f1f3f4] text-[#444746]' } : null, icon: Timer, color: '#e8730f' },
    { label: 'Enquiries', value: s && formatNumber(s.newEnquiries), tag: s?.newEnquiries ? { text: 'new', tone: 'bg-[#e8f0fe] text-[#1967d2]' } : null, icon: MessageSquareText, color: '#1967d2', to: can(P.ENQUIRIES_VIEW) && '/admin/enquiries' },
  ];
  const actions = [
    can(P.CANDIDATES_VIEW) && ['/admin/candidates', Users, 'Candidates'],
    can(P.ROLES_MANAGE) && ['/admin/roles?new=1', Briefcase, 'Add role'],
    can(P.CANDIDATES_EXPORT) && ['/admin/candidates', FileSpreadsheet, 'Export'],
    can(P.REFERRALS_MANAGE) && ['/admin/referrals', Gift, 'Referrals'],
  ].filter(Boolean);

  return (
    <div className="space-y-5">
      {/* ================= header + key numbers (glance, don't read) ================= */}
      <section className="rounded-[24px] border border-[#e3e6ea] bg-gradient-to-br from-white via-white to-[#fef4ea] p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-baseline gap-3">
            <h1 className="text-[22px] font-normal text-[#1f1f1f]">{greeting()}, {user.name.split(' ')[0]}</h1>
            <span className="text-[13px] text-[#5f6368]">{new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {actions.map(([to, Icon, label], i) => (
              <Link key={label} to={to} className={cx('inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium transition', i === 0 ? 'bg-navy-950 text-white hover:bg-navy-800' : 'border border-[#dadce0] bg-white text-[#1f1f1f] hover:bg-[#f1f3f4]')}>
                <Icon className={cx('h-3.5 w-3.5', i !== 0 && 'text-brand-600')} aria-hidden />{label}
              </Link>
            ))}
            <button type="button" onClick={reload} disabled={loading} className="flex h-8 w-8 items-center justify-center rounded-full text-[#5f6368] hover:bg-[#f1f3f4]" aria-label="Refresh" title="Refresh">
              <RefreshCw className={cx('h-4 w-4', loading && data && 'animate-spin')} aria-hidden />
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 xl:grid-cols-6">
          {tiles.map(({ label, value, tag, icon: Icon, color, to }) => {
            const Tag = to ? Link : 'div';
            return (
              <Tag key={label} {...(to ? { to } : {})} className={cx('rounded-2xl bg-white p-4 ring-1 ring-[#e3e6ea] transition', to && 'hover:shadow-[0_1px_3px_rgba(60,64,67,.3),0_4px_8px_3px_rgba(60,64,67,.15)]')}>
                <p className="flex items-center gap-1.5 text-[12px] font-medium text-[#5f6368]"><Icon className="h-4 w-4" style={{ color }} aria-hidden />{label}</p>
                {value === undefined || value === null || value === false ? <Skeleton className="mt-2 h-8 w-12" /> : <p className="mt-2 whitespace-nowrap text-[30px] font-normal leading-none tabular-nums text-[#1f1f1f]">{value}</p>}
                <p className="mt-2 h-5">{tag && <span className={cx('whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold', tag.tone)}>{tag.text}</span>}</p>
              </Tag>
            );
          })}
        </div>
      </section>

      {error && <Alert>{error}</Alert>}

      {/* ================= funnel + attention ================= */}
      <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
        <Panel title="Hiring funnel" subtitle="How many applications reached each stage – and how many moved on">
          <div className="px-6 pb-6 pt-3">
            {!s ? <Skeleton className="h-64" /> : !s.total ? <EmptyState icon={Inbox} title="No applications yet" /> : (
              <ol className="space-y-1.5">
                {funnel.map((f, i) => {
                  const width = Math.max(4, (f.reached / Math.max(1, funnel[0].reached)) * 100);
                  const next = funnel[i + 1];
                  const conv = next && f.reached ? Math.round((next.reached / f.reached) * 100) : null;
                  return (
                    <li key={f.status}>
                      <button type="button" onClick={() => can(P.CANDIDATES_VIEW) && navigate(`/admin/candidates?status=${f.status}`)}
                        className="group grid w-full grid-cols-[92px_1fr_64px] items-center gap-3 text-left" title={`${f.now} currently ${STATUS_MAP[f.status].label.toLowerCase()}`}>
                        <span className="text-[13px] text-[#444746] group-hover:text-[#1f1f1f]">{f.label}</span>
                        <span className="flex h-9 items-center">
                          <span className={cx('flex h-full items-center rounded-xl px-3 text-[12px] font-medium text-white transition-all duration-700 group-hover:brightness-110', f.status === 'hired' ? 'bg-gradient-to-r from-[#1e8e3e] to-[#137333]' : 'bg-gradient-to-r from-navy-800 to-navy-950')}
                            style={{ width: `${width}%`, opacity: 1 - i * 0.08 }}>
                            {width > 18 && <span className="truncate">{f.now} now</span>}
                          </span>
                        </span>
                        <span className="text-right text-[15px] font-medium tabular-nums text-[#1f1f1f]">{formatNumber(f.reached)}</span>
                      </button>
                      {conv !== null && (
                        <p className="ml-[104px] flex items-center gap-1.5 py-0.5 text-[11px] text-[#5f6368]"><ArrowRight className="h-3 w-3 rotate-90" aria-hidden />{conv}% moved on to {next.label.toLowerCase()}</p>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
            {s && byStatus.rejected > 0 && <p className="mt-4 rounded-xl bg-[#f8fafd] px-4 py-2.5 text-[12px] text-[#5f6368]"><b className="font-medium text-[#1f1f1f]">{byStatus.rejected}</b> applications were not taken forward (rejected).</p>}
          </div>
        </Panel>

        <Panel title="Needs your attention" subtitle={s && !attention.length ? 'You’re all caught up' : 'Act on these first'}>
          {!s ? (
            <div className="space-y-3 p-5">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : !attention.length ? (
            <div className="flex flex-col items-center px-5 pb-8 pt-6 text-center">
              <CheckCircle2 className="h-12 w-12 text-[#1e8e3e]" aria-hidden />
              <p className="mt-3 font-medium text-[#1f1f1f]">All clear</p>
              <p className="text-sm text-[#444746]">Nothing needs action right now.</p>
            </div>
          ) : (
            <ul className="px-2 pb-3">
              {attention.map(({ n, label, hint, to, icon: Icon, tone }) => (
                <li key={label}>
                  <button type="button" onClick={() => navigate(to)} className="group flex w-full items-center gap-3 rounded-2xl px-3 py-3 text-left transition hover:bg-[#f1f3f4]">
                    <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-full', tone)}><Icon className="h-5 w-5" aria-hidden /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] text-[#1f1f1f]"><span className="text-[20px] font-medium tabular-nums">{formatNumber(n)}</span> {label}</span>
                      {hint && <span className="block truncate text-[12px] text-[#5f6368]">{hint}</span>}
                    </span>
                    <ChevronRight className="h-5 w-5 shrink-0 text-[#5f6368] transition group-hover:translate-x-0.5" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* ================= trend + sources ================= */}
      <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
        <Panel title="Applications vs hires" subtitle="Last 6 months">
          <div className="h-72 px-3 pb-4 pt-2" role="img" aria-label={`Bar chart of applications and hires per month: ${chartData.map((c) => `${c.name} ${c.Applications} applications, ${c.Hires} hires`).join('; ')}`}>
            {m ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chartData} margin={{ top: 10, right: 12, left: -18, bottom: 0 }} barGap={4}>
                  <CartesianGrid stroke="#eceef1" vertical={false} />
                  <XAxis dataKey="name" tick={{ fill: '#5f6368', fontSize: 12 }} axisLine={false} tickLine={false} />
                  <YAxis allowDecimals={false} tick={{ fill: '#5f6368', fontSize: 11 }} axisLine={false} tickLine={false} />
                  <Tooltip content={<ChartTip />} cursor={{ fill: '#f1f3f4' }} />
                  <Bar dataKey="Applications" fill="#1f2a5c" radius={[6, 6, 0, 0]} maxBarSize={34} isAnimationActive={false} />
                  <Bar dataKey="Hires" fill="#e8730f" radius={[6, 6, 0, 0]} maxBarSize={34} isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            ) : <Skeleton className="h-full w-full" />}
          </div>
          <div className="flex gap-5 px-6 pb-5 text-[12px] text-[#444746]">
            <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm bg-[#1f2a5c]" />Applications</span>
            <span className="flex items-center gap-2"><span className="h-2.5 w-2.5 rounded-sm bg-[#e8730f]" />Hires</span>
          </div>
        </Panel>

        <Panel title="Where candidates come from" subtitle="Industries · last 90 days">
          <div className="space-y-6 px-6 pb-6 pt-3">
            {!m ? <Skeleton className="h-40" /> : industryTotal ? (
              <>
                <div className="flex h-4 overflow-hidden rounded-full" role="img" aria-label={m.byIndustry.map((x) => `${INDUSTRY[x.industry]?.label || x.industry} ${x.count}`).join(', ')}>
                  {m.byIndustry.map((x) => <span key={x.industry} style={{ width: `${(x.count / industryTotal) * 100}%`, background: (INDUSTRY[x.industry] || INDUSTRY.other).color }} />)}
                </div>
                <ul className="space-y-2.5">
                  {m.byIndustry.map((x) => {
                    const meta = INDUSTRY[x.industry] || INDUSTRY.other;
                    return (
                      <li key={x.industry} className="flex items-center justify-between text-[13px]">
                        <span className="flex items-center gap-2 text-[#444746]"><span className="h-2.5 w-2.5 rounded-full" style={{ background: meta.color }} />{meta.label}</span>
                        <span className="tabular-nums text-[#1f1f1f]"><b className="font-medium">{x.count}</b> <span className="text-[#5f6368]">· {Math.round((x.count / industryTotal) * 100)}%</span></span>
                      </li>
                    );
                  })}
                </ul>
              </>
            ) : <p className="text-sm text-[#5f6368]">No applications in the last 90 days.</p>}

            {m && (
              <RefBox {...(can(P.REFERRALS_MANAGE) ? { to: '/admin/referrals' } : {})} className="block rounded-2xl bg-[#fef4ea] p-4 transition hover:bg-[#fdebd8]">
                <p className="flex items-center gap-2 text-[13px] font-medium text-[#8a4a0b]"><Gift className="h-4 w-4" aria-hidden /> Refer &amp; Earn · {monthName}</p>
                <p className="mt-1 text-[13px] text-[#444746]"><b className="text-[18px] font-medium text-[#1f1f1f]">{m.referrals.thisMonth}</b> referred resumes – <b className="font-medium text-[#1f1f1f]">{m.referrals.share}%</b> of this month&apos;s applications</p>
                {m.referrals.commissionThisMonth !== null && <p className="mt-0.5 text-[12px] text-[#5f6368]">Commission entered: <b className="font-medium text-[#137333]">{formatINR(m.referrals.commissionThisMonth)}</b></p>}
              </RefBox>
            )}
          </div>
        </Panel>
      </div>

      {/* ================= roles + recent ================= */}
      <div className="grid gap-5 xl:grid-cols-2">
        <Panel title="Role performance" subtitle="Most applied-for roles and how many were hired"
          action={can(P.ROLES_MANAGE) && <Link to="/admin/roles" className="rounded-full px-3 py-1.5 text-sm font-medium text-brand-700 hover:bg-brand-50">Manage roles</Link>}>
          {data && !data.byRole.length ? <EmptyState icon={Inbox} title="No applications yet" /> : (
            <table className="w-full text-[13px]">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-wider text-[#5f6368]">
                  <th className="px-6 pb-2 pt-1 font-medium">Role</th><th className="pb-2 pt-1 font-medium">Applications</th><th className="pb-2 pt-1 text-right font-medium">Hired</th><th className="px-6 pb-2 pt-1 text-right font-medium">Rate</th>
                </tr>
              </thead>
              <tbody>
                {(data?.byRole || []).map((r) => (
                  <tr key={r.roleId || r.title} className="border-t border-[#f1f3f4]">
                    <td className="max-w-[160px] truncate px-6 py-2.5 text-[#1f1f1f]" title={r.title}>{r.title}</td>
                    <td className="w-[40%] py-2.5">
                      <span className="flex items-center gap-2">
                        <span className="h-2 flex-1 overflow-hidden rounded-full bg-[#eceef1]"><span className="block h-full rounded-full bg-navy-800" style={{ width: `${(r.count / maxRole) * 100}%` }} /></span>
                        <span className="w-7 text-right tabular-nums text-[#1f1f1f]">{r.count}</span>
                      </span>
                    </td>
                    <td className="py-2.5 text-right tabular-nums text-[#137333]">{r.hired || '–'}</td>
                    <td className="px-6 py-2.5 text-right tabular-nums text-[#444746]">{r.count ? `${Math.round((r.hired / r.count) * 100)}%` : '–'}</td>
                  </tr>
                ))}
                {!data && <tr><td colSpan={4} className="px-6 pb-5"><Skeleton className="h-40" /></td></tr>}
              </tbody>
            </table>
          )}
        </Panel>

        {data?.recent ? (
          <Panel title="Latest applications" action={<Link to="/admin/candidates" className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm font-medium text-brand-700 hover:bg-brand-50">View all <ArrowRight className="h-4 w-4" /></Link>}>
            {data.recent.length ? (
              <ul className="px-2 pb-3">
                {data.recent.map((a) => (
                  <li key={a._id}>
                    <Link to={`/admin/candidates?open=${a._id}`} className="flex items-center gap-3 rounded-2xl px-4 py-2.5 transition hover:bg-[#f1f3f4]">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-navy-700 to-navy-950 text-xs font-semibold text-white">{initials(a.fullName)}</span>
                      <span className="min-w-0 flex-1">
                        <span className={cx('block truncate text-[14px] text-[#1f1f1f]', a.status === 'new' ? 'font-semibold' : 'font-medium')}>{a.fullName}</span>
                        <span className="block truncate text-[12px] text-[#5f6368]">{a.position || a.roleTitle}</span>
                      </span>
                      <span className="hidden sm:block"><StatusBadge status={a.status} /></span>
                      <span className="w-14 shrink-0 text-right text-[12px] text-[#5f6368]">{timeAgo(a.createdAt)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <EmptyState icon={Inbox} title="No applications yet" />}
          </Panel>
        ) : (
          <Panel title="Live roles" subtitle={s ? `${s.activeRoles} of ${s.totalRoles} roles are on the website` : ''}>
            <div className="flex flex-wrap gap-2 px-6 pb-6 pt-1">
              {(data?.roles || []).map((r) => <span key={r._id} className="rounded-full border border-[#dadce0] px-3 py-1 text-[13px] text-[#1f1f1f]">{r.title}</span>)}
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
