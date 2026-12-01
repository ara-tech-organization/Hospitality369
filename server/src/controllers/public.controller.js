const { z } = require('zod');
const mongoose = require('mongoose');
const JobRole = require('../models/JobRole');
const Application = require('../models/Application');
const Setting = require('../models/Setting');
const { Referrer, Referral, CommissionEntry } = require('../models/Referral');
const { Program, Enquiry } = require('../models/Program');
const storage = require('../services/storage');
const referralService = require('../services/referral.service');
const ApiError = require('../utils/ApiError');
const env = require('../config/env');
const { asyncHandler, normalizeMobile, maskName, clientIp, escapeRegex } = require('../utils/helpers');
const { PROGRAM_MODULES, OTHER_ROLE, OTHER_ROLE_TITLE, CONTACT_TOPICS, PERMISSIONS } = require('../constants');
const realtime = require('../realtime');

/* ----------------------------- validation ----------------------------- */

const name = z
  .string({ error: 'Full name is required' })
  .trim()
  .min(2, 'Enter your full name')
  .max(100, 'Name is too long')
  .regex(/^[\p{L}\p{M}' .-]+$/u, 'Name can only contain letters, spaces, apostrophes and hyphens');

const email = z
  .string({ error: 'Email is required' })
  .trim()
  .toLowerCase()
  .max(254)
  .email('Enter a valid email address');

const mobile = z
  .string({ error: 'Mobile number is required' })
  .trim()
  .regex(/^\+?[0-9 ()-]{7,20}$/, 'Enter a valid mobile number')
  .refine((v) => {
    const digits = v.replace(/\D/g, '').length;
    return digits >= 8 && digits <= 15;
  }, 'Mobile number must contain 8–15 digits');

const objectId = z.string().refine((v) => mongoose.isValidObjectId(v), 'Select a valid option');

const schemas = {
  application: z.object({
    fullName: name,
    email,
    mobile,
    // a listed role id, or "other" when the candidate's role isn't listed
    role: z.union([objectId, z.literal(OTHER_ROLE)], { error: 'Select the role you are applying for' }),
    position: z.string().trim().max(80, 'Keep this under 80 characters').optional().or(z.literal('')),
    consent: z.preprocess((v) => v === true || v === 'true' || v === 'on', z.literal(true, { error: 'Please accept the privacy notice' })),
    referralCode: z.string().trim().toUpperCase().max(20).optional().or(z.literal('')),
    website: z.string().max(0, 'Bot detected').optional().or(z.literal('')), // honeypot
  }).superRefine((v, ctx) => {
    if (v.role === OTHER_ROLE && (!v.position || v.position.length < 2)) {
      ctx.addIssue({ code: 'custom', path: ['position'], message: 'Enter the role or position you are applying for' });
    }
  }),
  join: z.object({
    name,
    email,
    mobile: mobile.optional().or(z.literal('')),
    website: z.string().max(0).optional().or(z.literal('')),
  }),
  lookup: z.object({
    email,
    code: z.string().trim().toUpperCase().min(4, 'Enter your referral code').max(20),
  }),
  enquiry: z.object({
    module: z.enum(PROGRAM_MODULES),
    program: objectId.optional().or(z.literal('')),
    name,
    email,
    mobile: mobile.optional().or(z.literal('')),
    currentRole: z.string().trim().max(100).optional().or(z.literal('')),
    message: z.string().trim().max(1500).optional().or(z.literal('')),
    website: z.string().max(0).optional().or(z.literal('')),
  }),
  contact: z.object({
    name,
    email,
    mobile: mobile.optional().or(z.literal('')),
    company: z.string().trim().max(120).optional().or(z.literal('')),
    topic: z.enum(CONTACT_TOPICS, { error: 'Choose what you would like to talk about' }),
    message: z.string().trim().min(10, 'Tell us a little more (at least 10 characters)').max(1500),
    website: z.string().max(0).optional().or(z.literal('')), // honeypot
  }),
};

/* ------------------------------ handlers ------------------------------ */

const config = asyncHandler(async (_req, res) => {
  const s = await Setting.get();
  res.json({
    success: true,
    config: {
      acceptingApplications: s.applications.accepting,
      maxResumeMb: Math.round(env.storage.maxResumeBytes / 1048576),
      referral: {
        enabled: env.features.referrals && s.referral.enabled,
      },
      contact: s.site,
      contactTopics: CONTACT_TOPICS,
    },
  });
});

const listRoles = asyncHandler(async (_req, res) => {
  const roles = await JobRole.find({ active: true })
    .select('title slug industry description positions')
    .sort({ sortOrder: 1, title: 1 })
    .lean();
  res.json({ success: true, roles });
});

const submitApplication = asyncHandler(async (req, res) => {
  const settings = await Setting.get();
  if (!settings.applications.accepting) {
    throw new ApiError(503, 'We are not accepting new applications right now. Please check back soon.');
  }

  const data = req.body;
  const isOther = data.role === OTHER_ROLE;
  let role = null;
  if (!isOther) {
    role = await JobRole.findOne({ _id: data.role, active: true });
    if (!role) throw ApiError.badRequest('The selected role is no longer available', { fields: { role: 'Select an available role' } });
    // Position is optional for listed roles; if one is sent it must belong to the role
    if (data.position && role.positions.length && !role.positions.includes(data.position)) {
      throw ApiError.badRequest('Select a valid position for this role', { fields: { position: 'Select a valid position' } });
    }
  }
  const roleTitle = isOther ? OTHER_ROLE_TITLE : role.title;
  const appliedFor = isOther ? data.position : role.title;

  const mobileNorm = normalizeMobile(data.mobile);

  // Duplicate prevention: same person + same role within the configured window
  const windowDays = settings.applications.duplicateWindowDays;
  if (windowDays > 0) {
    const since = new Date(Date.now() - windowDays * 86400000);
    const dup = await Application.exists({
      ...(isOther
        ? { role: null, position: new RegExp(`^${escapeRegex(data.position)}$`, 'i') }
        : { role: role._id }),
      createdAt: { $gte: since },
      $or: [{ email: data.email }, { mobile: mobileNorm }],
    });
    if (dup) {
      throw ApiError.conflict(
        `You have already applied for ${appliedFor} recently. Our team is reviewing your application – you can apply for this role again after ${windowDays} days.`
      );
    }
  }

  const key = await storage.save(req.file.buffer, { ext: req.file.ext, mimeType: req.file.mimetype });

  let application;
  try {
    application = await Application.create({
      fullName: data.fullName,
      email: data.email,
      mobile: mobileNorm,
      role: role ? role._id : null,
      roleTitle,
      industry: role ? role.industry : undefined,
      position: data.position || '',
      isOtherRole: isOther,
      consent: true,
      resume: {
        driver: storage.name(),
        key,
        originalName: req.file.originalname.replace(/[^\w.\- ()]/g, '_').slice(0, 150),
        mimeType: req.file.mimetype,
        size: req.file.size,
      },
      statusHistory: [{ status: 'new', note: 'Application submitted', changedByName: 'Candidate' }],
      meta: { ip: clientIp(req), userAgent: String(req.get('user-agent') || '').slice(0, 300) },
    });
  } catch (err) {
    await storage.remove(key);
    throw err;
  }

  // Referral credit (never blocks the application) – only when the programme is switched on
  let referralApplied = false;
  if (env.features.referrals && data.referralCode) {
    try {
      const referral = await referralService.recordReferral(application, data.referralCode);
      referralApplied = referral?.status === 'valid';
    } catch (err) {
      console.error('[referral] failed to record referral', err.message);
    }
  }

  // Live dashboard: everyone refreshes counts; only candidate viewers get the name
  realtime.changed(['applications']);
  realtime.notify(PERMISSIONS.CANDIDATES_VIEW, 'application:created', { id: String(application._id), name: data.fullName, appliedFor });

  res.status(201).json({
    success: true,
    message: `Thank you, ${data.fullName.split(' ')[0]}! Your application for ${appliedFor} has been received.`,
    application: { id: application._id, reference: String(application._id).slice(-8).toUpperCase(), role: roleTitle, position: data.position || roleTitle },
    referralApplied,
  });
});

/* ---------------------------- referrals ---------------------------- */

const joinReferral = asyncHandler(async (req, res) => {
  const settings = await Setting.get();
  if (!settings.referral.enabled) throw new ApiError(503, 'The referral programme is currently paused.');
  // People who have applied for a job with us can't be members (they could otherwise refer themselves in)
  const applied = await Application.exists({
    $or: [{ email: req.body.email.toLowerCase() }, ...(req.body.mobile ? [{ mobile: normalizeMobile(req.body.mobile) }] : [])],
  });
  if (applied) {
    const byEmail = await Application.exists({ email: req.body.email.toLowerCase() });
    const msg = 'You have already applied for a job with us, so you can’t join Refer & Earn.';
    throw ApiError.conflict(msg, { fields: byEmail ? { email: msg } : { mobile: msg } });
  }
  const { referrer, created } = await referralService.enrol({ ...req.body, source: 'signup' });
  if (!created) {
    throw ApiError.conflict('This email is already a member. Use "My referrals" with your code to see your link.', {
      fields: { email: 'This email is already a member' },
    });
  }
  res.status(201).json({
    success: true,
    referrer: { name: referrer.name, code: referrer.code, link: `${env.siteUrl}/recruiting?ref=${referrer.code}` },
  });
});

/** A member checks their own referrals with email + code. Shows counts and commission earned – never the hire amount. */
const lookupReferral = asyncHandler(async (req, res) => {
  const referrer = await Referrer.findOne({ email: req.body.email, code: req.body.code });
  if (!referrer) throw ApiError.notFound('No member matches that email and code');
  if (await referralService.isApplicant(referrer)) {
    throw ApiError.forbidden('You have applied for a job with us, so you are no longer a Refer & Earn member.');
  }
  const [entries, referrals] = await Promise.all([
    CommissionEntry.find({ referrer: referrer._id }).sort({ year: -1, month: -1 }).select('year month commission').lean(),
    Referral.find({ referrer: referrer._id }).sort({ createdAt: -1 }).limit(100).populate('application', 'roleTitle position').lean(),
  ]);
  const valid = referrals.filter((r) => r.status === 'valid');
  res.json({
    success: true,
    referrer: {
      name: referrer.name,
      code: referrer.code,
      link: `${env.siteUrl}/recruiting?ref=${referrer.code}`,
      joinedAt: referrer.createdAt,
    },
    stats: {
      referrals: valid.length,
      shortlisted: valid.filter((r) => r.shortlistedAt).length,
      hired: valid.filter((r) => r.hiredAt).length,
      earned: referralService.money(entries.reduce((sum, e) => sum + e.commission, 0)),
    },
    // commission per month – the hire / total amount itself stays private
    earnings: entries.map((e) => ({ year: e.year, month: e.month, commission: e.commission })),
    history: referrals.map((r) => ({
      candidate: maskName(r.candidateName),
      role: r.application?.position || r.application?.roleTitle || '',
      status: r.status,
      reason: r.rejectionReason,
      stage: r.hiredAt ? 'hired' : r.shortlistedAt ? 'shortlisted' : 'applied',
      at: r.createdAt,
    })),
  });
});

const validateReferralCode = asyncHandler(async (req, res) => {
  const code = String(req.params.code || '').trim().toUpperCase().slice(0, 20);
  const found = await Referrer.findOne({ code, active: true }).select('name email mobile').lean();
  const referrer = found && !(await referralService.isApplicant(found)) ? found : null;
  res.json({ success: true, valid: Boolean(referrer), referrer: referrer ? maskName(referrer.name) : null });
});

/* ----------------------- mentoring / training / coaching ----------------------- */

const listPrograms = asyncHandler(async (req, res) => {
  const filter = { active: true };
  if (PROGRAM_MODULES.includes(req.query.module)) filter.module = req.query.module;
  const programs = await Program.find(filter).sort({ sortOrder: 1, title: 1 }).lean();
  res.json({ success: true, programs });
});

const submitEnquiry = asyncHandler(async (req, res) => {
  const data = req.body;
  let programTitle;
  if (data.program) {
    const program = await Program.findOne({ _id: data.program, module: data.module, active: true });
    if (!program) throw ApiError.badRequest('Selected programme is unavailable', { fields: { program: 'Select a valid programme' } });
    programTitle = program.title;
  }
  const recent = await Enquiry.exists({ email: data.email, module: data.module, createdAt: { $gte: new Date(Date.now() - 86400000) } });
  if (recent) throw ApiError.conflict('We already received your enquiry today – our team will be in touch shortly.');
  await Enquiry.create({
    module: data.module,
    program: data.program || undefined,
    programTitle,
    name: data.name,
    email: data.email,
    mobile: data.mobile ? normalizeMobile(data.mobile) : undefined,
    currentRole: data.currentRole,
    message: data.message,
  });
  realtime.changed(['enquiries'], PERMISSIONS.ENQUIRIES_VIEW);
  realtime.notify(PERMISSIONS.ENQUIRIES_VIEW, 'enquiry:created', { name: data.name, source: data.module });
  res.status(201).json({ success: true, message: 'Thank you! A programme advisor will contact you within 2 working days.' });
});

const submitContact = asyncHandler(async (req, res) => {
  const data = req.body;
  const recent = await Enquiry.countDocuments({ email: data.email, module: 'contact', createdAt: { $gte: new Date(Date.now() - 86400000) } });
  if (recent >= 3) throw ApiError.conflict('We have already received your messages today – our team will reply shortly.');
  await Enquiry.create({
    module: 'contact',
    topic: data.topic,
    company: data.company || undefined,
    name: data.name,
    email: data.email,
    mobile: data.mobile ? normalizeMobile(data.mobile) : undefined,
    message: data.message,
  });
  realtime.changed(['enquiries'], PERMISSIONS.ENQUIRIES_VIEW);
  realtime.notify(PERMISSIONS.ENQUIRIES_VIEW, 'enquiry:created', { name: data.name, source: 'contact', topic: data.topic });
  res.status(201).json({ success: true, message: `Thanks, ${data.name.split(' ')[0]}! Your message is with our team – we'll get back to you soon.` });
});

module.exports = {
  schemas,
  config,
  submitContact,
  listRoles,
  submitApplication,
  joinReferral,
  lookupReferral,
  validateReferralCode,
  listPrograms,
  submitEnquiry,
};
