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
const { sendReport, reportAndRecord, buildReport } = await import('../../scripts/integration-check.js');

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

describe('#422: the report main sends and records', () => {
  const clean = { today: '12/4', boardingPassed: true, boardingIssues: [], daytimePassed: true, daytimeIssues: [], boardingCount: 3, domCount: 12, dbCount: 12 };
  const issues = { ...clean, boardingPassed: false, boardingIssues: ['Missing from DB: Rex (A1)'], daytimePassed: false, daytimeIssues: ['Daytime missing from DB: Bo (B2)', 'Unknown dog name in DB: C3'] };

  it('a passing run 2 or 3 needs no report and records a pass with 0 issues', () => {
    expect(buildReport({ ...clean, alwaysSend: false })).toMatchObject({ passed: true, issues: 0, needed: false });
  });
  it('run 1 or a manual run always needs its report, even when it passes', () => {
    expect(buildReport({ ...clean, alwaysSend: true })).toMatchObject({ passed: true, needed: true });
  });
  it('any issue needs a report on every run, and counts boarding and daytime issues together', () => {
    expect(buildReport({ ...issues, alwaysSend: false })).toMatchObject({ passed: false, issues: 3, needed: true });
  });
  it('a daytime issue alone is not a pass', () => {
    expect(buildReport({ ...clean, daytimePassed: false, daytimeIssues: ['x'], alwaysSend: false })).toMatchObject({ passed: false, issues: 1, needed: true });
  });
  it('a boarding issue alone is not a pass', () => {
    expect(buildReport({ ...clean, boardingPassed: false, boardingIssues: ['x'], alwaysSend: false })).toMatchObject({ passed: false, issues: 1, needed: true });
  });
  it('a passing report starts with ✅ (what check:daily reads as a pass)', () => {
    expect(buildReport({ ...clean, alwaysSend: true }).message).toBe(
      '✅ Integration check passed (12/4)\nBoarding: 3 in DB — all match schedule\nDaytime today: 12 on schedule, 12 in DB — all good');
  });
  it('an issues report lists each issue as a bullet under its section (what check:daily keys warnings on)', () => {
    expect(buildReport({ ...issues, alwaysSend: false }).message).toBe(
      '⚠️ Integration check found issues (12/4)\nBoarding:\n• Missing from DB: Rex (A1)\nDaytime:\n• Daytime missing from DB: Bo (B2)\n• Unknown dog name in DB: C3');
  });
  it('a section with no issues is left out', () => {
    expect(buildReport({ ...clean, daytimePassed: false, daytimeIssues: ['x'], alwaysSend: false }).message).toBe(
      '⚠️ Integration check found issues (12/4)\nDaytime:\n• x');
  });
  it('an empty Daytime section is left out too', () => {
    expect(buildReport({ ...clean, boardingPassed: false, boardingIssues: ['y'], alwaysSend: false }).message).toBe(
      '⚠️ Integration check found issues (12/4)\nBoarding:\n• y');
  });
});
