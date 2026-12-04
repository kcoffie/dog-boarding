/**
 * integration-check sendReport: when the report goes out, and what the run's exit code is (REQ-620, REQ-652).
 * @requirements REQ-620, REQ-652
 *
 * Boundaries faked: alertAndLog (tested in alertKate.test.js) and writeCronHealth (the database
 * write); exitCodeAfterAlert stays real.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../lib/alertKate.js', async (importOriginal) => ({
  ...(await importOriginal()),
  alertAndLog: vi.fn(),
}));
vi.mock('../../api/_cronHealth.js', () => ({ writeCronHealth: vi.fn() }));
const { alertAndLog } = await import('../lib/alertKate.js');
const { writeCronHealth } = await import('../../api/_cronHealth.js');
const { sendReport, reportAndRecord } = await import('../../scripts/integration-check.js');

const DB = { fake: 'supabase' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('REQ-652: integration-check report and exit code', () => {
  it('a needed report goes to Kate under the integration-check job', async () => {
    alertAndLog.mockResolvedValue(true);
    await sendReport(DB, '⚠️ Integration check found issues (10/19)', true);
    expect(alertAndLog).toHaveBeenCalledWith(DB, 'integration-check', '⚠️ Integration check found issues (10/19)');
  });

  it('discrepancies alone, report delivered: exit 0 (issues are the report, not a job failure)', async () => {
    alertAndLog.mockResolvedValue(true);
    expect(await sendReport(DB, 'issues', true)).toBe(0);
  });

  it('a needed report that was not delivered: exit 1', async () => {
    alertAndLog.mockResolvedValue(false);
    expect(await sendReport(DB, 'issues', true)).toBe(1);
  });

  it('a passing run 2 or 3 sends no report and exits 0', async () => {
    expect(await sendReport(DB, 'all good', false)).toBe(0);
    expect(alertAndLog).not.toHaveBeenCalled();
  });
});

describe('#422: every compared run records its outcome in cron_health', () => {
  it('a passing run that sends nothing records a pass under integration-check', async () => {
    expect(await reportAndRecord(DB, 'all good', { passed: true, issues: 0, needed: false })).toBe(0);
    expect(alertAndLog).not.toHaveBeenCalled();
    expect(writeCronHealth).toHaveBeenCalledWith(DB, 'integration-check', 'success', { passed: true, issues: 0, reported: false }, null);
  });

  it('a run with issues and a delivered report records success with the issue count', async () => {
    alertAndLog.mockResolvedValue(true);
    expect(await reportAndRecord(DB, 'issues', { passed: false, issues: 2, needed: true })).toBe(0);
    expect(writeCronHealth).toHaveBeenCalledWith(DB, 'integration-check', 'success', { passed: false, issues: 2, reported: true }, null);
  });

  it('a needed report that was not delivered records a failure and exits 1', async () => {
    alertAndLog.mockResolvedValue(false);
    expect(await reportAndRecord(DB, 'issues', { passed: false, issues: 1, needed: true })).toBe(1);
    expect(writeCronHealth).toHaveBeenCalledWith(DB, 'integration-check', 'failure', { passed: false, issues: 1, reported: true }, 'Integration Check report not delivered');
  });

  it('the outcome is written after the report, since it records whether the report was delivered', async () => {
    alertAndLog.mockResolvedValue(true);
    await reportAndRecord(DB, 'issues', { passed: false, issues: 1, needed: true });
    expect(alertAndLog.mock.invocationCallOrder[0]).toBeLessThan(writeCronHealth.mock.invocationCallOrder[0]);
  });
});
