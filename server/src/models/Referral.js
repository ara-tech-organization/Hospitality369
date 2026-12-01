const mongoose = require('mongoose');

/** A member of the Refer & Earn programme. They share their code / link; commission is paid on hires. */
const referrerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 100 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    mobile: { type: String, trim: true, maxlength: 20 },
    code: { type: String, required: true, unique: true },
    // Personal commission % – null means "use the default % from Settings"
    commissionPercent: { type: Number, min: 0, max: 100, default: null },
    active: { type: Boolean, default: true },
    source: { type: String, enum: ['signup', 'application'], default: 'signup' },
    // Legacy points fields (points programme was replaced by commission) – kept so old data still loads
    totalPoints: { type: Number, default: 0 },
    successfulReferrals: { type: Number, default: 0 },
    adjustments: { type: Array, default: undefined },
  },
  { timestamps: true }
);

/** One referral = one candidate application that used a referral code */
const referralSchema = new mongoose.Schema(
  {
    referrer: { type: mongoose.Schema.Types.ObjectId, ref: 'Referrer', required: true },
    application: { type: mongoose.Schema.Types.ObjectId, ref: 'Application', required: true, unique: true },
    candidateName: String,
    // A given candidate can only ever be credited to one referrer
    candidateEmail: { type: String, required: true, lowercase: true },
    status: { type: String, enum: ['valid', 'rejected'], default: 'valid' },
    rejectionReason: { type: String, enum: ['self_referral', 'already_referred', 'daily_limit', 'inactive_referrer', 'applicant_referrer', 'manual', null], default: null },
    // Milestones reached by the candidate (set once, never cleared)
    shortlistedAt: { type: Date, default: null },
    hiredAt: { type: Date, default: null },
    // Commission: staff enter the hire amount; commission = amount × percent / 100
    hireAmount: { type: Number, min: 0, default: null },
    commissionPercent: { type: Number, min: 0, max: 100, default: null },
    commission: { type: Number, min: 0, default: 0 },
    amountSetBy: { type: String, default: null },
    amountSetAt: { type: Date, default: null },
    // Legacy points fields
    awards: { type: Array, default: undefined },
    pointsAwarded: { type: Number, default: 0 },
  },
  { timestamps: true }
);
referralSchema.index({ candidateEmail: 1 }, { unique: true, partialFilterExpression: { status: 'valid' } });
referralSchema.index({ referrer: 1, createdAt: -1 });
referralSchema.index({ createdAt: -1 });

/**
 * Commission for one referrer for one month. Staff pick the referrer, filter their resumes by month and
 * interview stage, then type the total amount and the % – commission = totalAmount × percent / 100.
 */
const commissionEntrySchema = new mongoose.Schema(
  {
    referrer: { type: mongoose.Schema.Types.ObjectId, ref: 'Referrer', required: true },
    year: { type: Number, required: true, min: 2020, max: 2100 },
    month: { type: Number, required: true, min: 1, max: 12 },
    stage: { type: String, default: 'all' }, // interview-stage filter used when it was worked out
    resumes: { type: Number, default: 0 }, // how many resumes that filter matched
    totalAmount: { type: Number, required: true, min: 0 },
    percent: { type: Number, required: true, min: 0, max: 100 },
    commission: { type: Number, required: true, min: 0 },
    note: { type: String, trim: true, maxlength: 200, default: '' },
    setBy: { type: String, default: null },
  },
  { timestamps: true }
);
commissionEntrySchema.index({ referrer: 1, year: 1, month: 1 }, { unique: true });
commissionEntrySchema.index({ year: 1, month: 1 });

module.exports = {
  Referrer: mongoose.model('Referrer', referrerSchema),
  Referral: mongoose.model('Referral', referralSchema),
  CommissionEntry: mongoose.model('CommissionEntry', commissionEntrySchema),
};
