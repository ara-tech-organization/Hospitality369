const { Referrer, Referral } = require('../models/Referral');
const Setting = require('../models/Setting');
const Application = require('../models/Application');
const { referralCode, normalizeMobile, startOfDay } = require('../utils/helpers');

/** Application status → milestones the referred candidate has reached */
const STATUS_MILESTONES = {
  shortlisted: ['shortlisted'],
  interview: ['shortlisted'],
  offered: ['shortlisted'],
  hired: ['shortlisted', 'hired'],
};

async function uniqueCode() {
  for (let i = 0; i < 10; i += 1) {
    const code = referralCode();
    // eslint-disable-next-line no-await-in-loop
    if (!(await Referrer.exists({ code }))) return code;
  }
  throw new Error('Could not generate a unique referral code');
}

/** Find or create a referrer for this person. Returns { referrer, created } */
async function enrol({ name, email, mobile, source = 'signup' }) {
  const existing = await Referrer.findOne({ email: email.toLowerCase() });
  if (existing) return { referrer: existing, created: false };
  try {
    const referrer = await Referrer.create({
      name,
      email,
      mobile: mobile ? normalizeMobile(mobile) : undefined,
      code: await uniqueCode(),
      source,
    });
    return { referrer, created: true };
  } catch (err) {
    if (err.code !== 11000) throw err;
    return { referrer: await Referrer.findOne({ email: email.toLowerCase() }), created: false };
  }
}

/**
 * Referrers who have also applied for a job (same email or phone). They are not members:
 * hidden from the dashboard lists and totals, and their code no longer credits referrals.
 * (Covers people enrolled before this rule, e.g. by the old "applicants auto-join" behaviour.)
 */
async function applicantReferrerIds() {
  const refs = await Referrer.find().select('email mobile').lean();
  if (!refs.length) return [];
  const emails = refs.map((r) => r.email);
  const mobiles = refs.map((r) => r.mobile && normalizeMobile(r.mobile)).filter(Boolean);
  const [e, m] = await Promise.all([
    Application.distinct('email', { email: { $in: emails } }),
    mobiles.length ? Application.distinct('mobile', { mobile: { $in: mobiles } }) : [],
  ]);
  const es = new Set(e);
  const ms = new Set(m);
  return refs.filter((r) => es.has(r.email) || (r.mobile && ms.has(normalizeMobile(r.mobile)))).map((r) => r._id);
}

async function isApplicant(referrer) {
  const or = [{ email: referrer.email }];
  if (referrer.mobile) or.push({ mobile: normalizeMobile(referrer.mobile) });
  return Boolean(await Application.exists({ $or: or }));
}

/** Round money to 2 decimals */
const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** The % that applies to a referrer: their personal % or the default from Settings */
function effectivePercent(referrer, rules) {
  return referrer?.commissionPercent ?? rules?.commissionPercent ?? 0;
}

/** Mark milestones as reached – each one is stamped only once (safe under concurrent updates) */
async function markMilestones(referralId, milestones) {
  const now = new Date();
  for (const m of milestones) {
    const field = m === 'hired' ? 'hiredAt' : 'shortlistedAt';
    // eslint-disable-next-line no-await-in-loop
    await Referral.updateOne({ _id: referralId, [field]: null }, { $set: { [field]: now } });
  }
}

/**
 * Called after an application is created with a referral code.
 * Applies fair-play checks. Returns the Referral document or null.
 */
async function recordReferral(application, code) {
  const settings = await Setting.get();
  const rules = settings.referral;
  if (!rules.enabled || !code) return null;

  const referrer = await Referrer.findOne({ code: String(code).trim().toUpperCase() });
  if (!referrer) return null;

  application.referral = { code: referrer.code, referrer: referrer._id };
  await application.save();

  let rejectionReason = null;
  const sameEmail = referrer.email === application.email;
  const sameMobile = referrer.mobile && normalizeMobile(referrer.mobile) === normalizeMobile(application.mobile);

  if (!referrer.active) rejectionReason = 'inactive_referrer';
  else if (sameEmail || sameMobile) rejectionReason = 'self_referral';
  else if (await isApplicant(referrer)) rejectionReason = 'applicant_referrer';
  else if (await Referral.exists({ candidateEmail: application.email, status: 'valid' })) rejectionReason = 'already_referred';
  else {
    const today = await Referral.countDocuments({ referrer: referrer._id, status: 'valid', createdAt: { $gte: startOfDay() } });
    if (today >= rules.maxReferralsPerDay) rejectionReason = 'daily_limit';
  }

  const base = { referrer: referrer._id, application: application._id, candidateName: application.fullName, candidateEmail: application.email };
  try {
    return await Referral.create({ ...base, status: rejectionReason ? 'rejected' : 'valid', rejectionReason });
  } catch (err) {
    if (err.code !== 11000) throw err;
    // Race: another valid referral for this candidate was created concurrently
    return Referral.create({ ...base, status: 'rejected', rejectionReason: 'already_referred' });
  }
}

/** Called when an application status changes – records shortlist / hire milestones */
async function onStatusChange(application, status) {
  const milestones = STATUS_MILESTONES[status];
  if (!milestones) return;
  const referral = await Referral.findOne({ application: application._id, status: 'valid' }).select('_id').lean();
  if (referral) await markMilestones(referral._id, milestones);
}

module.exports = { enrol, recordReferral, onStatusChange, effectivePercent, money, applicantReferrerIds, isApplicant, STATUS_MILESTONES };
