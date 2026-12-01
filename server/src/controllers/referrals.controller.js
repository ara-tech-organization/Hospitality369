/**
 * Refer & Earn – dashboard.
 * Resumes are counted per referrer by month and interview stage; commission is entered per referrer per month
 * (total amount × % typed by staff).
 */
const { z } = require('zod');
const mongoose = require('mongoose');
const { Referrer, Referral, CommissionEntry } = require('../models/Referral');
const Application = require('../models/Application');
const { APPLICATION_STATUSES } = require('../constants');
const { audit } = require('../services/audit.service');
const { money, applicantReferrerIds, isApplicant } = require('../services/referral.service');
const ApiError = require('../utils/ApiError');
const { asyncHandler, escapeRegex, paging } = require('../utils/helpers');

/** Months are counted in Indian time, by the date the referred resume was received */
const TZ = 'Asia/Kolkata';
const TZ_OFFSET_MIN = 330;

const percent = z.coerce
  .number({ error: 'Enter the commission %' })
  .min(0, 'Cannot be below 0%')
  .max(100, 'Cannot be above 100%')
  .refine((v) => Number.isInteger(Math.round(v * 1e6) / 1e4), 'Use at most 2 decimal places');

const schemas = {
  toggle: z.object({ active: z.boolean() }),
  entry: z.object({
    year: z.coerce.number().int().min(2020).max(2100),
    month: z.coerce.number({ error: 'Pick a month' }).int().min(1, 'Pick a month').max(12, 'Pick a month'),
    stage: z.enum(['all', ...APPLICATION_STATUSES]).default('all'),
    totalAmount: z.coerce.number({ error: 'Enter the total amount' }).min(1, 'Enter an amount above 0').max(1000000000, 'That amount is too large'),
    percent,
    note: z.string().trim().max(200).optional().or(z.literal('')),
  }),
};

/* ------------------------------ helpers ------------------------------ */

/** Start of a month in Indian time, as a UTC Date */
const istDate = (year, monthIndex) => new Date(Date.UTC(year, monthIndex, 1) - TZ_OFFSET_MIN * 60000);
const nowYear = () => new Date(Date.now() + TZ_OFFSET_MIN * 60000).getUTCFullYear();

function period(query) {
  const year = Math.min(2100, Math.max(2020, parseInt(query.year, 10) || nowYear()));
  const month = Math.min(12, Math.max(0, parseInt(query.month, 10) || 0)); // 0 = whole year
  return {
    year,
    month,
    from: month ? istDate(year, month - 1) : istDate(year, 0),
    to: month ? istDate(year, month) : istDate(year + 1, 0),
    yearFrom: istDate(year, 0),
    yearTo: istDate(year + 1, 0),
  };
}
const entryMatch = (p) => (p.month ? { year: p.year, month: p.month } : { year: p.year });
const stageOf = (q) => (APPLICATION_STATUSES.includes(q) ? q : 'all');

const isSet = (f) => ({ $ne: [{ $ifNull: [f, null] }, null] });
const COUNTS = {
  resumes: { $sum: 1 },
  shortlisted: { $sum: { $cond: [isSet('$shortlistedAt'), 1, 0] } },
  hired: { $sum: { $cond: [isSet('$hiredAt'), 1, 0] } },
};
const ZERO = { resumes: 0, shortlisted: 0, hired: 0, amount: 0, commission: 0 };

/** Jan–Dec: resume counts (by date received) + commission entered, for a year (optionally one referrer) */
async function monthTotals(p, { referrerId, exclude = [] } = {}) {
  const match = { status: 'valid', createdAt: { $gte: p.yearFrom, $lt: p.yearTo } };
  const eMatch = { year: p.year };
  if (referrerId) { match.referrer = referrerId; eMatch.referrer = referrerId; }
  else if (exclude.length) { match.referrer = { $nin: exclude }; eMatch.referrer = { $nin: exclude }; }
  const [counts, money_] = await Promise.all([
    Referral.aggregate([{ $match: match }, { $group: { _id: { $month: { date: '$createdAt', timezone: TZ } }, ...COUNTS } }]),
    CommissionEntry.aggregate([{ $match: eMatch }, { $group: { _id: '$month', amount: { $sum: '$totalAmount' }, commission: { $sum: '$commission' } } }]),
  ]);
  return Array.from({ length: 12 }, (_, i) => {
    const c = counts.find((r) => r._id === i + 1) || {};
    const m = money_.find((r) => r._id === i + 1) || {};
    return { month: i + 1, resumes: c.resumes || 0, shortlisted: c.shortlisted || 0, hired: c.hired || 0, amount: money(m.amount), commission: money(m.commission) };
  });
}

function sumMonths(months, month) {
  const list = month ? [months[month - 1]] : months;
  const t = list.reduce((acc, m) => { for (const k of Object.keys(ZERO)) acc[k] += m[k]; return acc; }, { ...ZERO });
  return { ...t, amount: money(t.amount), commission: money(t.commission) };
}

async function yearsAvailable() {
  const first = await Referrer.findOne().sort({ createdAt: 1 }).select('createdAt').lean();
  const now = nowYear();
  const start = first ? new Date(first.createdAt.getTime() + TZ_OFFSET_MIN * 60000).getUTCFullYear() : now;
  return Array.from({ length: now - start + 1 }, (_, i) => now - i);
}

/** Valid referrals of the period, joined with the application, optionally filtered by interview stage */
const resumesPipeline = (match, stage) => [
  { $match: match },
  { $lookup: { from: Application.collection.name, localField: 'application', foreignField: '_id', as: 'app', pipeline: [{ $project: { status: 1, roleTitle: 1, position: 1 } }] } },
  { $unwind: { path: '$app', preserveNullAndEmptyArrays: true } },
  ...(stage !== 'all' ? [{ $match: { 'app.status': stage } }] : []),
];

/* ------------------------------ overview + Referrers tab ------------------------------ */

const SORTS = { commission: 'stats.commission', amount: 'stats.amount', resumes: 'stats.resumes', shortlisted: 'stats.shortlisted', hired: 'stats.hired', name: 'nameLower', joined: 'createdAt' };

/**
 * Month-wise referrer report (Referrers tab) + page totals and Jan–Dec counts.
 * Query: year, month (0 = whole year), search, sort, dir, activity (active|hired), page, limit
 */
const report = asyncHandler(async (req, res) => {
  const p = period(req.query);
  const { page, limit, skip } = paging(req.query, { defaultLimit: 10 });
  const exclude = await applicantReferrerIds(); // job applicants are not referrers

  const match = { _id: { $nin: exclude } };
  if (req.query.search) {
    const rx = new RegExp(escapeRegex(String(req.query.search).slice(0, 80)), 'i');
    match.$or = [{ name: rx }, { email: rx }, { code: rx }, { mobile: rx }];
  }
  const sortKey = SORTS[req.query.sort] || SORTS.commission;
  const dir = req.query.dir === 'asc' ? 1 : -1;
  const activity = {};
  if (req.query.activity === 'active') activity['stats.resumes'] = { $gt: 0 };
  if (req.query.activity === 'hired') activity['stats.hired'] = { $gt: 0 };

  const [agg, months, blocked, members, years] = await Promise.all([
    Referrer.aggregate([
      { $match: match },
      {
        $lookup: {
          from: Referral.collection.name,
          let: { rid: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$referrer', '$$rid'] }, status: 'valid', createdAt: { $gte: p.from, $lt: p.to } } },
            { $group: { _id: null, ...COUNTS } },
          ],
          as: 'counts',
        },
      },
      {
        $lookup: {
          from: CommissionEntry.collection.name,
          let: { rid: '$_id' },
          pipeline: [
            { $match: { $expr: { $eq: ['$referrer', '$$rid'] }, ...entryMatch(p) } },
            { $group: { _id: null, amount: { $sum: '$totalAmount' }, commission: { $sum: '$commission' } } },
          ],
          as: 'money',
        },
      },
      {
        $addFields: {
          stats: {
            resumes: { $ifNull: [{ $first: '$counts.resumes' }, 0] },
            shortlisted: { $ifNull: [{ $first: '$counts.shortlisted' }, 0] },
            hired: { $ifNull: [{ $first: '$counts.hired' }, 0] },
            amount: { $ifNull: [{ $first: '$money.amount' }, 0] },
            commission: { $ifNull: [{ $first: '$money.commission' }, 0] },
          },
          nameLower: { $toLower: '$name' },
        },
      },
      { $match: activity },
      { $sort: { [sortKey]: dir, createdAt: -1, _id: 1 } },
      {
        $facet: {
          items: [{ $skip: skip }, { $limit: limit }, { $project: { counts: 0, money: 0, nameLower: 0, adjustments: 0 } }],
          total: [{ $count: 'n' }],
        },
      },
    ]),
    monthTotals(p, { exclude }),
    Referral.countDocuments({ status: 'rejected', referrer: { $nin: exclude }, createdAt: { $gte: p.from, $lt: p.to } }),
    Referrer.countDocuments({ _id: { $nin: exclude } }),
    yearsAvailable(),
  ]);

  const total = agg[0]?.total[0]?.n || 0;
  res.json({
    success: true,
    period: { year: p.year, month: p.month },
    years,
    totals: { ...sumMonths(months, p.month), blocked, members },
    months,
    items: (agg[0]?.items || []).map((r) => ({ ...r, stats: { ...r.stats, amount: money(r.stats.amount), commission: money(r.stats.commission) } })),
    pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) },
  });
});

/* ------------------------------ Referrals tab ------------------------------ */

/**
 * Referrer picker: every referrer with how many of their resumes match the month + interview stage,
 * and the commission entered for that month. Query: year, month, stage, search
 */
const picker = asyncHandler(async (req, res) => {
  const p = period(req.query);
  const stage = stageOf(req.query.stage);
  const exclude = await applicantReferrerIds();
  const match = { _id: { $nin: exclude } };
  if (req.query.search) {
    const rx = new RegExp(escapeRegex(String(req.query.search).slice(0, 80)), 'i');
    match.$or = [{ name: rx }, { email: rx }, { code: rx }, { mobile: rx }];
  }
  const [referrers, counts, entries] = await Promise.all([
    Referrer.find(match).select('name code email mobile active createdAt').lean(),
    Referral.aggregate([
      ...resumesPipeline({ status: 'valid', referrer: { $nin: exclude }, createdAt: { $gte: p.from, $lt: p.to } }, stage),
      { $group: { _id: '$referrer', count: { $sum: 1 } } },
    ]),
    CommissionEntry.aggregate([
      { $match: { ...entryMatch(p), referrer: { $nin: exclude } } },
      { $group: { _id: '$referrer', commission: { $sum: '$commission' } } },
    ]),
  ]);
  const countOf = new Map(counts.map((c) => [String(c._id), c.count]));
  const commissionOf = new Map(entries.map((e) => [String(e._id), money(e.commission)]));
  const items = referrers
    .map((r) => ({ ...r, count: countOf.get(String(r._id)) || 0, commission: commissionOf.get(String(r._id)) || 0 }))
    .sort((a, b) => b.count - a.count || b.commission - a.commission || a.name.localeCompare(b.name));
  res.json({ success: true, period: { year: p.year, month: p.month }, stage, items, totalResumes: items.reduce((s, r) => s + r.count, 0) });
});

const RESUME_SORTS = { newest: { createdAt: -1 }, oldest: { createdAt: 1 }, name: { candidateName: 1 } };

/**
 * One referrer's resumes for the month + interview stage, the count per stage, and the commission entry.
 * Query: year, month, stage, sort (newest|oldest|name), validity (valid|rejected|all)
 */
const referrerResumes = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound('Referrer not found');
  const referrer = await Referrer.findById(req.params.id).select('-adjustments').lean();
  if (!referrer) throw ApiError.notFound('Referrer not found');
  if (await isApplicant(referrer)) throw ApiError.notFound('This person has applied for a job, so they are not a referrer');
  const p = period(req.query);
  const stage = stageOf(req.query.stage);
  const base = { referrer: referrer._id, createdAt: { $gte: p.from, $lt: p.to } };

  const [resumes, stageCounts, blocked, entry, entries, perMonth] = await Promise.all([
    Referral.aggregate([
      ...resumesPipeline({ ...base, status: 'valid' }, stage),
      { $sort: RESUME_SORTS[req.query.sort] || RESUME_SORTS.newest },
      { $project: { candidateName: 1, candidateEmail: 1, createdAt: 1, shortlistedAt: 1, hiredAt: 1, application: '$app' } },
    ]),
    Referral.aggregate([
      ...resumesPipeline({ ...base, status: 'valid' }, 'all'),
      { $group: { _id: { $ifNull: ['$app.status', 'deleted'] }, count: { $sum: 1 } } },
    ]),
    Referral.find({ ...base, status: 'rejected' }).sort({ createdAt: -1 }).select('candidateName candidateEmail createdAt rejectionReason').lean(),
    p.month ? CommissionEntry.findOne({ referrer: referrer._id, year: p.year, month: p.month }).lean() : null,
    CommissionEntry.find({ referrer: referrer._id, year: p.year }).sort({ month: 1 }).lean(),
    // this referrer's resumes per month of the year (same interview-stage filter) – for the Month dropdown
    Referral.aggregate([
      ...resumesPipeline({ referrer: referrer._id, status: 'valid', createdAt: { $gte: p.yearFrom, $lt: p.yearTo } }, stage),
      { $group: { _id: { $month: { date: '$createdAt', timezone: TZ } }, count: { $sum: 1 } } },
    ]),
  ]);
  const byStage = Object.fromEntries(stageCounts.map((s) => [s._id, s.count]));
  const monthCounts = Array.from({ length: 12 }, (_, i) => perMonth.find((x) => x._id === i + 1)?.count || 0);
  res.json({
    success: true,
    referrer,
    period: { year: p.year, month: p.month },
    stage,
    count: resumes.length,
    stageCounts: { all: stageCounts.reduce((s, x) => s + x.count, 0), ...byStage },
    resumes,
    blocked,
    entry,
    entries,
    yearCommission: money(entries.reduce((s, e) => s + e.commission, 0)),
    monthCounts,
  });
});

/** Save the commission for a referrer for one month (creates or replaces it). Commission = total × % / 100 */
const saveEntry = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound('Referrer not found');
  const referrer = await Referrer.findById(req.params.id);
  if (!referrer) throw ApiError.notFound('Referrer not found');
  if (await isApplicant(referrer)) throw ApiError.badRequest('This person has applied for a job, so they cannot earn commission');
  const { year, month, stage, totalAmount, percent: pct, note } = req.body;
  const p = period({ year, month });
  const [counted] = await Referral.aggregate([
    ...resumesPipeline({ referrer: referrer._id, status: 'valid', createdAt: { $gte: p.from, $lt: p.to } }, stage),
    { $count: 'n' },
  ]);
  const commission = money((totalAmount * pct) / 100);
  const entry = await CommissionEntry.findOneAndUpdate(
    { referrer: referrer._id, year, month },
    { $set: { stage, resumes: counted?.n || 0, totalAmount: money(totalAmount), percent: pct, commission, note: note || '', setBy: req.user.name } },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
  );
  await audit(req, 'referral.commission_saved', {
    entity: 'Referrer',
    entityId: referrer._id,
    summary: `Commission for ${referrer.name}, ${year}-${String(month).padStart(2, '0')}: ₹${entry.totalAmount} × ${pct}% = ₹${commission}`,
    metadata: { year, month, stage, resumes: entry.resumes, totalAmount: entry.totalAmount, percent: pct, commission },
  });
  res.json({ success: true, entry });
});

/** Remove a month's commission entry */
const deleteEntry = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound('Referrer not found');
  const year = parseInt(req.query.year, 10);
  const month = parseInt(req.query.month, 10);
  const entry = await CommissionEntry.findOneAndDelete({ referrer: req.params.id, year, month });
  if (!entry) throw ApiError.notFound('No commission saved for that month');
  await audit(req, 'referral.commission_removed', { entity: 'Referrer', entityId: entry.referrer, summary: `Removed commission ₹${entry.commission} for ${year}-${String(month).padStart(2, '0')}` });
  res.json({ success: true });
});

/* ------------------------------ member details drawer ------------------------------ */

const getReferrer = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw ApiError.notFound('Referrer not found');
  const referrer = await Referrer.findById(req.params.id).select('-adjustments').lean();
  if (!referrer) throw ApiError.notFound('Referrer not found');
  if (await isApplicant(referrer)) throw ApiError.notFound('This person has applied for a job, so they are not a referrer');
  const p = period(req.query);
  const [months, valid, earned] = await Promise.all([
    monthTotals(p, { referrerId: referrer._id }),
    Referral.find({ referrer: referrer._id, status: 'valid' }).select('shortlistedAt hiredAt').lean(),
    CommissionEntry.aggregate([{ $match: { referrer: referrer._id } }, { $group: { _id: null, amount: { $sum: '$totalAmount' }, commission: { $sum: '$commission' } } }]),
  ]);
  res.json({
    success: true,
    referrer,
    year: p.year,
    months,
    allTime: {
      resumes: valid.length,
      shortlisted: valid.filter((r) => r.shortlistedAt).length,
      hired: valid.filter((r) => r.hiredAt).length,
      amount: money(earned[0]?.amount),
      commission: money(earned[0]?.commission),
    },
  });
});

const toggleReferrer = asyncHandler(async (req, res) => {
  const referrer = await Referrer.findByIdAndUpdate(req.params.id, { active: req.body.active }, { new: true });
  if (!referrer) throw ApiError.notFound('Referrer not found');
  await audit(req, referrer.active ? 'referral.referrer_activated' : 'referral.referrer_suspended', {
    entity: 'Referrer',
    entityId: referrer._id,
    summary: `${referrer.active ? 'Re-activated' : 'Suspended'} referrer ${referrer.email}`,
  });
  res.json({ success: true, referrer });
});

/** Manually block a referral (e.g. fraud) – it no longer counts */
const rejectReferral = asyncHandler(async (req, res) => {
  const referral = await Referral.findOneAndUpdate({ _id: req.params.id, status: 'valid' }, { status: 'rejected', rejectionReason: 'manual' }, { new: true });
  if (!referral) throw ApiError.notFound('Valid referral not found');
  await audit(req, 'referral.rejected', { entity: 'Referral', entityId: referral._id, summary: `Blocked referral of ${referral.candidateEmail}` });
  res.json({ success: true });
});

module.exports = { schemas, report, picker, referrerResumes, saveEntry, deleteEntry, getReferrer, toggleReferrer, rejectReferral };
