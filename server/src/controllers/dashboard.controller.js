const Application = require('../models/Application');
const JobRole = require('../models/JobRole');
const { Referrer, Referral, CommissionEntry } = require('../models/Referral');
const { Enquiry } = require('../models/Program');
const { asyncHandler, startOfDay, startOfWeek } = require('../utils/helpers');
const { PERMISSIONS, APPLICATION_STATUSES } = require('../constants');

const TREND_DAYS = 30;
const DAY = 86400000;
/** Management figures are counted by Indian calendar months */
const TZ = 'Asia/Kolkata';
const OFF = 330 * 60000;
const istMonthStart = (y, m) => new Date(Date.UTC(y, m, 1) - OFF); // m may be negative / > 11
const STALE_DAYS = 3;

/** Count applications that became "hired" between two dates (by the hired event in their history) */
const hiresBetween = (from, to) => Application.aggregate([
  { $unwind: '$statusHistory' },
  { $match: { 'statusHistory.status': 'hired', 'statusHistory.at': { $gte: from, $lt: to } } },
  { $group: { _id: '$_id' } },
  { $count: 'n' },
]).then((r) => r[0]?.n || 0);

const pct = (a, b) => (b ? Math.round(((a - b) / b) * 100) : null);

const overview = asyncHandler(async (req, res) => {
  const now = new Date();
  const today = startOfDay();
  const week = startOfWeek();
  const trendStart = new Date(today);
  trendStart.setDate(trendStart.getDate() - (TREND_DAYS - 1));
  const prevWeekStart = new Date(week);
  prevWeekStart.setDate(prevWeekStart.getDate() - 7);

  const ist = new Date(now.getTime() + OFF);
  const Y = ist.getUTCFullYear();
  const M = ist.getUTCMonth();
  const monthStart = istMonthStart(Y, M);
  const lastMonthStart = istMonthStart(Y, M - 1);
  // "same point last month" so a half-finished month is compared fairly
  const lastMonthToDate = new Date(Math.min(lastMonthStart.getTime() + (now - monthStart), monthStart.getTime()));
  const sixMonthsStart = istMonthStart(Y, M - 5);
  const ninetyDays = new Date(now - 90 * DAY);
  const staleBefore = new Date(now - STALE_DAYS * DAY);
  const perms = req.user.effectivePermissions();

  const [
    total, todayCount, weekCount, prevWeekCount, distinctCandidates, byRole, byStatus, trendRaw, activeRoles, totalRoles,
    referrers, validReferrals, newEnquiries,
    appsThisMonth, appsLastMonthToDate, hiresThisMonth, hiresLastMonthToDate,
    monthlyApps, monthlyHires, timeToHire, stale, oldestNew, byIndustry, recentRoleIds, referredThisMonth,
  ] = await Promise.all([
    Application.countDocuments(),
    Application.countDocuments({ createdAt: { $gte: today } }),
    Application.countDocuments({ createdAt: { $gte: week } }),
    Application.countDocuments({ createdAt: { $gte: prevWeekStart, $lt: week } }),
    Application.distinct('email').then((a) => a.length),
    Application.aggregate([
      { $group: { _id: '$role', title: { $last: '$roleTitle' }, count: { $sum: 1 }, hired: { $sum: { $cond: [{ $eq: ['$status', 'hired'] }, 1, 0] } } } },
      { $sort: { count: -1 } },
      { $limit: 8 },
    ]),
    Application.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    Application.aggregate([
      { $match: { createdAt: { $gte: trendStart } } },
      { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone } }, count: { $sum: 1 } } },
    ]),
    JobRole.find({ active: true }).select('title industry').sort({ sortOrder: 1, title: 1 }).lean(),
    JobRole.countDocuments(),
    Referrer.countDocuments(),
    Referral.countDocuments({ status: 'valid' }),
    Enquiry.countDocuments({ status: 'new' }),
    // month on month
    Application.countDocuments({ createdAt: { $gte: monthStart } }),
    Application.countDocuments({ createdAt: { $gte: lastMonthStart, $lt: lastMonthToDate } }),
    hiresBetween(monthStart, new Date(now.getTime() + 1)),
    hiresBetween(lastMonthStart, lastMonthToDate),
    // last 6 months
    Application.aggregate([
      { $match: { createdAt: { $gte: sixMonthsStart } } },
      { $group: { _id: { y: { $year: { date: '$createdAt', timezone: TZ } }, m: { $month: { date: '$createdAt', timezone: TZ } } }, count: { $sum: 1 } } },
    ]),
    Application.aggregate([
      { $unwind: '$statusHistory' },
      { $match: { 'statusHistory.status': 'hired', 'statusHistory.at': { $gte: sixMonthsStart } } },
      { $group: { _id: '$_id', at: { $min: '$statusHistory.at' } } },
      { $group: { _id: { y: { $year: { date: '$at', timezone: TZ } }, m: { $month: { date: '$at', timezone: TZ } } }, count: { $sum: 1 } } },
    ]),
    // average days from application to hire (hires in the last 180 days)
    Application.aggregate([
      { $unwind: '$statusHistory' },
      { $match: { 'statusHistory.status': 'hired' } },
      { $group: { _id: '$_id', hiredAt: { $min: '$statusHistory.at' }, createdAt: { $first: '$createdAt' } } },
      { $match: { hiredAt: { $gte: new Date(now - 180 * DAY) } } },
      { $group: { _id: null, days: { $avg: { $divide: [{ $subtract: ['$hiredAt', '$createdAt'] }, DAY] } }, n: { $sum: 1 } } },
    ]),
    Application.countDocuments({ status: 'new', createdAt: { $lt: staleBefore } }),
    Application.findOne({ status: 'new' }).sort({ createdAt: 1 }).select('createdAt').lean(),
    Application.aggregate([
      { $match: { createdAt: { $gte: ninetyDays } } },
      { $group: { _id: { $ifNull: ['$industry', 'other'] }, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]),
    Application.distinct('role', { createdAt: { $gte: new Date(now - 30 * DAY) } }),
    Referral.countDocuments({ status: 'valid', createdAt: { $gte: monthStart } }),
  ]);

  // Fill gaps so the daily trend line is continuous
  const map = Object.fromEntries(trendRaw.map((t) => [t._id, t.count]));
  const trend = [];
  for (let i = 0; i < TREND_DAYS; i += 1) {
    const d = new Date(trendStart);
    d.setDate(d.getDate() + i);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    trend.push({ date: key, count: map[key] || 0 });
  }

  const months = Array.from({ length: 6 }, (_, i) => {
    const d = new Date(Date.UTC(Y, M - 5 + i, 1));
    const y = d.getUTCFullYear();
    const m = d.getUTCMonth() + 1;
    const find = (list) => list.find((x) => x._id.y === y && x._id.m === m)?.count || 0;
    return { year: y, month: m, applications: find(monthlyApps), hires: find(monthlyHires) };
  });

  const statusMap = Object.fromEntries(byStatus.map((s) => [s._id, s.count]));
  const recentRoles = new Set(recentRoleIds.map(String));
  const idleRoles = activeRoles.filter((r) => !recentRoles.has(String(r._id)));

  let recent = null;
  if (perms.includes(PERMISSIONS.CANDIDATES_VIEW)) {
    recent = await Application.find().select('fullName email roleTitle position status createdAt').sort({ createdAt: -1 }).limit(6).lean();
  }
  // money is only shown to people who manage referrals
  let commissionThisMonth = null;
  if (perms.includes(PERMISSIONS.REFERRALS_MANAGE)) {
    const [c] = await CommissionEntry.aggregate([{ $match: { year: Y, month: M + 1 } }, { $group: { _id: null, total: { $sum: '$commission' } } }]);
    commissionThisMonth = Math.round((c?.total || 0) * 100) / 100;
  }

  res.json({
    success: true,
    stats: {
      total,
      today: todayCount,
      thisWeek: weekCount,
      lastWeek: prevWeekCount,
      candidates: distinctCandidates,
      hired: statusMap.hired || 0,
      activeRoles: activeRoles.length,
      totalRoles,
      referrers,
      validReferrals,
      newEnquiries,
    },
    management: {
      month: { year: Y, month: M + 1 },
      applications: { thisMonth: appsThisMonth, lastMonthToDate: appsLastMonthToDate, change: pct(appsThisMonth, appsLastMonthToDate) },
      hires: { thisMonth: hiresThisMonth, lastMonthToDate: hiresLastMonthToDate, change: pct(hiresThisMonth, hiresLastMonthToDate) },
      hireRate: total ? Math.round(((statusMap.hired || 0) / total) * 1000) / 10 : 0,
      timeToHire: timeToHire[0] ? { days: Math.round(timeToHire[0].days * 10) / 10, hires: timeToHire[0].n } : null,
      stale: { count: stale, days: STALE_DAYS, oldest: oldestNew?.createdAt || null },
      idleRoles: { count: idleRoles.length, titles: idleRoles.slice(0, 4).map((r) => r.title) },
      byIndustry: byIndustry.map((x) => ({ industry: x._id, count: x.count })),
      referrals: { thisMonth: referredThisMonth, share: appsThisMonth ? Math.round((referredThisMonth / appsThisMonth) * 100) : 0, commissionThisMonth },
      months,
    },
    byRole: byRole.map((r) => ({ roleId: r._id, title: r.title, count: r.count, hired: r.hired })),
    byStatus: APPLICATION_STATUSES.map((s) => ({ status: s, count: statusMap[s] || 0 })),
    trend,
    roles: activeRoles,
    recent,
  });
});

module.exports = { overview };
