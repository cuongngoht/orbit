// ONE AGING SETTING (0.8.2): how many minutes of waiting raise a queued assignment's -- or a waiting run's -- priority by
// one. Read here, once, by everything that ages a wait: the claim queue (which queued assignment an employee takes next),
// the Enterprise API's queue position, and admission (which waiting run starts first). Before, the claim queue aged by a
// constant while admission read ORBIT_WEB_AGING_MINUTES: a deployment that changed one changed half of its scheduling.
export const DEFAULT_AGING_MINUTES = 30;

export function agingMinutesOf(env: Readonly<Record<string, string | undefined>>): number {
  const raw = env.ORBIT_WEB_AGING_MINUTES;
  const n = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_AGING_MINUTES;
}
