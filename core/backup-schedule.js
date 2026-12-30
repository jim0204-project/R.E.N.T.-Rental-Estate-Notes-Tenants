// 每日自動備份的時間判斷（電腦版用）。
// 不是「剛好幾點幾分」才備份，而是看「最近一次該備份的時刻」之後有沒有備份過：
// 那時電腦沒開，下次啟動就會補做。
function lastScheduled(now, time) {
  const [hour, minute] = /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time.split(':').map(Number) : [3, 0];
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  if (at > now) at.setDate(at.getDate() - 1);
  return at;
}
// lastBackupMs：最近一份自動備份的時間（毫秒）；沒有就給 0。
const isBackupDue = (now, time, lastBackupMs) => !lastBackupMs || lastBackupMs < lastScheduled(now, time).getTime();

module.exports = { lastScheduled, isBackupDue };
