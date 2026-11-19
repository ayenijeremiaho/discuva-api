import { ConnectionHealthService } from './connection-health.service';
import {
  ConnectionKind,
  ConnectionStatus,
} from '../connection-health.constants';

const flush = () => new Promise((r) => setImmediate(r));

describe('ConnectionHealthService', () => {
  let repo: any;
  let queue: any;
  let cache: any;
  let alerts: any;
  let service: ConnectionHealthService;
  const row = {
    id: 'h1',
    tenantId: 't1',
    kind: ConnectionKind.EMAIL,
    ref: '',
    status: ConnectionStatus.FAILING,
  };

  beforeEach(() => {
    repo = {
      query: jest.fn().mockResolvedValue([{ previous: null }]),
      findOne: jest.fn().mockResolvedValue(null),
      findOneBy: jest.fn().mockResolvedValue(row),
      update: jest.fn(),
      delete: jest.fn(),
    };
    queue = { add: jest.fn() };
    cache = {
      getGlobal: jest.fn().mockResolvedValue(undefined),
      setGlobal: jest.fn(),
      delGlobal: jest.fn(),
      setGlobalIfAbsent: jest.fn().mockResolvedValue(true),
      incrGlobal: jest.fn().mockResolvedValue(1),
    };
    alerts = {
      problem: jest.fn(),
      warning: jest.fn(),
      reminder: jest.fn(),
    };
    service = new ConnectionHealthService(
      repo,
      {
        findOne: jest.fn().mockResolvedValue({ timezone: 'Africa/Lagos' }),
      } as any,
      queue,
      cache,
      { isActive: () => true, get: () => 't1' } as any,
      alerts,
    );
  });

  it('tells admins and books the morning reminder the first time a connection breaks', async () => {
    service.failed(ConnectionKind.EMAIL, new Error('Invalid login'), {
      provider: 'gmail',
    });
    await flush();
    expect(alerts.problem).toHaveBeenCalledWith(row);
    expect(queue.add).toHaveBeenCalledWith(
      { tenantId: 't1', kind: ConnectionKind.EMAIL, ref: '' },
      expect.objectContaining({ delay: expect.any(Number) }),
    );
    expect(cache.setGlobal).toHaveBeenCalledWith(
      'conn-status:t1:email:',
      ConnectionStatus.FAILING,
      expect.any(Number),
    );
  });

  it('stays quiet when it was already broken', async () => {
    repo.query.mockResolvedValue([{ previous: 'failing' }]);
    service.failed(ConnectionKind.EMAIL, new Error('Invalid login'));
    await flush();
    expect(alerts.problem).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('ignores a single bad recipient', async () => {
    service.failed(ConnectionKind.EMAIL, new Error('Invalid recipient'));
    await flush();
    expect(repo.query).not.toHaveBeenCalled();
  });

  it('counts only key problems for config-only connections', async () => {
    service.failed(ConnectionKind.SOCIAL, 'Image is too large', {
      ref: 'a1',
      configOnly: true,
    });
    await flush();
    expect(repo.query).not.toHaveBeenCalled();
  });

  it('marks a provider down once enough churches fail on it', async () => {
    cache.incrGlobal.mockResolvedValue(5);
    service.failed(ConnectionKind.PAYMENT_GIVING, new Error('ETIMEDOUT'), {
      provider: 'flutterwave',
    });
    await flush();
    expect(repo.query.mock.calls[0][1][6]).toBe(true);
    expect(cache.setGlobal).toHaveBeenCalledWith(
      'conn-status:t1:payment_giving:',
      'provider_down',
      expect.any(Number),
    );
  });

  it('writes a success at most once per window', async () => {
    cache.setGlobalIfAbsent.mockResolvedValue(false);
    service.succeeded(ConnectionKind.SMS);
    await flush();
    expect(repo.query).not.toHaveBeenCalled();
  });

  it('recovers on the next success and restarts what paused', async () => {
    cache.getGlobal.mockResolvedValue(ConnectionStatus.FAILING);
    repo.query.mockResolvedValue([[{ since: '2026-11-19T18:00:00Z' }], 1]);
    const hook = jest.fn();
    service.onRecovered(ConnectionKind.EMAIL, hook);
    service.succeeded(ConnectionKind.EMAIL);
    await flush();
    expect(hook).toHaveBeenCalledWith(
      't1',
      '',
      new Date('2026-11-19T18:00:00Z'),
    );
    expect(cache.setGlobal).toHaveBeenCalledWith(
      'conn-status:t1:email:',
      ConnectionStatus.WORKING,
      expect.any(Number),
    );
  });

  it('blocks only real failures, not provider outages', async () => {
    cache.getGlobal.mockResolvedValueOnce(ConnectionStatus.FAILING);
    expect(await service.isUsable(ConnectionKind.PAYMENT_GIVING)).toBe(false);
    cache.getGlobal.mockResolvedValueOnce('provider_down');
    expect(await service.isUsable(ConnectionKind.PAYMENT_GIVING)).toBe(true);
  });

  it('books an expiry warning a week before a login runs out', async () => {
    const expires = new Date(Date.now() + 30 * 86_400_000);
    service.expiresAt(ConnectionKind.SOCIAL, expires, { ref: 'a1' });
    await flush();
    const [data, opts] = queue.add.mock.calls[0];
    expect(data).toEqual(
      expect.objectContaining({
        type: 'expiry',
        ref: 'a1',
        expiresAt: expires.toISOString(),
      }),
    );
    expect(opts.delay).toBeGreaterThan(22 * 86_400_000);
  });

  it('lets staff remind a church now', async () => {
    repo.findOneBy.mockResolvedValue(row);
    expect(await service.remindNow('h1')).toEqual({ sent: true });
    expect(alerts.reminder).toHaveBeenCalledWith(row);
    repo.findOneBy.mockResolvedValue({
      ...row,
      status: ConnectionStatus.WORKING,
    });
    expect(await service.remindNow('h1')).toEqual({ sent: false });
  });
});
