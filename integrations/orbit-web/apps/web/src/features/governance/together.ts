// What a link to Governance › Audit names (0.9.0): one record by its id -- or everything that was recorded together, by the
// correlation all of it carries. Settings › Activity leads there with it.
const TOGETHER = "together:";
export const togetherItem = (correlationId: string): string => `${TOGETHER}${correlationId}`;
export const togetherIn = (item: string | null): string | null => (item?.startsWith(TOGETHER) === true ? item.slice(TOGETHER.length) : null);
