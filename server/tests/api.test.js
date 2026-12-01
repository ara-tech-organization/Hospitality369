/* Integration tests – run with `npm test` (uses a separate *_test database) */
process.env.NODE_ENV = 'test';
process.env.FEATURE_REFERRALS = 'true'; // this suite also covers the (currently switched-off) referral programme
process.env.LOCAL_STORAGE_DIR = 'storage/test-resumes';

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const request = require('supertest');

const env = require('../src/config/env');
const { connectDB } = require('../src/config/db');
const app = require('../src/app');
const User = require('../src/models/User');
const JobRole = require('../src/models/JobRole');
const Application = require('../src/models/Application');
const { Referrer } = require('../src/models/Referral');
const { PERMISSIONS } = require('../src/constants');

// Tests never touch the real database: local MongoDB by default, override with TEST_MONGODB_URI
const TEST_URI = process.env.TEST_MONGODB_URI || 'mongodb://127.0.0.1:27017/hospitality369_test';
const PDF = Buffer.from('%PDF-1.4\n%test\n%%EOF\n');
const PASSWORD = 'StrongPass123';

let role;
let superAgent;
let limitedAgent;

async function login(email) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ email, password: PASSWORD });
  assert.equal(res.status, 200, res.body.message);
  return agent;
}

const apply = (fields, file = PDF, filename = 'cv.pdf') => {
  const req = request(app).post('/api/public/applications');
  Object.entries(fields).forEach(([k, v]) => req.field(k, v));
  return req.attach('resume', file, { filename, contentType: filename.endsWith('.pdf') ? 'application/pdf' : 'application/msword' });
};

const base = () => ({ fullName: 'Test Candidate', email: 'cand@example.com', mobile: '+44 7700 900123', role: String(role._id), position: 'Head Chef', consent: 'true' });

before(async () => {
  await connectDB(TEST_URI);
  await mongoose.connection.dropDatabase();
  await Promise.all(mongoose.modelNames().map((m) => mongoose.model(m).init()));
  await User.create({ name: 'Super', email: 'super@test.com', password: PASSWORD, role: 'superadmin' });
  await User.create({ name: 'Limited', email: 'limited@test.com', password: PASSWORD, role: 'admin', permissions: [PERMISSIONS.CANDIDATES_VIEW] });
  role = await JobRole.create({ title: 'Chef', slug: 'chef', industry: 'restaurant', positions: ['Head Chef', 'Commis Chef'] });
  await JobRole.create({ title: 'Old Role', slug: 'old-role', industry: 'bar', active: false });
  superAgent = await login('super@test.com');
  limitedAgent = await login('limited@test.com');
});

after(async () => {
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
  fs.rmSync(path.resolve(__dirname, '../storage/test-resumes'), { recursive: true, force: true });
});

describe('public', () => {
  test('lists only active roles', async () => {
    const res = await request(app).get('/api/public/roles');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.roles.map((r) => r.title), ['Chef']);
  });

  test('validates application fields', async () => {
    const res = await apply({ ...base(), email: 'not-an-email', mobile: '12' });
    assert.equal(res.status, 400);
    assert.ok(res.body.details.fields.email);
    assert.ok(res.body.details.fields.mobile);
  });

  test('rejects fake PDF (magic bytes)', async () => {
    const res = await apply(base(), Buffer.from('not really a pdf at all'), 'cv.pdf');
    assert.equal(res.status, 400);
    assert.match(res.body.message, /not a genuine/);
  });

  test('rejects disallowed file types', async () => {
    const res = await request(app)
      .post('/api/public/applications')
      .field(base())
      .attach('resume', Buffer.from('MZ...'), { filename: 'cv.exe', contentType: 'application/octet-stream' });
    assert.equal(res.status, 400);
  });

  test('rejects position not belonging to role', async () => {
    const res = await apply({ ...base(), position: 'Astronaut' });
    assert.equal(res.status, 400);
  });

  test('accepts a valid application and blocks duplicates', async () => {
    const ok = await apply(base());
    assert.equal(ok.status, 201, ok.body.message);
    assert.equal(ok.body.myReferral, undefined, 'applicants are not auto-enrolled in Refer & Earn');
    assert.equal(await Referrer.countDocuments({ email: 'cand@example.com' }), 0);
    const dup = await apply(base());
    assert.equal(dup.status, 409);
  });

  test('position is optional for listed roles', async () => {
    const res = await apply({ ...base(), email: 'nopos@example.com', mobile: '+447700900201', position: '' });
    assert.equal(res.status, 201, res.body.message);
  });

  test('"Others" requires a typed role and is stored without a role id', async () => {
    const missing = await apply({ ...base(), email: 'other1@example.com', mobile: '+447700900301', role: 'other', position: '' });
    assert.equal(missing.status, 400);
    assert.ok(missing.body.details.fields.position);

    const ok = await apply({ ...base(), email: 'other2@example.com', mobile: '+447700900302', role: 'other', position: 'Sommelier' });
    assert.equal(ok.status, 201, ok.body.message);
    assert.match(ok.body.message, /Sommelier/);
    const doc = await Application.findOne({ email: 'other2@example.com' });
    assert.equal(doc.role, null);
    assert.equal(doc.roleTitle, 'Others');
    assert.equal(doc.position, 'Sommelier');

    // same person + same typed role is a duplicate; a different typed role is fine
    const dup = await apply({ ...base(), email: 'other2@example.com', mobile: '+447700900302', role: 'other', position: 'sommelier' });
    assert.equal(dup.status, 409);
    const other = await apply({ ...base(), email: 'other2@example.com', mobile: '+447700900302', role: 'other', position: 'Barista' });
    assert.equal(other.status, 201);
  });

  test('rejects an unknown role value', async () => {
    const res = await apply({ ...base(), email: 'bad@example.com', role: 'not-a-role' });
    assert.equal(res.status, 400);
    assert.ok(res.body.details.fields.role);
  });

  test('contact form validates and stores a contact enquiry', async () => {
    const bad = await request(app).post('/api/public/contact').send({ name: 'A', email: 'x', topic: 'Nope', message: 'hi' });
    assert.equal(bad.status, 400);
    assert.ok(bad.body.details.fields.topic && bad.body.details.fields.message && bad.body.details.fields.email);
    const ok = await request(app).post('/api/public/contact').send({ name: 'Meera Nair', email: 'meera@example.com', company: 'Lotus Hotels', topic: 'Hiring staff', message: 'We need 12 banquet servers for December.' });
    assert.equal(ok.status, 201);
    const list = await superAgent.get('/api/enquiries').query({ module: 'contact' });
    assert.equal(list.status, 200);
    assert.equal(list.body.items[0].topic, 'Hiring staff');
    assert.equal(list.body.items[0].company, 'Lotus Hotels');
  });

  test('links referred applications and blocks self-referral; join needs no phone', async () => {
    const join = await request(app).post('/api/public/referrals/join').send({ name: 'Ref Errer', email: 'ref@example.com' });
    assert.equal(join.status, 201);
    const { code } = join.body.referrer;

    const res = await apply({ ...base(), email: 'friend@example.com', mobile: '+447700900999', referralCode: code });
    assert.equal(res.status, 201);
    assert.equal(res.body.referralApplied, true);

    // self-referral: a member applying with their own code is not credited (and, having applied, stops being a member)
    const selfCode = (await request(app).post('/api/public/referrals/join').send({ name: 'Self Referrer', email: 'self@example.com' })).body.referrer.code;
    const self = await apply({ ...base(), email: 'self@example.com', mobile: '+447700900555', referralCode: selfCode });
    assert.equal(self.body.referralApplied, false);

    // people who applied for a job can't become members – by email or by phone
    const applicant = await request(app).post('/api/public/referrals/join').send({ name: 'Friend Person', email: 'friend@example.com' });
    assert.equal(applicant.status, 409);
    assert.match(applicant.body.message, /already applied/);
    const byPhone = await request(app).post('/api/public/referrals/join').send({ name: 'New Person', email: 'new.person@example.com', mobile: '+44 7700 900999' });
    assert.equal(byPhone.status, 409);

    const again = await request(app).post('/api/public/referrals/join').send({ name: 'Ref Errer', email: 'REF@example.com' });
    assert.equal(again.status, 409);

    const lookup = await request(app).post('/api/public/referrals/lookup').send({ email: 'ref@example.com', code });
    assert.equal(lookup.status, 200);
    assert.deepEqual(lookup.body.stats, { referrals: 1, shortlisted: 0, hired: 0 });
    assert.equal(lookup.body.history.length, 1);
  });
});

describe('auth & RBAC', () => {
  test('dashboard requires authentication', async () => {
    const res = await request(app).get('/api/applications');
    assert.equal(res.status, 401);
  });

  test('wrong password gives generic error', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: 'super@test.com', password: 'nope' });
    assert.equal(res.status, 401);
    assert.equal(res.body.message, 'Invalid email or password');
  });

  test('limited admin can list but not download, export or manage', async () => {
    const list = await limitedAgent.get('/api/applications');
    assert.equal(list.status, 200);
    const id = list.body.items[0]._id;
    assert.equal((await limitedAgent.get(`/api/applications/${id}/resume`)).status, 403);
    assert.equal((await limitedAgent.get('/api/applications/export')).status, 403);
    assert.equal((await limitedAgent.post('/api/roles').send({ title: 'X', industry: 'bar' })).status, 403);
    assert.equal((await limitedAgent.get('/api/admins')).status, 403);
    assert.equal((await limitedAgent.patch(`/api/applications/${id}/status`).send({ status: 'hired' })).status, 403);
  });

  test('permission changes apply immediately', async () => {
    const limited = await User.findOne({ email: 'limited@test.com' });
    const res = await superAgent.patch(`/api/admins/${limited._id}`).send({ permissions: [PERMISSIONS.CANDIDATES_VIEW, PERMISSIONS.RESUMES_DOWNLOAD] });
    assert.equal(res.status, 200);
    const list = await limitedAgent.get('/api/applications');
    const dl = await limitedAgent.get(`/api/applications/${list.body.items[0]._id}/resume`);
    assert.equal(dl.status, 200);
    assert.match(dl.headers['content-disposition'], /attachment/);
  });

  test('deactivating an admin revokes their session', async () => {
    const limited = await User.findOne({ email: 'limited@test.com' });
    await superAgent.patch(`/api/admins/${limited._id}`).send({ active: false });
    assert.equal((await limitedAgent.get('/api/auth/me')).status, 401);
  });
});

describe('management', () => {
  test('filters, searches and paginates', async () => {
    const res = await superAgent.get('/api/applications').query({ search: 'friend@', limit: 1 });
    assert.equal(res.status, 200);
    assert.equal(res.body.items.length, 1);
    assert.equal(res.body.items[0].email, 'friend@example.com');
    const bad = await superAgent.get('/api/applications').query({ status: 'bogus' });
    assert.equal(bad.status, 400);
  });

  test('filters candidates who chose "Others"', async () => {
    const res = await superAgent.get('/api/applications').query({ role: 'other', limit: 50 });
    assert.equal(res.status, 200);
    assert.ok(res.body.items.length >= 2);
    assert.ok(res.body.items.every((a) => a.roleTitle === 'Others' && a.position));
  });

  test('Refer & Earn: pick referrer → count by month + interview stage → enter total & % → commission', async () => {
    const appDoc = await Application.findOne({ email: 'friend@example.com' });
    const ref = await Referrer.findOne({ email: 'ref@example.com' });
    const thisMonth = Number(new Intl.DateTimeFormat('en', { month: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date()));
    const year = Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Kolkata' }).format(new Date()));

    // picker: referrers with their resume count for the month; applicants are never listed
    let picker = (await superAgent.get('/api/referrals/picker').query({ year, month: thisMonth })).body;
    assert.equal(picker.items.find((r) => r.code === ref.code).count, 1);
    assert.ok(!picker.items.some((r) => r.email === 'self@example.com'), 'a member who applied is not a referrer');
    picker = (await superAgent.get('/api/referrals/picker').query({ year, month: thisMonth, stage: 'hired' })).body;
    assert.equal(picker.items.find((r) => r.code === ref.code).count, 0);

    await superAgent.patch(`/api/applications/${appDoc._id}/status`).send({ status: 'shortlisted' });
    await superAgent.patch(`/api/applications/${appDoc._id}/status`).send({ status: 'hired' });

    // the referrer's resumes, filtered by interview stage, with per-stage counts
    let detail = (await superAgent.get(`/api/referrals/referrers/${ref._id}/resumes`).query({ year, month: thisMonth, stage: 'hired' })).body;
    assert.equal(detail.count, 1);
    assert.equal(detail.stageCounts.hired, 1);
    assert.equal(detail.resumes[0].application.status, 'hired');
    assert.equal(detail.entry, null);
    assert.equal((await superAgent.get(`/api/referrals/referrers/${ref._id}/resumes`).query({ year, month: thisMonth, stage: 'interview' })).body.count, 0);

    // staff type the total amount and the % → commission
    const bad = await superAgent.put(`/api/referrals/referrers/${ref._id}/commission`).send({ year, month: thisMonth, stage: 'hired', totalAmount: 50000, percent: 150 });
    assert.equal(bad.status, 400);
    const noMonth = await superAgent.put(`/api/referrals/referrers/${ref._id}/commission`).send({ year, month: 0, totalAmount: 50000, percent: 10 });
    assert.equal(noMonth.status, 400);
    let saved = await superAgent.put(`/api/referrals/referrers/${ref._id}/commission`).send({ year, month: thisMonth, stage: 'hired', totalAmount: 50000, percent: 10 });
    assert.equal(saved.status, 200);
    assert.deepEqual([saved.body.entry.resumes, saved.body.entry.commission], [1, 5000]);
    // saving again replaces that month's figure
    saved = await superAgent.put(`/api/referrals/referrers/${ref._id}/commission`).send({ year, month: thisMonth, stage: 'hired', totalAmount: 40000, percent: 12.5 });
    assert.equal(saved.body.entry.commission, 5000);

    detail = (await superAgent.get(`/api/referrals/referrers/${ref._id}/resumes`).query({ year, month: thisMonth })).body;
    assert.deepEqual([detail.entry.totalAmount, detail.entry.percent, detail.entry.commission], [40000, 12.5, 5000]);
    assert.equal(detail.yearCommission, 5000);

    // Referrers tab + page totals use the entered figures
    const report = (await superAgent.get('/api/referrals/report').query({ year, month: thisMonth, sort: 'commission', dir: 'desc' })).body;
    const row = report.items[0];
    assert.equal(row.code, ref.code);
    assert.deepEqual([row.stats.resumes, row.stats.shortlisted, row.stats.hired, row.stats.amount, row.stats.commission], [1, 1, 1, 40000, 5000]);
    assert.equal(report.totals.commission, 5000);
    assert.equal(report.months[thisMonth - 1].commission, 5000);
    assert.ok(!report.items.some((r) => r.email === 'self@example.com'));
    const other = (await superAgent.get('/api/referrals/report').query({ year, month: thisMonth === 1 ? 2 : 1, activity: 'active' })).body;
    assert.equal(other.items.length, 0);

    // drawer
    const drawer = (await superAgent.get(`/api/referrals/referrers/${ref._id}`)).body;
    assert.equal(drawer.months[thisMonth - 1].hired, 1);
    assert.equal(drawer.allTime.commission, 5000);

    // the public site shows counts only – no commission or amounts at all
    const lookup = (await request(app).post('/api/public/referrals/lookup').send({ email: 'ref@example.com', code: ref.code })).body;
    assert.deepEqual(lookup.stats, { referrals: 1, shortlisted: 1, hired: 1 });
    assert.equal(/40000|5000|commission|earn/i.test(JSON.stringify(lookup)), false);

    // remove the month's entry
    assert.equal((await superAgent.delete(`/api/referrals/referrers/${ref._id}/commission`).query({ year, month: thisMonth })).status, 200);
    assert.equal((await superAgent.get(`/api/referrals/referrers/${ref._id}/resumes`).query({ year, month: thisMonth })).body.entry, null);

    // a member who later applies for a job stops being a referrer: hidden, code dead, no commission
    const late = (await request(app).post('/api/public/referrals/join').send({ name: 'Late Applicant', email: 'late@example.com' })).body.referrer;
    const lateRef = await Referrer.findOne({ code: late.code });
    assert.ok((await superAgent.get('/api/referrals/report').query({ search: late.code })).body.items.length === 1);
    assert.equal((await apply({ ...base(), email: 'late@example.com', mobile: '+447700900777' })).status, 201);
    assert.equal((await superAgent.get('/api/referrals/report').query({ search: late.code })).body.items.length, 0);
    assert.equal((await superAgent.get(`/api/referrals/referrers/${lateRef._id}`)).status, 404);
    assert.equal((await request(app).get(`/api/public/referrals/validate/${late.code}`)).body.valid, false);
    assert.equal((await request(app).post('/api/public/referrals/lookup').send({ email: 'late@example.com', code: late.code })).status, 403);
    const viaApplicant = await apply({ ...base(), email: 'pal@example.com', mobile: '+447700900778', referralCode: late.code });
    assert.equal(viaApplicant.body.referralApplied, false);

    // staff without the referrals permission are refused
    await User.create({ name: 'Viewer', email: 'viewer@test.com', password: PASSWORD, role: 'admin', permissions: [PERMISSIONS.CANDIDATES_VIEW] });
    assert.equal((await (await login('viewer@test.com')).get('/api/referrals/report')).status, 403);
  });

  test('overview gives management figures: month on month, hire rate, time to hire, funnel inputs', async () => {
    const res = await superAgent.get('/api/dashboard/overview');
    assert.equal(res.status, 200);
    const m = res.body.management;
    assert.ok(m.applications.thisMonth >= 1);
    assert.ok(m.hires.thisMonth >= 1, 'the hire made earlier in this suite counts this month');
    assert.equal(m.months.length, 6);
    assert.equal(m.months[5].hires, m.hires.thisMonth);
    assert.ok(m.hireRate > 0 && m.hireRate <= 100);
    assert.ok(m.timeToHire && m.timeToHire.days >= 0);
    assert.equal(typeof m.stale.count, 'number');
    assert.ok(Array.isArray(m.byIndustry) && m.byIndustry.length >= 1);
    assert.equal(typeof m.referrals.commissionThisMonth, 'number', 'super admin may see commission');
    assert.ok(res.body.byRole.every((r) => typeof r.hired === 'number'));
  });

  test('exports Excel', async () => {
    const res = await superAgent.get('/api/applications/export').query({ scope: 'all' }).buffer(true).parse((r, cb) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.subarray(0, 2).toString(), 'PK');
  });

  test('exports PDF and returns per-status counts', async () => {
    const pdf = await superAgent.get('/api/applications/export.pdf').query({ scope: 'all' }).buffer(true).parse((r, cb) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers['content-type'], 'application/pdf');
    assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
    const list = await superAgent.get('/api/applications').query({ status: 'hired' });
    assert.equal(typeof list.body.statusCounts.new, 'number');
    assert.ok(list.body.statusCounts.new > 0, 'counts ignore the active status filter');
  });

  test('new roles appear on the public form; roles with applications cannot be deleted', async () => {
    const created = await superAgent.post('/api/roles').send({ title: 'Sommelier', industry: 'restaurant', positions: ['Head Sommelier'] });
    assert.equal(created.status, 201);
    const pub = await request(app).get('/api/public/roles');
    assert.ok(pub.body.roles.some((r) => r.title === 'Sommelier'));
    assert.equal((await superAgent.delete(`/api/roles/${role._id}`)).status, 409);
    assert.equal((await superAgent.delete(`/api/roles/${created.body.role._id}`)).status, 200);
  });

  test('positions must contain letters (optional field)', async () => {
    for (const bad of ['123', '2024', '--', '7 7', '<b>Chef</b>']) {
      const r = await superAgent.post('/api/roles').send({ title: `Pos Test ${bad.length}`, industry: 'bar', positions: ['Bar Manager', bad] });
      assert.equal(r.status, 400, `"${bad}" should be refused`);
      assert.ok(r.body.details.fields.positions, 'error reported on the positions field');
    }
    const ok = await superAgent.post('/api/roles').send({ title: 'Pos Test Ok', industry: 'bar', positions: ['Chef de Partie 2', 'F&B Supervisor', 'Waiter/Waitress', 'chef de partie 2'] });
    assert.equal(ok.status, 201);
    assert.deepEqual(ok.body.role.positions, ['Chef de Partie 2', 'F&B Supervisor', 'Waiter/Waitress']);
    const none = await superAgent.post('/api/roles').send({ title: 'Pos Test None', industry: 'bar' });
    assert.equal(none.status, 201, 'positions stay optional');
    await superAgent.delete(`/api/roles/${ok.body.role._id}`);
    await superAgent.delete(`/api/roles/${none.body.role._id}`);
  });

  test('partial role updates keep the fields that were not sent', async () => {
    const created = await superAgent.post('/api/roles').send({ title: 'Barista', industry: 'restaurant', description: 'Coffee bar', positions: ['Head Barista', 'Barista'] });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.role.positions, ['Head Barista', 'Barista']);
    const id = created.body.role._id;
    const upd = await superAgent.patch(`/api/roles/${id}`).send({ title: 'Senior Barista' });
    assert.equal(upd.status, 200);
    assert.equal(upd.body.role.description, 'Coffee bar');
    assert.deepEqual(upd.body.role.positions, ['Head Barista', 'Barista']);
    const bare = await superAgent.post('/api/roles').send({ title: 'Runner', industry: 'banquet' });
    assert.deepEqual(bare.body.role.positions, []);
    assert.equal(bare.body.role.description, '');
    await superAgent.delete(`/api/roles/${id}`);
    await superAgent.delete(`/api/roles/${bare.body.role._id}`);
  });

  test('audit log records admin actions', async () => {
    const res = await superAgent.get('/api/audit-logs').query({ limit: 100 });
    const actions = res.body.items.map((i) => i.action);
    assert.ok(actions.includes('candidates.exported'));
    assert.ok(actions.includes('application.status_changed'));
    assert.ok(actions.includes('admin.updated'));
  });

  test('NoSQL operator injection is neutralised on login', async () => {
    const res = await request(app).post('/api/auth/login').send({ email: { $ne: null }, password: { $ne: null } });
    assert.equal(res.status, 400);
  });
});
