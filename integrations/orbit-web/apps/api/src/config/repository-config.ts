// AN EMPLOYEE'S MANAGED REPOSITORIES (0.8.2): how much of them Orbit Web keeps, read once from the environment.
//
//   ORBIT_WEB_EMPLOYEE_REPOSITORIES_MIB   the quota of one employee's repositories area -- every managed repository it
//                                         holds, together (default 4096; made on first use, never at hire)
//   ORBIT_WEB_REPOSITORY_DEPTH            how many commits of a branch's upstream history are kept, from its tip
//                                         (default 50): never all of it
//   ORBIT_WEB_REPOSITORY_TRANSFER_MIB     the most one sync may carry into a sandbox (default 64, at most 64: the
//                                         allocator's request limit)
export interface RepositorySettings {
  quotaMiB: number;
  depth: number;
  transferMiB: number;
}

export const REPOSITORY_DEFAULTS: RepositorySettings = { quotaMiB: 4096, depth: 50, transferMiB: 64 };
const MAX_TRANSFER_MIB = 64;

const intOf = (raw: string | undefined, fallback: number, min: number, max: number): number => {
  const n = raw === undefined || raw.trim() === "" ? NaN : Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : fallback;
};

export function repositorySettingsOf(env: Readonly<Record<string, string | undefined>>): RepositorySettings {
  return {
    quotaMiB: intOf(env.ORBIT_WEB_EMPLOYEE_REPOSITORIES_MIB, REPOSITORY_DEFAULTS.quotaMiB, 64, 1024 * 1024),
    depth: intOf(env.ORBIT_WEB_REPOSITORY_DEPTH, REPOSITORY_DEFAULTS.depth, 1, 10_000),
    transferMiB: Math.min(MAX_TRANSFER_MIB, intOf(env.ORBIT_WEB_REPOSITORY_TRANSFER_MIB, REPOSITORY_DEFAULTS.transferMiB, 1, MAX_TRANSFER_MIB)),
  };
}
