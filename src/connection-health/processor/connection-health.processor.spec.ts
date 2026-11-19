import { ConnectionHealthProcessor } from './connection-health.processor';
import {
  ConnectionKind,
  ConnectionStatus,
} from '../connection-health.constants';

describe('ConnectionHealthProcessor', () => {
  let repo: any;
  let alerts: any;
  let health: any;
  let processor: ConnectionHealthProcessor;
  const job = (data: any) => ({ data }) as any;

  beforeEach(() => {
    repo = { findOneBy: jest.fn(), update: jest.fn() };
    alerts = { reminder: jest.fn() };
    health = { scheduleReminder: jest.fn(), warn: jest.fn() };
    processor = new ConnectionHealthProcessor(repo, alerts, health);
  });

  it('reminds and books tomorrow while still broken', async () => {
    repo.findOneBy.mockResolvedValue({
      id: 'h1',
      status: ConnectionStatus.FAILING,
      remindersSent: 2,
    });
    await processor.remind(
      job({ tenantId: 't1', kind: ConnectionKind.SMS, ref: '' }),
    );
    expect(repo.update).toHaveBeenCalledWith('h1', { remindersSent: 3 });
    expect(alerts.reminder).toHaveBeenCalled();
    expect(health.scheduleReminder).toHaveBeenCalledWith(
      't1',
      ConnectionKind.SMS,
      '',
    );
  });

  it('stops once fixed', async () => {
    repo.findOneBy.mockResolvedValue({
      id: 'h1',
      status: ConnectionStatus.WORKING,
    });
    await processor.remind(
      job({ tenantId: 't1', kind: ConnectionKind.SMS, ref: '' }),
    );
    expect(alerts.reminder).not.toHaveBeenCalled();
    expect(health.scheduleReminder).not.toHaveBeenCalled();
  });

  it('skips an expiry warning when the login was renewed since', async () => {
    repo.findOneBy.mockResolvedValue({
      expiresAt: new Date('2027-01-30T00:00:00Z'),
    });
    await processor.remind(
      job({
        tenantId: 't1',
        kind: ConnectionKind.SOCIAL,
        ref: 'a1',
        type: 'expiry',
        expiresAt: '2026-12-01T00:00:00.000Z',
      }),
    );
    expect(health.warn).not.toHaveBeenCalled();
  });

  it('warns when the booked expiry still stands', async () => {
    const at = new Date('2026-12-01T00:00:00Z');
    repo.findOneBy.mockResolvedValue({ expiresAt: at });
    await processor.remind(
      job({
        tenantId: 't1',
        kind: ConnectionKind.SOCIAL,
        ref: 'a1',
        type: 'expiry',
        expiresAt: at.toISOString(),
      }),
    );
    expect(health.warn).toHaveBeenCalledWith(
      ConnectionKind.SOCIAL,
      expect.stringContaining('Login expires on 1 Dec'),
      { tenantId: 't1', ref: 'a1' },
    );
  });
});
