// Runs every Monday (see schedules in vercel.json). It has no public address:
// only Vercel's scheduler can call it.

const { handleSchedule } = require('@vercel/schedules');
const { sendScheduledReminder } = require('./_lib/reminders');

module.exports.POST = handleSchedule(async () => {
  await sendScheduledReminder();
});
