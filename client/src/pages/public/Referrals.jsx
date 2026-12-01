import { useState } from 'react';
import { Gift, Share2, Copy, Search, UserPlus, Send, Crown, MessageCircle, ArrowRight } from 'lucide-react';
import Seo from '../../components/seo/Seo';
import Button from '../../components/ui/Button';
import { Input } from '../../components/ui/Form';
import { Alert, Badge } from '../../components/ui/Feedback';
import { usePublicConfig } from '../../hooks/usePublicConfig';
import api, { errorMessage, fieldErrors } from '../../lib/api';
import { useToast } from '../../context/ToastContext';
import { cx, formatDate, formatINR } from '../../lib/format';
import { REJECTION_REASONS } from '../../lib/constants';
import { Reveal, SpotlightCard, HexIcon } from '../../components/motion';

const EMAIL_RX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const STAGE = {
  applied: { label: 'Resume received', tone: 'slate' },
  shortlisted: { label: 'Shortlisted', tone: 'blue' },
  hired: { label: 'Hired', tone: 'green' },
};

/** Code + link with copy, share and WhatsApp buttons */
function ShareBox({ link, code }) {
  const toast = useToast();
  const copy = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`${label} copied`);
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
      <div className="flex items-center justify-between gap-3 rounded-2xl bg-navy-950 px-5 py-4 text-white">
        <div className="min-w-0">
          <p className="text-xs text-navy-300">Your member code</p>
          <p className="mt-0.5 font-mono text-xl font-semibold tracking-wider text-brand-300">{code}</p>
        </div>
        <Button size="sm" variant="light" icon={Copy} onClick={() => copy(code, 'Code')}>Copy</Button>
      </div>
      <div className="flex gap-2">
        <input readOnly value={link} onFocus={(e) => e.target.select()} className="input input-sm min-w-0 flex-1 font-mono text-xs" aria-label="Your referral link" />
        <Button size="sm" variant="outline" icon={Copy} onClick={() => copy(link, 'Link')}>Copy link</Button>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Button size="sm" icon={Share2} onClick={share}>Share</Button>
        <Button size="sm" variant="outline" icon={MessageCircle} href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">WhatsApp</Button>
      </div>
      <p className="text-xs text-navy-400">Anyone who applies through this link – or types your code on the form – is linked to you.</p>
    </div>
  );
}

function JoinForm({ onJoined }) {
  const [v, setV] = useState({ name: '', email: '', mobile: '', website: '' });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const set = (k) => (e) => {
    setV((x) => ({ ...x, [k]: e.target.value }));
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
      setResult(data.referrer);
      onJoined?.();
    } catch (err) {
      const f = fieldErrors(err);
      setErrors(f);
      if (!Object.keys(f).length) setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  if (result) {
    return (
      <div className="animate-scale-in space-y-4">
        <Alert tone="success" title={`Welcome, ${result.name.split(' ')[0]}! You're a member.`}>Save your code – you'll need it with your email to see your referrals.</Alert>
        <ShareBox link={result.link} code={result.code} />
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <div className="hidden" aria-hidden><input tabIndex={-1} autoComplete="off" value={v.website} onChange={set('website')} /></div>
      <Input label="Full name" required value={v.name} onChange={set('name')} error={errors.name} autoComplete="name" placeholder="e.g. Priya Sharma" />
      <Input label="Email" required type="email" value={v.email} onChange={set('email')} error={errors.email} autoComplete="email" placeholder="you@example.com" />
      <Input label="Phone number · optional" type="tel" value={v.mobile} onChange={set('mobile')} error={errors.mobile} autoComplete="tel" placeholder="+91 98765 43210" />
      <Button type="submit" className="w-full" size="lg" loading={loading} icon={UserPlus}>Become a member</Button>
      <p className="text-center text-xs text-navy-400">You'll get your own code and share link straight away. People who have applied for a job with us can't join.</p>
    </form>
  );
}

function LookupForm() {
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
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {[['Referred', stats.referrals], ['Shortlisted', stats.shortlisted], ['Hired', stats.hired], ['Earned', formatINR(stats.earned)]].map(([l, val], i) => (
            <div key={l} className={cx('rounded-2xl p-4 text-center ring-1', i === 3 ? 'bg-navy-950 text-white ring-navy-950' : 'bg-brand-50 ring-brand-100')}>
              <p className={cx('font-display text-2xl font-semibold', i === 3 ? 'text-brand-300' : 'text-navy-950')}>{val}</p>
              <p className={cx('text-xs font-semibold', i === 3 ? 'text-navy-200' : 'text-navy-500')}>{l}</p>
            </div>
          ))}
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
                    <p className="text-xs text-navy-400">
                      {formatDate(h.at)}
                      {h.status === 'rejected' && ` · Not counted: ${REJECTION_REASONS[h.reason] || 'not eligible'}`}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    {h.status === 'valid' ? <Badge tone={STAGE[h.stage].tone}>{STAGE[h.stage].label}</Badge> : <Badge tone="red">Not counted</Badge>}
                    {h.commission > 0 && <span className="text-xs font-semibold text-emerald-700">{formatINR(h.commission)}</span>}
                    {h.pending && <span className="text-[11px] text-navy-400">Commission being calculated</span>}
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="rounded-2xl bg-navy-50 p-4 text-sm text-navy-500">No referrals yet – share your link to get started.</p>
          )}
        </div>
        <Button variant="ghost" size="sm" onClick={() => setData(null)}>Check another member</Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      {error && <Alert>{error}</Alert>}
      <Input label="Email" type="email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} autoComplete="email" placeholder="The email you joined with" />
      <Input label="Member code" required placeholder="H369-XXXXXX" value={v.code} onChange={(e) => setV({ ...v, code: e.target.value.toUpperCase() })} />
      <Button type="submit" className="w-full" size="lg" loading={loading} icon={Search}>Show my referrals</Button>
    </form>
  );
}

export default function Referrals() {
  const config = usePublicConfig();
  const [tab, setTab] = useState('join');
  const rules = config?.referral;
  const paused = rules && !rules.enabled;

  return (
    <>
      <Seo />
      <section className="relative isolate overflow-hidden bg-navy-950 pb-32 pt-36 text-white">
        <div className="hex-pattern absolute inset-0 -z-10 [mask-image:radial-gradient(ellipse_at_top,black_25%,transparent_75%)]" aria-hidden />
        <div className="absolute -right-32 -top-32 -z-10 h-[34rem] w-[34rem] animate-aurora rounded-full bg-brand-500/30 blur-[120px]" aria-hidden />
        <div className="absolute -bottom-40 -left-20 -z-10 h-96 w-96 animate-aurora rounded-full bg-navy-500/40 blur-[120px] [animation-delay:-6s]" aria-hidden />
        <div className="container-page relative max-w-4xl text-center">
          <span className="mx-auto block w-fit animate-float"><HexIcon icon={Gift} tone="brand" size="lg" className="shadow-glow-lg" /></span>
          <h1 className="mt-8 animate-fade-up text-[42px] font-semibold leading-[1.04] text-white sm:text-6xl lg:text-7xl">Refer great people. <span className="brand-text">Earn commission.</span></h1>
          <p className="mx-auto mt-5 max-w-2xl text-lg text-navy-200">
            Become a member, share your code or link with hospitality talent, and earn commission when someone you referred gets hired.
          </p>
          {!paused && <Button href="#join" variant="brand" size="lg" iconRight={ArrowRight} className="mt-8">Become a member</Button>}
          {paused && <p className="mx-auto mt-6 max-w-md rounded-xl bg-white/10 px-4 py-3 text-sm text-brand-200">Refer &amp; Earn is paused for new members right now. Existing members can still see their referrals.</p>}
        </div>
      </section>

      <section className="container-page relative z-10 -mt-16 grid gap-4 sm:grid-cols-3" aria-label="How Refer & Earn works">
        {[
          [UserPlus, '1. Join', 'Get your own member code and link.'],
          [Send, '2. Share', 'Send it to chefs, bartenders, front office stars…'],
          [Crown, '3. Earn', 'They get hired – you earn commission.'],
        ].map(([Icon, label, text], i) => (
          <Reveal key={label} delay={i * 100}>
            <SpotlightCard className="group card relative h-full rounded-3xl p-7 text-center shadow-lift transition duration-500 hover:-translate-y-1.5">
              <HexIcon icon={Icon} tone={i === 2 ? 'brand' : 'navy'} className="mx-auto group-hover:rotate-[30deg]" />
              <p className="mt-5 font-display text-2xl font-semibold text-navy-950">{label}</p>
              <p className="mt-1 text-sm text-navy-500">{text}</p>
            </SpotlightCard>
          </Reveal>
        ))}
      </section>

      <section id="join" className="container-page max-w-2xl scroll-mt-24 py-20">
        <div className="card rounded-3xl p-6 shadow-lift sm:p-8">
          <div className="mb-6 inline-flex rounded-2xl bg-navy-50 p-1" role="tablist">
            {[['join', 'Become a member'], ['lookup', 'My referrals']].map(([k, l]) => (
              <button key={k} role="tab" type="button" aria-selected={tab === k} onClick={() => setTab(k)} className={cx('rounded-xl px-4 py-2 text-sm font-semibold transition', tab === k ? 'bg-white text-navy-950 shadow-soft' : 'text-navy-500 hover:text-navy-800')}>
                {l}
              </button>
            ))}
          </div>
          {tab === 'join' ? (
            <>
              <h2 className="font-sans text-2xl font-semibold text-navy-950">Want to be a member?</h2>
              <p className="mb-6 mt-1 text-sm text-navy-500">Tell us who you are – it takes 30 seconds.</p>
              {paused ? <Alert tone="info">New members can't join at the moment. Please check back soon.</Alert> : <JoinForm />}
            </>
          ) : (
            <>
              <h2 className="font-sans text-2xl font-semibold text-navy-950">See your referrals</h2>
              <p className="mb-6 mt-1 text-sm text-navy-500">Who applied with your code, how far they got and what you've earned.</p>
              <LookupForm />
            </>
          )}
        </div>

      </section>
    </>
  );
}
