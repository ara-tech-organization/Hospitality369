/**
 * Reset the Super Admin's password to SUPERADMIN_PASSWORD from server/.env.
 *   npm run reset-superadmin
 *
 * SUPERADMIN_PASSWORD is only used when the Super Admin is first created (npm run seed),
 * so changing it in .env later has no effect on its own – run this to apply it.
 * Everyone signed in as the Super Admin is signed out. The password is never printed.
 */
const mongoose = require('mongoose');
const env = require('../config/env');
const { connectDB } = require('../config/db');
const User = require('../models/User');
const { USER_ROLES } = require('../constants');

const STRONG = (p) => p.length >= 10 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p);

(async () => {
  const { email, password } = env.superAdmin;
  if (!password) throw new Error('Set SUPERADMIN_PASSWORD in server/.env first');
  if (!STRONG(password)) throw new Error('SUPERADMIN_PASSWORD must be at least 10 characters with upper & lowercase letters and a number');

  await connectDB();
  // Prefer the account matching SUPERADMIN_EMAIL; fall back to the only Super Admin
  let user = email ? await User.findOne({ email: email.toLowerCase(), role: USER_ROLES.SUPER_ADMIN }) : null;
  if (!user) {
    const all = await User.find({ role: USER_ROLES.SUPER_ADMIN });
    if (all.length !== 1) throw new Error(all.length ? `Found ${all.length} Super Admins – set SUPERADMIN_EMAIL to the one to reset` : 'No Super Admin exists yet – run npm run seed');
    [user] = all;
  }

  user.password = password; // hashed by the model's pre-save hook
  user.tokenVersion = (user.tokenVersion || 0) + 1; // sign out existing sessions
  user.active = true;
  // clear any lock caused by the failed attempts with the new password
  user.failedLogins = 0;
  user.lockUntil = undefined;
  await user.save();
  console.log(`✓ Password reset for ${user.email}. Sign in with the password from server/.env.`);
  await mongoose.disconnect();
})().catch(async (err) => {
  console.error(`✗ ${err.message}`);
  await mongoose.disconnect();
  process.exit(1);
});
