import { useEffect, useState } from 'react';
import {
  Gift, Users, Search, Ban, RotateCcw, XCircle, ArrowUp, ArrowDown, ArrowUpDown,
  Calculator, PencilLine, Trash2, UserRound, CalendarDays,
} from 'lucide-react';
import { useApi, useDebounced } from '../../hooks/useApi';
import { useToast } from '../../context/ToastContext';
import api, { errorMessage, fieldErrors } from '../../lib/api';
import { REJECTION_REASONS, STATUSES, STATUS_MAP } from '../../lib/constants';
import { formatDate, formatINR, formatNumber, initials, cx } from '../../lib/format';
import { Pagination } from '../../components/ui/Data';
import { Input, Select } from '../../components/ui/Form';
import { Alert, Badge, EmptyState, Skeleton, StatusBadge } from '../../components/ui/Feedback';
import { Modal, Drawer, ConfirmDialog } from '../../components/ui/Overlay';
import Button from '../../components/ui/Button';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const pctText = (p) => `${formatNumber(p)}%`;
/** '75,000' / '₹ 75000' → 75000; '' → '' */
const num = (v) => { const t = String(v ?? '').replace(/[,\s₹%]/g, ''); return t === '' ? '' : Number(t); };
const stageLabel = (s) => (s === 'all' ? 'All stages' : STATUS_MAP[s]?.label || s);

/* ------------------------------- commission pop-up ------------------------------- */

function CommissionModal({ referrer, year, month, stage, count, entry, onClose, onSaved }) {
  const toast = useToast();
  const [total, setTotal] = useState(entry ? String(entry.totalAmount) : '');
  const [pct, setPct] = useState(entry ? String(entry.percent) : '');
  const [note, setNote] = useState(entry?.note || '');
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);
  const t = num(total);
  const p = num(pct);
  const ready = t !== '' && !Number.isNaN(t) && p !== '' && !Number.isNaN(p);
  const commission = ready ? Math.round(t * p) / 100 : 0;

  const save = async (e) => {
    e.preventDefault();
    const errs = {};
    if (!(t > 0)) errs.totalAmount = 'Enter the total amount';
    if (p === '' || Number.isNaN(p) || p < 0 || p > 100) errs.percent = 'Enter a % from 0 to 100';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setSaving(true);
    try {
      await api.put(`/referrals/referrers/${referrer._id}/commission`, { year, month, stage, totalAmount: t, percent: p, note });
      toast.success(`${formatINR(commission)} commission saved for ${referrer.name}`);
      onSaved();
      onClose();
    } catch (err) {
      setErrors(fieldErrors(err));
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={entry ? 'Edit commission' : 'Calculate commission'}
      footer={<><Button variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" form="commission-form" loading={saving}>Save commission</Button></>}
    >
      <form id="commission-form" onSubmit={save} noValidate className="space-y-4">
        <div className="grid grid-cols-3 gap-2 rounded-2xl bg-[#f8fafd] p-3 text-center ring-1 ring-[#e3e6ea]">
          <div><p className="text-[11px] text-navy-500">Referrer</p><p className="truncate text-sm font-medium text-navy-950">{referrer.name}</p></div>
          <div><p className="text-[11px] text-navy-500">Month</p><p className="text-sm font-medium text-navy-950">{MONTHS[month - 1]} {year}</p></div>
          <div><p className="text-[11px] text-navy-500">{stageLabel(stage)}</p><p className="text-sm font-medium text-navy-950">{count} {count === 1 ? 'resume' : 'resumes'}</p></div>
        </div>
        <div className="grid grid-cols-[1fr_130px] gap-3">
          <Input label="Total amount (₹)" required inputMode="decimal" autoComplete="off" data-autofocus value={total} onChange={(e) => { setTotal(e.target.value); setErrors((x) => ({ ...x, totalAmount: undefined })); }} error={errors.totalAmount} placeholder="e.g. 1,00,000" />
          <Input label="Commission (%)" required inputMode="decimal" autoComplete="off" value={pct} onChange={(e) => { setPct(e.target.value); setErrors((x) => ({ ...x, percent: undefined })); }} error={errors.percent} placeholder="e.g. 10" />
        </div>
        <div className="rounded-2xl bg-navy-950 p-5 text-white">
          <p className="text-xs text-navy-300">Calculation</p>
          <p className="mt-1 text-sm text-navy-100 tabular-nums">{ready ? formatINR(t) : '₹ total'} × {ready ? pctText(p) : '%'} =</p>
          <p className="font-display text-3xl font-semibold tabular-nums text-brand-300">{formatINR(commission)}</p>
          <p className="mt-1 text-xs text-navy-300">Commission for {referrer.name}</p>
        </div>
        <Input label="Note · optional" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} placeholder="e.g. Placement fee from Hotel Lotus" />
      </form>
    </Modal>
  );
}

/* ------------------------------- referrer detail (right side) ------------------------------- */

const SORTS = [['newest', 'Newest first'], ['oldest', 'Oldest first'], ['name', 'Candidate name A–Z']];

/** Group resumes under month headings (keeps the current order) */
function byMonth(list) {
  const groups = [];
  for (const x of list) {
    const d = new Date(x.createdAt);
    const key = `${d.getFullYear()}-${d.getMonth()}`;
    let g = groups[groups.length - 1];
    if (!g || g.key !== key) { g = { key, label: `${MONTH_NAMES[d.getMonth()]} ${d.getFullYear()}`, items: [] }; groups.push(g); }
    g.items.push(x);
  }
  return groups;
}

function ReferrerDetail({ id, year, month, setMonth, stage, setStage, tick, onChanged, onOpen, onBlock }) {
  const toast = useToast();
  const [sort, setSort] = useState('newest');
  const { data, loading, error, reload } = useApi(`/referrals/referrers/${id}/resumes`, { year, month, stage, sort });
  useEffect(() => { if (tick) reload({ silent: true }); }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const [calc, setCalc] = useState(false);
  const [removing, setRemoving] = useState(false);
  const r = data?.referrer?._id === id ? data.referrer : null;

  if (error) return <Alert className="m-4">{error}</Alert>;
  if (!r) return <div className="space-y-3 p-5"><Skeleton className="h-14" /><Skeleton className="h-10" /><Skeleton className="h-40" /></div>;

  const entry = data.entry;
  const counts = data.stageCounts;
  const period = month ? `${MONTH_NAMES[month - 1]} ${year}` : `${year}`;
  const yearCount = data.monthCounts.reduce((a, b) => a + b, 0);
  const groups = sort === 'name' ? [{ key: 'all', label: null, items: data.resumes }] : byMonth(data.resumes);

  const remove = async () => {
    setRemoving(true);
    try {
      await api.delete(`/referrals/referrers/${id}/commission`, { params: { year, month } });
      toast.success('Commission removed');
      reload({ silent: true });
      onChanged();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRemoving(false);
    }
  };

  return (
    <div className={cx('min-w-0', loading && 'opacity-70 transition-opacity')}>
      {/* who */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-brand-400 to-brand-600 text-sm font-semibold text-white">{initials(r.name)}</span>
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-[18px] font-medium text-navy-950">{r.name}{!r.active && <Badge tone="red">Suspended</Badge>}</p>
            <p className="truncate text-xs text-navy-500"><span className="font-mono">{r.code}</span>{r.mobile ? ` · ${r.mobile}` : ''} · {r.email}</p>
          </div>
        </div>
        <Button variant="outline" size="sm" icon={UserRound} onClick={() => onOpen(id)}>Month-by-month</Button>
      </div>

      {/* aligned filters */}
      <div className="grid gap-3 border-y border-[#e3e6ea] bg-[#f8fafd] px-5 py-4 sm:grid-cols-3">
        <Select label="Month" size="sm" value={String(month)} onChange={(e) => setMonth(Number(e.target.value))}>
          <option value="0">{`All of ${year} (${yearCount})`}</option>
          {MONTH_NAMES.map((n, i) => <option key={n} value={String(i + 1)}>{`${n} (${data.monthCounts[i]})`}</option>)}
        </Select>
        <Select label="Interview stage" size="sm" value={stage} onChange={(e) => setStage(e.target.value)}>
          <option value="all">{`All stages (${counts.all || 0})`}</option>
          {STATUSES.map((s) => <option key={s.value} value={s.value}>{`${s.label} (${counts[s.value] || 0})`}</option>)}
        </Select>
        <Select label="Sort by" size="sm" value={sort} onChange={(e) => setSort(e.target.value)}>
          {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </Select>
      </div>

      {/* count + commission */}
      <div className="grid gap-4 p-5 md:grid-cols-[210px_1fr]">
        <div className="rounded-2xl bg-[#e8f0fe] p-4">
          <p className="text-xs font-medium text-[#0b57d0]">{stageLabel(stage)}</p>
          <p className="mt-1 text-[42px] font-normal leading-none text-[#041e49] tabular-nums">{data.count}</p>
          <p className="mt-1 text-xs text-navy-600">{data.count === 1 ? 'referral' : 'referrals'} in {period}</p>
        </div>
        <div className="rounded-2xl border border-[#e3e6ea] p-4">
          {!month ? (
            <div className="flex h-full items-center gap-3 text-sm text-navy-500"><CalendarDays className="h-5 w-5 shrink-0 text-navy-400" aria-hidden /> Choose a month to work out this referrer&apos;s commission.</div>
          ) : entry ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs text-navy-500">Commission · {period}</p>
                <p className="text-[28px] font-medium leading-tight text-[#137333] tabular-nums">{formatINR(entry.commission)}</p>
                <p className="text-sm text-navy-600 tabular-nums">{formatINR(entry.totalAmount)} × {pctText(entry.percent)}</p>
                <p className="mt-1 text-[11px] text-navy-400">For {entry.resumes} {stageLabel(entry.stage).toLowerCase()} {entry.resumes === 1 ? 'resume' : 'resumes'}{entry.note ? ` · ${entry.note}` : ''}{entry.setBy ? ` · by ${entry.setBy}` : ''}</p>
              </div>
              <div className="flex gap-1">
                <Button size="sm" variant="outline" icon={PencilLine} onClick={() => setCalc(true)}>Edit</Button>
                <Button size="sm" variant="danger-ghost" icon={Trash2} onClick={remove} loading={removing} aria-label="Remove commission">Remove</Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-navy-900">No commission for {MONTH_NAMES[month - 1]} yet</p>
                <p className="text-xs text-navy-500">Enter the total amount and the % – the commission is worked out for you.</p>
              </div>
              <Button icon={Calculator} onClick={() => setCalc(true)}>Calculate commission</Button>
            </div>
          )}
        </div>
      </div>

      {/* the referrals, grouped by month */}
      <div className="border-t border-[#e3e6ea]">
        <p className="px-5 pb-1 pt-4 text-sm font-medium text-navy-900">Referrals by {r.name.split(' ')[0]}{stage !== 'all' ? ` · ${stageLabel(stage)}` : ''}</p>
        {data.resumes.length ? (
          <div className="overflow-x-auto">
            <table className="table-base w-full">
              <thead><tr><th>Candidate</th><th>Role</th><th>Received</th><th>Interview stage</th><th className="text-right"><span className="sr-only">Action</span></th></tr></thead>
              {groups.map((g) => (
                <tbody key={g.key}>
                  {g.label && (
                    <tr className="!bg-transparent">
                      <td colSpan={5} className="!border-t-0 !pb-1 !pt-4">
                        <span className="inline-flex items-center gap-2 rounded-full bg-[#f1f3f4] px-3 py-1 text-[12px] font-medium text-navy-700">
                          <CalendarDays className="h-3.5 w-3.5" aria-hidden />{g.label}<span className="text-navy-400">· {g.items.length}</span>
                        </span>
                      </td>
                    </tr>
                  )}
                  {g.items.map((x) => (
                    <tr key={x._id}>
                      <td><span className="block font-medium text-navy-900">{x.candidateName}</span><span className="text-xs text-navy-400">{x.candidateEmail}</span></td>
                      <td className="max-w-[220px] truncate">{x.application?.position || x.application?.roleTitle || '—'}</td>
                      <td className="tabular-nums">{formatDate(x.createdAt)}</td>
                      <td>{x.application ? <StatusBadge status={x.application.status} /> : <Badge>Deleted</Badge>}</td>
                      <td className="text-right"><Button variant="danger-ghost" size="xs" icon={XCircle} onClick={() => onBlock({ ...x, referrer: r })}>Block</Button></td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
        ) : (
          <p className="px-5 pb-6 pt-2 text-sm text-navy-400">No {stage === 'all' ? '' : `${stageLabel(stage).toLowerCase()} `}referrals from {r.name.split(' ')[0]} in {period}.</p>
        )}
      </div>
      {data.blocked.length > 0 && (
        <p className="border-t border-[#e3e6ea] px-5 py-3 text-xs text-navy-500">
          Not counted: {data.blocked.map((b) => `${b.candidateName} (${REJECTION_REASONS[b.rejectionReason] || 'blocked'})`).join(', ')}
        </p>
      )}
      {data.entries.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-[#e3e6ea] px-5 py-3 text-xs">
          <span className="mr-1 text-navy-500">Commission in {year}:</span>
          {data.entries.map((e) => <span key={e.month} className="rounded-full bg-[#e6f4ea] px-2 py-0.5 font-medium text-[#137333]">{MONTHS[e.month - 1]} {formatINR(e.commission)}</span>)}
          <span className="ml-1 font-semibold text-navy-900">Total {formatINR(data.yearCommission)}</span>
        </div>
      )}

      {calc && month > 0 && (
        <CommissionModal referrer={r} year={year} month={month} stage={stage} count={data.count} entry={entry} onClose={() => setCalc(false)} onSaved={() => { reload({ silent: true }); onChanged(); }} />
      )}
    </div>
  );
}

/* ------------------------------- member drawer ------------------------------- */

function MemberDrawer({ id, year, month, tick, onClose }) {
  const { data, loading, reload } = useApi(id ? `/referrals/referrers/${id}` : null, { year });
  useEffect(() => { if (tick && id) reload({ silent: true }); }, [tick]); // eslint-disable-line react-hooks/exhaustive-deps
  const r = data?.referrer?._id === id ? data.referrer : null;
  const months = data?.months || [];
  const yearTotal = months.reduce((t, m) => ({
    resumes: t.resumes + m.resumes, shortlisted: t.shortlisted + m.shortlisted, hired: t.hired + m.hired, amount: t.amount + m.amount, commission: t.commission + m.commission,
  }), { resumes: 0, shortlisted: 0, hired: 0, amount: 0, commission: 0 });

  return (
    <Drawer open={Boolean(id)} onClose={onClose} title={r?.name || 'Referrer'} subtitle={r && <span className="font-mono text-xs">{r.code}<span className="font-sans"> · {r.email}{r.mobile ? ` · ${r.mobile}` : ''}</span></span>}>
      {loading && !r && <Skeleton className="h-40" />}
      {r && (
        <div className="space-y-7">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[['Resumes', data.allTime.resumes], ['Shortlisted', data.allTime.shortlisted], ['Hired', data.allTime.hired], ['Commission', formatINR(data.allTime.commission)]].map(([l, v]) => (
              <div key={l} className="rounded-xl bg-[#f1f3f4] p-3.5"><p className="text-xs text-navy-500">{l}</p><p className="mt-1 text-lg font-medium text-navy-950">{v}</p></div>
            ))}
          </div>
          {!r.active && <Alert tone="info">This referrer is suspended – new referrals with their code are blocked.</Alert>}
          <div>
            <h3 className="text-sm font-medium text-navy-900">Month by month · {data.year}</h3>
            <div className="mt-3 overflow-x-auto rounded-2xl border border-[#e3e6ea]">
              <table className="month-table w-full text-[13px]">
                <thead><tr><th>Month</th><th>Resumes</th><th>Shortlisted</th><th>Hired</th><th>Total amt</th><th>Commission</th></tr></thead>
                <tbody>
                  {months.map((m) => (
                    <tr key={m.month} className={cx(!m.resumes && !m.commission && 'text-navy-300', month === m.month && 'bg-[#e8f0fe]')}>
                      <td className="font-medium">{MONTHS[m.month - 1]}</td>
                      <td className="tabular-nums">{m.resumes || '–'}</td>
                      <td className="tabular-nums">{m.shortlisted || '–'}</td>
                      <td className="tabular-nums">{m.hired || '–'}</td>
                      <td className="tabular-nums">{m.amount ? formatINR(m.amount) : '–'}</td>
                      <td className="font-medium tabular-nums text-navy-950">{m.commission ? formatINR(m.commission) : '–'}</td>
                    </tr>
                  ))}
                  <tr className="bg-[#f8fafd] font-semibold">
                    <td>Total</td>
                    <td className="tabular-nums">{yearTotal.resumes}</td>
                    <td className="tabular-nums">{yearTotal.shortlisted}</td>
                    <td className="tabular-nums">{yearTotal.hired}</td>
                    <td className="tabular-nums">{formatINR(yearTotal.amount)}</td>
                    <td className="tabular-nums text-[#137333]">{formatINR(yearTotal.commission)}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </Drawer>
  );
}

/* ------------------------------- sortable header ------------------------------- */

function SortTh({ k, sort, dir, onSort, children, right }) {
  const on = sort === k;
  const Icon = on ? (dir === 'asc' ? ArrowUp : ArrowDown) : ArrowUpDown;
  return (
    <th className={cx(right && 'text-right')} aria-sort={on ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => onSort(k)} className={cx('inline-flex items-center gap-1 hover:text-navy-900', on && 'text-navy-900')}>
        {children}<Icon className={cx('h-3.5 w-3.5', !on && 'opacity-40')} aria-hidden />
      </button>
    </th>
  );
}

/* ------------------------------- page ------------------------------- */

export default function ReferralAdmin() {
  const toast = useToast();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [month, setMonth] = useState(new Date().getMonth() + 1);
  const [tab, setTab] = useState('referrals');
  const [search, setSearch] = useState('');
  const q = useDebounced(search);
  // Referrals tab
  const [stage, setStage] = useState('all');
  const [selected, setSelected] = useState(null);
  // Referrers tab
  const [activity, setActivity] = useState('');
  const [sort, setSort] = useState('commission');
  const [dir, setDir] = useState('desc');
  const [page, setPage] = useState(1);

  const report = useApi('/referrals/report', { year, month, search: tab === 'members' ? q || undefined : undefined, activity: activity || undefined, sort, dir, page: tab === 'members' ? page : 1 });
  const picker = useApi(tab === 'referrals' ? '/referrals/picker' : null, { year, month, stage, search: q || undefined });
  const [viewing, setViewing] = useState(null);
  const [rejecting, setRejecting] = useState(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const t = report.data?.totals;
  const period = month ? `${MONTH_NAMES[month - 1]} ${year}` : `${year}`;
  const people = picker.data?.items || [];

  // keep a referrer selected: the first one with referrals for these filters
  useEffect(() => {
    if (!picker.data) return;
    if (!selected || !people.some((p) => p._id === selected)) setSelected(people.find((p) => p.count > 0)?._id || people[0]?._id || null);
  }, [picker.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const reloadAll = () => {
    report.reload({ silent: true });
    picker.reload({ silent: true });
    setTick((n) => n + 1);
  };
  const pickMonth = (m) => { setMonth(m); setPage(1); };

  const onSort = (k) => {
    if (sort === k) setDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSort(k); setDir(k === 'name' ? 'asc' : 'desc'); }
    setPage(1);
  };
  const switchTab = (next) => {
    if (next === tab) return;
    setTab(next);
    setPage(1);
    setSearch('');
  };
  const openReferrer = (rid) => { setSelected(rid); setTab('referrals'); setSearch(''); };

  const toggleMember = async (r) => {
    try {
      await api.patch(`/referrals/referrers/${r._id}/status`, { active: !r.active });
      toast.success(r.active ? 'Referrer suspended' : 'Referrer restored');
      reloadAll();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };

  const reject = async () => {
    setBusy(true);
    try {
      await api.post(`/referrals/${rejecting._id}/reject`);
      toast.success('Referral blocked – it no longer counts');
      setRejecting(null);
      reloadAll();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const years = report.data?.years || [thisYear];
  const monthCounts = report.data?.months || [];

  return (
    <>
      {/* ================= compact summary: title + figures, then year + month pills ================= */}
      <section className="rounded-2xl border border-[#e3e6ea] bg-white px-5 py-4">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <h1 className="flex items-center gap-2.5 text-[20px] font-normal text-navy-950">
            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><Gift className="h-4 w-4" aria-hidden /></span>
            Refer &amp; Earn <span className="text-navy-400">·</span> <span className="text-navy-600">{period}</span>
          </h1>
          <dl className="flex flex-wrap items-center divide-x divide-[#e3e6ea]">
            {[
              ['Referrals', t ? formatNumber(t.resumes) : '–'],
              ['Shortlisted', t ? formatNumber(t.shortlisted) : '–'],
              ['Hired', t ? formatNumber(t.hired) : '–'],
              ['Commission', t ? formatINR(t.commission) : '–'],
            ].map(([l, v]) => (
              <div key={l} className="flex items-baseline gap-1.5 px-4 first:pl-0 last:pr-0">
                <dt className="text-[12px] text-navy-500">{l}</dt>
                <dd className={cx('text-[17px] font-medium tabular-nums', l === 'Commission' ? 'text-[#137333]' : 'text-navy-950')}>{v}</dd>
              </div>
            ))}
          </dl>
        </div>

        <div className="mt-3 flex items-center gap-2">
          <div className="w-[118px] shrink-0">
            <Select size="sm" value={String(year)} onChange={(e) => { setYear(Number(e.target.value)); setPage(1); }} aria-label="Year">
              {years.map((y) => <option key={y} value={String(y)}>{y}</option>)}
            </Select>
          </div>
          <div className="no-scrollbar flex min-w-0 flex-1 gap-1.5 overflow-x-auto" role="tablist" aria-label="Month">
            {[{ m: 0, label: 'All', n: monthCounts.reduce((a, b) => a + b.resumes, 0) }, ...MONTHS.map((label, i) => ({ m: i + 1, label, n: monthCounts[i]?.resumes || 0 }))].map(({ m, label, n }) => {
              const on = month === m;
              const future = m > 0 && year === thisYear && m - 1 > new Date().getMonth();
              return (
                <button key={label} type="button" role="tab" aria-selected={on} disabled={future} onClick={() => pickMonth(m)}
                  aria-label={m ? `${MONTH_NAMES[m - 1]}: ${n} referrals` : `All of ${year}: ${n} referrals`}
                  className={cx('flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-semibold transition disabled:opacity-35',
                    on ? 'bg-navy-950 text-white' : 'bg-[#f1f3f4] text-navy-700 hover:bg-[#e8eaed]')}>
                  {label}
                  {n > 0 && <span className={cx('rounded-full px-1.5 text-[11px] tabular-nums', on ? 'bg-brand-500 text-white' : 'bg-white text-navy-600')}>{n}</span>}
                </button>
              );
            })}
          </div>
        </div>
      </section>

      <div className="card mt-5 overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-[#e3e6ea] p-4 lg:flex-row lg:items-center">
          <div className="inline-flex shrink-0 self-start rounded-full bg-[#f1f3f4] p-1" role="tablist" aria-label="View">
            {[['referrals', 'Referrals'], ['members', `Referrers${t ? ` (${t.members})` : ''}`]].map(([k, l]) => (
              <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => switchTab(k)} className={cx('rounded-full px-4 py-1.5 text-sm font-medium transition', tab === k ? 'bg-white text-navy-950 shadow-soft' : 'text-navy-500')}>{l}</button>
            ))}
          </div>
          {tab === 'members' && (
            <div className="grid flex-1 gap-3 sm:grid-cols-[1fr_220px]">
              <Input size="sm" icon={Search} placeholder="Search name, email, phone or code…" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} aria-label="Search" />
              <Select size="sm" value={activity} onChange={(e) => { setActivity(e.target.value); setPage(1); }} placeholder="All referrers" aria-label="Filter referrers">
                <option value="active">Referred in {month ? MONTH_NAMES[month - 1] : year}</option>
                <option value="hired">Has a hire</option>
              </Select>
            </div>
          )}
          {tab === 'referrals' && picker.data && (
            <p className="text-[13px] text-navy-600 lg:ml-auto">
              <b className="text-navy-950">{picker.data.totalResumes}</b> {stage === 'all' ? '' : `${stageLabel(stage).toLowerCase()} `}{picker.data.totalResumes === 1 ? 'referral' : 'referrals'} from <b className="text-navy-950">{people.filter((p) => p.count).length}</b> of {people.length} referrers · {period}
            </p>
          )}
        </div>

        {tab === 'referrals' ? (
          <div className="grid lg:grid-cols-[300px_1fr]">
            {/* referrer list */}
            <aside className="border-b border-[#e3e6ea] lg:border-b-0 lg:border-r" aria-label="Referrers">
              <div className="p-3">
                <Input size="sm" icon={Search} placeholder="Find a referrer…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Find a referrer" />
              </div>
              {picker.loading && !picker.data && <div className="space-y-2 px-3 pb-3">{Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-12" />)}</div>}
              <ul className="max-h-[300px] overflow-y-auto px-2 pb-2 lg:max-h-[720px]">
                {people.map((p) => {
                  const on = p._id === selected;
                  return (
                    <li key={p._id}>
                      <button type="button" onClick={() => setSelected(p._id)} aria-pressed={on}
                        className={cx('relative flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition', on ? 'bg-[#fef4ea]' : 'hover:bg-[#f1f3f4]')}>
                        {on && <span className="absolute inset-y-2 left-0 w-1 rounded-r-full bg-brand-500" aria-hidden />}
                        <span className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[11px] font-semibold', on ? 'bg-brand-500 text-white' : 'bg-[#e8eaed] text-navy-700')}>{initials(p.name)}</span>
                        <span className="min-w-0 flex-1">
                          <span className={cx('block truncate text-sm', on ? 'font-semibold text-navy-950' : 'font-medium text-navy-900', !p.active && 'line-through opacity-60')}>{p.name}</span>
                          <span className="block truncate text-[11px] text-navy-500">{p.commission ? <span className="font-medium text-[#137333]">{formatINR(p.commission)}</span> : <span className="font-mono">{p.code}</span>}</span>
                        </span>
                        <span className={cx('min-w-[1.75rem] rounded-full px-2 py-0.5 text-center text-xs font-semibold tabular-nums', p.count ? (on ? 'bg-brand-500 text-white' : 'bg-[#e8f0fe] text-[#0b57d0]') : 'text-navy-300')} title={`${p.count} referrals`}>{p.count}</span>
                      </button>
                    </li>
                  );
                })}
                {picker.data && !people.length && <li className="px-3 py-6 text-center text-sm text-navy-400">{q ? 'No referrer matches.' : 'No referrers yet.'}</li>}
              </ul>
            </aside>

            {/* selected referrer */}
            <div className="min-w-0">
              {selected
                ? <ReferrerDetail key={selected} id={selected} year={year} month={month} setMonth={pickMonth} stage={stage} setStage={setStage} tick={tick} onChanged={reloadAll} onOpen={setViewing} onBlock={setRejecting} />
                : picker.data && <EmptyState icon={Gift} title="No referrers yet" description="People who join Refer & Earn on the website will appear here." />}
            </div>
          </div>
        ) : (
          <>
            {report.error && <Alert className="m-4">{report.error}</Alert>}
            <div className="overflow-x-auto">
              <table className="table-base w-full">
                <thead>
                  <tr>
                    <SortTh k="name" sort={sort} dir={dir} onSort={onSort}>Referrer</SortTh>
                    <SortTh k="resumes" sort={sort} dir={dir} onSort={onSort} right>Referrals</SortTh>
                    <SortTh k="shortlisted" sort={sort} dir={dir} onSort={onSort} right>Shortlisted</SortTh>
                    <SortTh k="hired" sort={sort} dir={dir} onSort={onSort} right>Hired</SortTh>
                    <SortTh k="amount" sort={sort} dir={dir} onSort={onSort} right>Total amount</SortTh>
                    <SortTh k="commission" sort={sort} dir={dir} onSort={onSort} right>Commission</SortTh>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {report.data?.items?.map((r) => (
                    <tr key={r._id} className={cx(!r.active && 'opacity-60')}>
                      <td>
                        <button type="button" onClick={() => openReferrer(r._id)} className="text-left" title="Show this referrer's referrals">
                          <span className="flex items-center gap-2 font-medium text-navy-900 hover:underline">{r.name}{!r.active && <Badge tone="red">Suspended</Badge>}</span>
                          <span className="font-mono text-[11px] text-navy-400">{r.code}</span>
                        </button>
                      </td>
                      <td className="text-right tabular-nums">{r.stats.resumes}</td>
                      <td className="text-right tabular-nums">{r.stats.shortlisted}</td>
                      <td className="text-right tabular-nums">{r.stats.hired}</td>
                      <td className="text-right tabular-nums">{r.stats.amount ? formatINR(r.stats.amount) : '–'}</td>
                      <td className="text-right font-semibold tabular-nums text-navy-950">{r.stats.commission ? formatINR(r.stats.commission) : '–'}</td>
                      <td className="text-right">
                        <div className="flex justify-end gap-1">
                          <Button variant="ghost" size="xs" onClick={() => openReferrer(r._id)}>View referrals</Button>
                          <Button variant={r.active ? 'danger-ghost' : 'ghost'} size="xs" icon={r.active ? Ban : RotateCcw} onClick={() => toggleMember(r)}>{r.active ? 'Suspend' : 'Restore'}</Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {report.loading && !report.data && <div className="space-y-2 p-4">{Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-10" />)}</div>}
              {report.data && !report.data.items.length && (
                <EmptyState icon={Users} title={q || activity ? 'No referrers match' : 'No referrers yet'} description={q || activity ? 'Try another search or filter.' : 'People who join Refer & Earn on the website will appear here.'} />
              )}
            </div>
            {report.data && <Pagination {...report.data.pagination} onChange={setPage} />}
            <p className="border-t border-[#e3e6ea] px-4 py-3 text-xs text-navy-400">Counts for {period}, by the date each referral was received. Click a referrer to see their referrals.</p>
          </>
        )}
      </div>

      <MemberDrawer id={viewing} year={year} month={month} tick={tick} onClose={() => setViewing(null)} />
      <ConfirmDialog
        open={Boolean(rejecting)}
        onClose={() => setRejecting(null)}
        onConfirm={reject}
        loading={busy}
        title="Block this referral?"
        message={`${rejecting?.candidateName} will no longer count for ${rejecting?.referrer?.name}.`}
        confirmLabel="Block referral"
      />
    </>
  );
}
