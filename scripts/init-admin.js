// Production setup: creates the first administrator.
//   ADMIN_PHONE=03001234567 ADMIN_PASSWORD='something-long' npm run init-admin
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DB } from '../src/db.js';
import { hashPassword, normPhone } from '../src/auth.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const db = new DB(process.env.DB_FILE || join(root, 'data', 'turnalert.db'));
const phone = normPhone(process.env.ADMIN_PHONE), pw = process.env.ADMIN_PASSWORD;
if (!phone || !pw || pw.length < 8) { console.error('Set ADMIN_PHONE and ADMIN_PASSWORD (8+ characters).'); process.exit(1); }
if (db.get('SELECT 1 x FROM users WHERE phone=?', phone)) { console.log('That admin already exists.'); process.exit(0); }
const { hash, salt } = hashPassword(pw);
db.run("INSERT INTO users(role,name,phone,pass_hash,pass_salt,created_at) VALUES('admin',?,?,?,?,?)", process.env.ADMIN_NAME || 'Administrator', phone, hash, salt, Date.now());
console.log('Admin created. Sign in at /staff with', phone);
