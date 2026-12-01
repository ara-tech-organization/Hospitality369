import { useState } from 'react';
import {
  Share2, Copy, Search, UserPlus, Send, MessageCircle, ArrowRight, FileText, KeyRound, Wifi,
  ChefHat, Wine, ConciergeBell, BedDouble, UtensilsCrossed, Coffee, Sparkles, Check,
} from 'lucide-react';
import Seo from '../../components/seo/Seo';
import Button from '../../components/ui/Button';
import { Input } from '../../components/ui/Form';
import { Alert, Badge } from '../../components/ui/Feedback';
import { usePublicConfig } from '../../hooks/usePublicConfig';
import api, { errorMessage, fieldErrors } from '../../lib/api';
import { useToast } from '../../context/ToastContext';
import { cx, formatDate, formatINR } from '../../lib/format';
import { REJECTION_REASONS } from '../../lib/constants';
import { Reveal, Tilt } from '../../components/motion';

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const STAGE = {
  applied: { label: 'Resume received', tone: 'slate' },
  shortlisted: { label: 'Shortlisted', tone: 'blue' },
  hired: { label: 'Hired', tone: 'green' },
};
const ROLES = [
  [ChefHat, 'Chefs'], [Wine, 'Bartenders'], [ConciergeBell, 'Front office'], [BedDouble, 'Housekeeping'],
  [UtensilsCrossed, 'Restaurant crew'], [Coffee, 'Baristas'], [Sparkles, 'Banquet teams'], [Wine, 'Sommeliers'],
];

/* ------------------------------------------------------------------ */
/* The member key card – a hotel room key that is "yours" once you join */
/* ------------------------------------------------------------------ */

function KeyCard({ name, code, live, className }) {
  return (
    <div className={cx('relative aspect-[1.586] w-full overflow-hidden rounded-[26px] p-6 text-white shadow-[0_40px_80px_-30px_rgba(234,88,12,.65)] sm:p-7', className)}
      style={{ background: 'linear-gradient(135deg,#fb923c 0%,#f97316 38%,#c2410c 100%)' }}>
      {/* texture + shine */}
      <div className="hex-pattern absolute inset-0 opacity-25 mix-blend-overlay" aria-hidden />
      <div className="absolute -right-16 -top-24 h-64 w-64 rounded-full bg-white/20 blur-2xl" aria-hidden />
      <div className="pointer-events-none absolute inset-0 -translate-x-full animate-[shimmer_3.5s_ease-in-out_infinite] bg-gradient-to-r from-transparent via-white/25 to-transparent" aria-hidden />

      <div className="relative flex h-full flex-col">
        <div className="flex items-start justify-between">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[.28em] text-white/80">Hospitality369</p>
            <p className="mt-0.5 font-display text-lg font-semibold">Refer &amp; Earn</p>
          </div>
          <Wifi className="h-6 w-6 rotate-90 text-white/80" aria-hidden />
        </div>

        {/* chip */}
        <div className="mt-4 h-9 w-12 rounded-md bg-gradient-to-br from-amber-100 to-amber-300 p-1.5 shadow-inner sm:h-10 sm:w-14" aria-hidden>
          <div className="grid h-full grid-cols-3 gap-px rounded-sm border border-amber-600/30">
            {Array.from({ length: 6 }).map((_, i) => <span key={i} className="border border-amber-600/20" />)}
          </div>
        </div>

        <div className="mt-auto flex items-end justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[10px] font-semibold uppercase tracking-[.22em] text-white/70">Member</p>
            <p className={cx('truncate font-display text-xl font-semibold uppercase tracking-wide sm:text-2xl', !name && 'text-white/50')}>{name || 'Your name'}</p>
            <p className={cx('mt-1 font-mono text-sm tracking-[.2em] sm:text-base', code ? 'text-white' : 'text-white/55')}>{code || 'H369-••••••'}</p>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <KeyRound className="h-7 w-7 text-white/90" aria-hidden />
            {live && <span className="rounded-full bg-white/25 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider">Active</span>}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------- share ------------------------------- */

function ShareBox({ link, code }) {
  const toast = useToast();
  const [copied, setCopied] = useState('');
  const copy = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      toast.success(`${label} copied`);
      setTimeout(() => setCopied(''), 1800);
    } catch {
      toast.error('Copy failed – please copy it manually');
    }
  };
  const message = `Hospitality jobs are open at Hospitality369 – apply with my link: ${link}`;
  const share = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Hospitality jobs at Hospitality369', text: 'Apply for hospitality roles with my referral link:', url: link });
      } catch { /* cancelled */ }
    } else copy(link, 'Link');
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2 rounded-2xl border border-navy-100 bg-mist p-1.5 pl-4">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-navy-700" title={link}>{link}</span>
        <Button size="sm" variant="outline" icon={copied === 'Link' ? Check : Copy} onClick={() => copy(link, 'Link')} aria-label="Copy your referral link">{copied === 'Link' ? 'Copied' : 'Copy link'}</Button>
      </div>
      <div className="grid grid-cols-3 gap-2">
        <Button size="sm" icon={Share2} onClick={share}>Share</Button>
        <Button size="sm" variant="outline" icon={MessageCircle} href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">WhatsApp</Button>
        <Button size="sm" variant="outline" icon={copied === 'Code' ? Check : Copy} onClick={() => copy(code, 'Code')}>Code</Button>
      </div>
      <input readOnly value={link} className="sr-only" aria-label="Your referral link" tabIndex={-1} />
    </div>
  );
}

/* ------------------------------- forms ------------------------------- */

function JoinForm({ onName, onJoined, joined }) {
  const [v, setV] = useState({ name: '', email: '', mobile: '', website: '' });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const set = (k) => (e) => {
    setV((x) => ({ ...x, [k]: e.target.value }));
    if (k === 'name') onName(e.target.value);
    if (errors[k]) setErrors((x) => ({ ...x, [k]: undefined }));
  };

  const submit = async (e) => {
    e.preventDefault();
    const errs = {};
    if (v.name.trim().length < 2) errs.name = 'Enter your full name';
    else if (!/^[\p{L}\p{M} .'’-]+$/u.test(v.name.trim())) errs.name = 'Use letters only';
    if (!EMAIL_RX.test(v.email.trim())) errs.email = 'Enter a valid email address';
    if (v.mobile.trim() && v.mobile.replace(/\D/g, '').length < 10) errs.mobile = 'Enter a valid mobile number, or leave it empty';
    setErrors(errs);
    if (Object.keys(errs).length) return;
    setLoading(true);
    setError('');
    try {
      const { data } = await api.post('/public/referrals/join', v);
      onJoined(data.referrer);
    } catch (err) {
      const f = fieldErrors(err);
      setErrors(f);
      if (!Object.keys(f).length) setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  if (joined) {
    return (
      <div className="animate-scale-in space-y-5">
        <div className="flex items-start gap-3 rounded-2xl bg-emerald-50 p-4 ring-1 ring-emerald-100">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white"><Check className="h-5 w-5" aria-hidden /></span>
          <div>
            <p className="font-semibold text-navy-950">Welcome, {joined.name.split(' ')[0]} – your key card is active.</p>
            <p className="text-sm text-navy-500">Save your code <b className="font-mono text-navy-800">{joined.code}</b>. You&apos;ll need it with your email to see your referrals.</p>
          </div>
        </div>
        <ShareBox link={joined.link} code={joined.code} />
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <div className="hidden" aria-hidden><input tabIndex={-1} autoComplete="off" value={v.website} onChange={set('website')} /></div>
      <Input label="Full name" required value={v.name} onChange={set('name')} error={errors.name} autoComplete="name" placeholder="e.g. Priya Sharma" maxLength={60} />
      <Input label="Email" required type="email" value={v.email} onChange={set('email')} error={errors.email} autoComplete="email" placeholder="you@example.com" />
      <Input label="Phone number · optional" type="tel" value={v.mobile} onChange={set('mobile')} error={errors.mobile} autoComplete="tel" placeholder="+91 98765 43210" />
      <Button type="submit" variant="brand" className="w-full" size="lg" loading={loading} icon={KeyRound}>Activate my key card</Button>
      <p className="text-center text-xs text-navy-400">Free to join. People who have applied for a job with us can&apos;t be members.</p>
    </form>
  );
}

function LookupForm({ onFound }) {
  const [v, setV] = useState({ email: '', code: '' });
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    if (!EMAIL_RX.test(v.email.trim()) || v.code.trim().length < 4) {
      setError('Enter the email you joined with and your member code');
      return;
    }
    setLoading(true);
    setError('');
    try {
      const res = await api.post('/public/referrals/lookup', v);
      setData(res.data);
      onFound(res.data.referrer);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  if (data) {
    const { referrer: r, stats } = data;
    return (
      <div className="animate-scale-in space-y-5">
        <p className="text-sm text-navy-500">Hi <b className="text-navy-900">{r.name.split(' ')[0]}</b> – here is how your referrals are doing.</p>
        <div className="grid grid-cols-4 gap-2">
          {[['Referred', stats.referrals], ['Shortlisted', stats.shortlisted], ['Hired', stats.hired]].map(([l, val]) => (
            <div key={l} className="rounded-2xl bg-mist p-3 text-center ring-1 ring-navy-100">
              <p className="font-display text-2xl font-semibold text-navy-950">{val}</p>
              <p className="text-[11px] font-semibold text-navy-500">{l}</p>
            </div>
          ))}
          <div className="rounded-2xl bg-navy-950 p-3 text-center">
            <p className="truncate font-display text-lg font-semibold leading-8 text-brand-300">{formatINR(stats.earned)}</p>
            <p className="text-[11px] font-semibold text-navy-200">Earned</p>
          </div>
        </div>
        <ShareBox link={r.link} code={r.code} />
        <div>
          <h3 className="mb-2 font-sans text-sm font-semibold text-navy-700">People you referred</h3>
          {data.history.length ? (
            <ul className="max-h-72 divide-y divide-navy-100 overflow-y-auto rounded-2xl border border-navy-100 bg-white">
              {data.history.map((h, i) => (
                <li key={i} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="truncate font-medium text-navy-900">{h.candidate}{h.role && <span className="font-normal text-navy-400"> · {h.role}</span>}</p>
                    <p className="text-xs text-navy-400">{formatDate(h.at)}{h.status === 'rejected' && ` · Not counted: ${REJECTION_REASONS[h.reason] || 'not eligible'}`}</p>
                  </div>
                  {h.status === 'valid' ? <Badge tone={STAGE[h.stage].tone}>{STAGE[h.stage].label}</Badge> : <Badge tone="red">Not counted</Badge>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-2xl bg-mist p-4 text-sm text-navy-500">No referrals yet – share your link to get started.</p>
          )}
        </div>
        <Button variant="ghost" size="sm" onClick={() => { setData(null); onFound(null); }}>Check another member</Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <Input label="Email" type="email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} autoComplete="email" placeholder="The email you joined with" />
      <Input label="Member code" required placeholder="H369-XXXXXX" value={v.code} onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })} inputClassName="font-mono tracking-wider" />
      <Button type="submit" className="w-full" size="lg" loading={loading} icon={Search}>Show my referrals</Button>
    </form>
  );
}

/* ------------------------------- page ------------------------------- */

export default function Referrals() {
  const config = usePublicConfig();
  const paused = config?.referral && !config.referral.enabled;
  const [tab, setTab] = useState('join');
  const [typedName, setTypedName] = useState('');
  const [joined, setJoined] = useState(null);
  const [found, setFound] = useState(null);

  const goTo = (which) => {
    setTab(which);
    document.getElementById('desk')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  const card = tab === 'lookup' && found ? { name: found.name, code: found.code, live: true }
    : joined ? { name: joined.name, code: joined.code, live: true }
      : { name: tab === 'join' ? typedName.trim() : '', code: '', live: false };

  return (
    <>
      <Seo />

      {/* ============ HERO: light, with the member form right here ============ */}
      <section className="mesh-light relative isolate overflow-hidden pb-20 pt-28 lg:pb-24 lg:pt-36">
        <div className="hex-pattern-dark absolute inset-0 -z-10 [mask-image:radial-gradient(ellipse_at_20%_30%,black_5%,transparent_60%)]" aria-hidden />
        <div className="absolute -right-32 top-24 -z-10 h-[30rem] w-[30rem] rounded-full bg-brand-200/50 blur-[120px]" aria-hidden />

        <div className="container-page grid items-start gap-10 lg:grid-cols-[1fr_minmax(0,500px)] lg:gap-14">
          {/* headline */}
          <div className="lg:pt-4">
            <p className="inline-flex animate-fade-up items-center gap-2 rounded-full bg-brand-50 px-3 py-1.5 text-xs font-semibold uppercase tracking-[.18em] text-brand-700 ring-1 ring-brand-100">
              <KeyRound className="h-3.5 w-3.5" aria-hidden /> Refer &amp; Earn
            </p>
            <h1 className="mt-6 animate-fade-up text-[40px] font-semibold leading-[1.04] tracking-[-.04em] text-navy-950 [animation-delay:100ms] sm:text-5xl xl:text-6xl">
              Open the door for great people. <span className="brand-text">Earn when they&apos;re hired.</span>
            </h1>
            <p className="mt-5 max-w-lg animate-fade-up text-lg leading-relaxed text-navy-500 [animation-delay:200ms]">
              Get your own key card – a personal code and link. Share it with chefs, bartenders and front-office stars. When someone you referred gets hired, you earn commission.
            </p>
            <ul className="mt-6 flex animate-fade-up flex-wrap gap-x-6 gap-y-2 text-sm text-navy-600 [animation-delay:300ms]">
              {['Free to join', 'Ready in 30 seconds', 'Track every step'].map((x) => (
                <li key={x} className="flex items-center gap-2"><Check className="h-4 w-4 text-brand-500" aria-hidden />{x}</li>
              ))}
            </ul>

            {/* live key card – fills in as you type */}
            <Tilt max={8} className="mt-10 hidden max-w-[420px] animate-fade-up [animation-delay:350ms] sm:block">
              <KeyCard name={card.name} code={card.code} live={card.live} className={cx('transition-all duration-700', card.live && 'ring-4 ring-brand-200')} />
            </Tilt>
            <p className="mt-3 hidden text-xs text-navy-400 sm:block">{card.live ? 'Your key card is active.' : 'Your card fills in as you type – your code appears the moment you join.'}</p>
          </div>

          {/* the form */}
          <div id="desk" className="scroll-mt-24 animate-fade-up rounded-[32px] bg-white/95 p-6 shadow-lift ring-1 ring-navy-100 backdrop-blur [animation-delay:200ms] sm:p-8">
            <div className="mb-6 grid grid-cols-2 rounded-2xl bg-mist p-1" role="tablist" aria-label="Refer & Earn">
              {[['join', 'Become a member', UserPlus], ['lookup', 'My referrals', Search]].map(([k, l, Icon]) => (
                <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)}
                  className={cx('flex items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-semibold transition', tab === k ? 'bg-white text-navy-950 shadow-soft' : 'text-navy-500 hover:text-navy-800')}>
                  <Icon className="h-4 w-4" aria-hidden /> {l}
                </button>
              ))}
            </div>
            <h2 className="font-display text-2xl font-semibold text-navy-950">{tab === 'join' ? (joined ? 'You’re in!' : 'Want to be a member?') : 'Welcome back'}</h2>
            <p className="mb-6 mt-1 text-sm text-navy-500">{tab === 'join' ? (joined ? 'Share your link and start earning.' : 'Tell us who you are – it takes 30 seconds.') : 'Enter your email and member code to see your referrals.'}</p>
            {tab === 'join'
              ? (paused && !joined ? <Alert tone="info">New members can&apos;t join at the moment. Please check back soon.</Alert> : <JoinForm onName={setTypedName} onJoined={setJoined} joined={joined} />)
              : <LookupForm onFound={setFound} />}
          </div>
        </div>
      </section>

      {/* ============ THE CORRIDOR: 3 rooms = 3 steps ============ */}
      <section className="bg-white py-24" aria-labelledby="how-heading">
        <div className="container-page">
          <Reveal className="max-w-2xl">
            <p className="text-xs font-bold uppercase tracking-[.2em] text-brand-600">How it works</p>
            <h2 id="how-heading" className="mt-3 text-4xl font-semibold leading-[1.05] tracking-[-.03em] sm:text-5xl">Three doors, <span className="brand-text">one key.</span></h2>
          </Reveal>
          <div className="relative mt-14">
            {/* corridor line */}
            <div className="absolute left-0 right-0 top-[52px] hidden h-px border-t-2 border-dashed border-navy-100 sm:block" aria-hidden />
            <ol className="grid gap-5 sm:grid-cols-3">
              {[
                ['101', KeyRound, 'Get your key', 'Tell us your name and email. Your code and link are ready instantly.'],
                ['102', Send, 'Share it', 'Send your link on WhatsApp, or give people your code to type on the form.'],
                ['103', FileText, 'They apply', 'Their resume is linked to you. Follow each step under "My referrals".'],
              ].map(([room, Icon, title, text], i) => (
                <Reveal as="li" key={room} delay={i * 90} className="group relative">
                  <div className="relative z-10 mx-auto mb-5 flex h-[104px] w-[78px] flex-col items-center justify-center rounded-t-[40px] rounded-b-md border-2 border-navy-100 bg-white shadow-soft transition-all duration-500 group-hover:-translate-y-1 group-hover:border-brand-300 group-hover:shadow-glow">
                    <span className="font-mono text-[11px] font-bold text-navy-400 group-hover:text-brand-600">{room}</span>
                    <Icon className="mt-2 h-6 w-6 text-navy-800 transition-colors group-hover:text-brand-500" aria-hidden />
                    <span className="absolute right-2.5 top-1/2 h-2 w-2 rounded-full bg-brand-400 transition-transform group-hover:scale-150" aria-hidden />
                  </div>
                  <div className="rounded-3xl bg-mist p-6 text-center ring-1 ring-navy-100 transition-colors duration-500 group-hover:bg-white">
                    <p className="font-display text-xl font-semibold text-navy-950">{title}</p>
                    <p className="mt-2 text-sm leading-relaxed text-navy-500">{text}</p>
                  </div>
                </Reveal>
              ))}
            </ol>
          </div>
        </div>
      </section>

      {/* ============ WHO TO REFER ============ */}
      <section className="overflow-hidden border-y border-navy-100 bg-mist py-6" aria-label="Who you can refer">
        <div className="flex w-max animate-marquee gap-3 hover:[animation-play-state:paused]">
          {[...ROLES, ...ROLES, ...ROLES, ...ROLES].map(([Icon, label], i) => (
            <span key={i} className="flex items-center gap-2 rounded-full bg-white px-4 py-2 text-sm font-semibold text-navy-700 ring-1 ring-navy-100" aria-hidden={i >= ROLES.length || undefined}>
              <Icon className="h-4 w-4 text-brand-500" aria-hidden /> {label}
            </span>
          ))}
        </div>
      </section>

      {/* ============ GOOD TO KNOW ============ */}
      <section className="bg-mist py-20" aria-labelledby="know-heading">
        <div className="container-page">
          <h2 id="know-heading" className="sr-only">Good to know</h2>
          <div className="grid gap-4 md:grid-cols-3">
            {[
              ['Who can join?', 'Anyone who loves hospitality – except people who have applied for a job with us.'],
              ['Who can I refer?', 'Chefs, bartenders, front office, housekeeping, banquet and restaurant teams – anyone looking for a hospitality role.'],
              ['How do I get paid?', 'When someone you referred is hired, our team works out your commission and it appears as “Earned” in My referrals.'],
            ].map(([q, a], i) => (
              <Reveal key={q} delay={i * 80} className="rounded-3xl bg-white p-7 ring-1 ring-navy-100">
                <p className="font-display text-lg font-semibold text-navy-950">{q}</p>
                <p className="mt-2 text-sm leading-relaxed text-navy-500">{a}</p>
              </Reveal>
            ))}
          </div>
          {!paused && (
            <div className="mt-10 flex flex-col items-center gap-3 text-center">
              <Button variant="brand" size="lg" iconRight={ArrowRight} onClick={() => goTo('join')}>Get my key card</Button>
            </div>
          )}
        </div>
      </section>
    </>
  );
}
