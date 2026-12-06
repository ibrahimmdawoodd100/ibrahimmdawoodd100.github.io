// v6.17.3: our own backup runs WEEKLY (Sunday 02:00 UTC). Firebase's built-in daily RTDB backup covers the other days.
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const file = process.env.BASMA_BEFORE_FILE || path.join(__dirname, '..', 'functions', 'index.js');
const src = fs.readFileSync(file, 'utf8');
const line = src.split('\n').find(l => l.startsWith('exports.dailyBackup = onSchedule('));
assert.ok(line, 'dailyBackup export still exists (same name, so no new service or IAM change)');
assert.match(line, /schedule: 'every sunday 02:00'/, 'backup runs once a week, Sunday 02:00');
assert.doesNotMatch(line, /every day|every 24 hours/, 'backup no longer runs daily');
assert.match(line, /timeZone: 'UTC'/, 'still UTC');
assert.match(line, /maxInstances: 1/, 'still one instance at a time');
assert.match(line, /timeoutSeconds: 1800/, 'timeout unchanged');
assert.match(src, /if \(!name\) throw new Error\('BACKUP_BUCKET must reference a private bucket\.'\)/, 'private bucket guard unchanged');
assert.match(src, /exports\.cleanupSecurityState = onSchedule\(\{ schedule: 'every 24 hours'/, 'cleanup schedule unchanged');
console.log('backup-schedule tests passed (8)');
