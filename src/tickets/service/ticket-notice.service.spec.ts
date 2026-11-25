import { TicketNoticeService } from './ticket-notice.service';
import * as tenantContext from '../../tenant/utility/run-in-tenant-context';
import { mockConnectionHealth } from '../../connection-health/connection-health.testing';

describe('TicketNoticeService', () => {
  const start = new Date(Date.now() + 5 * 86_400_000);
  let svc: TicketNoticeService;
  let repos: Record<string, any>;
  let queue: any;
  let email: any;
  let health: ReturnType<typeof mockConnectionHealth>;
  const holders = [
    {
      id: 'o1',
      email: 'ada@example.com',
      buyerName: 'Ada Okafor',
      reference: 'TKT-NW-AAAA',
    },
  ];

  beforeEach(() => {
    const qb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue(holders),
    };
    repos = {
      event: {
        findOne: jest.fn().mockResolvedValue({
          id: 'e1',
          name: 'Night of Worship',
          startTime: start,
        }),
      },
      settings: {
        findOneBy: jest
          .fn()
          .mockResolvedValue({ eventId: 'e1', notifiedStartTime: start }),
        findOne: jest
          .fn()
          .mockResolvedValue({ eventId: 'e1', notifiedStartTime: start }),
        update: jest.fn(),
      },
      order: { createQueryBuilder: jest.fn(() => qb) },
      tenant: {
        findOne: jest.fn().mockResolvedValue({
          id: 't1',
          subdomain: 'grace',
          timezone: 'Africa/Lagos',
        }),
      },
    };
    queue = { add: jest.fn() };
    email = {
      queueEmailWithTemplate: jest.fn().mockResolvedValue('1'),
      logFailure: jest.fn(),
    };
    health = mockConnectionHealth();
    svc = new TicketNoticeService(
      repos.event,
      repos.settings,
      repos.order,
      repos.tenant,
      queue,
      {
        pageUrl: (s: string, id: string) =>
          `https://discuva.org/tickets/${s}.${id}`,
      } as any,
      email,
      {
        resolveConfig: jest.fn().mockResolvedValue({ providerId: 'gmail' }),
      } as any,
      health as any,
      { get: (k: string) => (k === 'tenantId' ? 't1' : 'grace') } as any,
      {} as any,
    );
    jest
      .spyOn(tenantContext, 'runInTenantContext')
      .mockImplementation((...args: any[]) => args[3]());
  });

  afterEach(() => jest.restoreAllMocks());

  it('books one reminder for the day before, keyed to the start time', async () => {
    await svc.ensureReminder('e1');
    const [data, opts] = queue.add.mock.calls[0];
    expect(data).toEqual({
      kind: 'reminder',
      tenantId: 't1',
      schemaName: 'grace',
      eventId: 'e1',
      startMs: start.getTime(),
    });
    expect(opts.jobId).toBe(`ticket-reminder:e1:${start.getTime()}`);
    expect(opts.delay).toBeGreaterThan(3.9 * 86_400_000);
  });

  it('sends the reminder from the church email to every holder', async () => {
    await svc.sendReminder({
      kind: 'reminder',
      tenantId: 't1',
      schemaName: 'grace',
      eventId: 'e1',
      startMs: start.getTime(),
    });
    const call = email.queueEmailWithTemplate.mock.calls[0];
    expect(call[0]).toBe('ada@example.com');
    expect(call[2]).toBe('ticket-reminder');
    expect(call[3].ticketUrl).toBe('https://discuva.org/tickets/grace.o1');
    expect(call[6]).toBe('tenant');
  });

  it('skips a reminder booked for a time the event moved away from', async () => {
    await svc.sendReminder({
      kind: 'reminder',
      tenantId: 't1',
      schemaName: 'grace',
      eventId: 'e1',
      startMs: 123,
    });
    expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
  });

  it('tells holders once when the event moves, and books the new reminder', async () => {
    const later = new Date(start.getTime() + 3_600_000);
    repos.event.findOne.mockResolvedValue({
      id: 'e1',
      name: 'Night of Worship',
      startTime: later,
    });
    await svc.sendChange({
      kind: 'event-changed',
      tenantId: 't1',
      schemaName: 'grace',
      eventId: 'e1',
    });
    expect(repos.settings.update).toHaveBeenCalledWith('e1', {
      notifiedStartTime: later,
    });
    const call = email.queueEmailWithTemplate.mock.calls[0];
    expect(call[2]).toBe('ticket-buyer-message');
    expect(call[3].messageBody).toContain('Your ticket stays the same.');
    expect(queue.add).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'reminder', startMs: later.getTime() }),
      expect.anything(),
    );
  });

  it('sends nothing when the time did not really change', async () => {
    await svc.sendChange({
      kind: 'event-changed',
      tenantId: 't1',
      schemaName: 'grace',
      eventId: 'e1',
    });
    expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
  });

  describe('when the event is cancelled', () => {
    const cancelledEvent = {
      id: 'e1',
      name: 'Night of Worship',
      startTime: start,
      cancelledAt: new Date(),
      cancelReason: 'The venue is no longer available.',
    };
    const job = {
      kind: 'event-cancelled' as const,
      tenantId: 't1',
      schemaName: 'grace',
      eventId: 'e1',
    };

    beforeEach(() => {
      repos.event.findOne.mockResolvedValue(cancelledEvent);
      repos.tenant.findOne.mockResolvedValue({
        id: 't1',
        subdomain: 'grace',
        timezone: 'Africa/Lagos',
        name: 'Grace Chapel',
        supportEmail: 'events@example.org',
      });
      repos.order.find = jest.fn().mockResolvedValue([
        {
          id: 'o1',
          email: 'ada@example.com',
          buyerName: 'Ada Okafor',
          reference: 'TKT-NW-AAAA',
          status: 'paid',
          amountMinor: '1000000',
          currency: 'NGN',
        },
        {
          id: 'o2',
          email: 'tunde@example.com',
          buyerName: 'Tunde Bello',
          reference: 'TKT-NW-BBBB',
          status: 'free',
          amountMinor: '0',
          currency: 'NGN',
        },
      ]);
      repos.order.update = jest.fn().mockResolvedValue({ affected: 1 });
    });

    it('tells paid buyers the church has their money and will refund it, and free places that nothing was paid', async () => {
      await svc.sendCancelled(job);
      const calls = email.queueEmailWithTemplate.mock.calls;
      expect(calls).toHaveLength(2);
      const [to, subject, template, data, , , route] = calls[0];
      expect(to).toBe('ada@example.com');
      expect(subject).toBe('Cancelled: Night of Worship');
      expect(template).toBe('ticket-event-cancelled');
      expect(route).toBe('tenant');
      expect(data).toEqual(
        expect.objectContaining({
          paid: 'yes',
          churchName: 'Grace Chapel',
          contactEmail: 'events@example.org',
          reason: 'The venue is no longer available.',
        }),
      );
      expect(data.amountPaid).toMatch(/10,000/);
      expect(calls[1][3]).toEqual(
        expect.objectContaining({ paid: '', amountPaid: '' }),
      );
    });

    it('never emails an order twice: each one is claimed first', async () => {
      repos.order.update.mockResolvedValueOnce({ affected: 0 });
      await svc.sendCancelled(job);
      expect(email.queueEmailWithTemplate).toHaveBeenCalledTimes(1);
      expect(repos.order.update).toHaveBeenCalledWith(
        { id: 'o1', cancelNoticeSentAt: expect.anything() },
        { cancelNoticeSentAt: expect.any(Date) },
      );
    });

    it('waits while the church email is down, for the recovery hook to send', async () => {
      health.isUsable.mockResolvedValue(false);
      await svc.sendCancelled(job);
      expect(repos.order.update).not.toHaveBeenCalled();
      expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
    });

    it('drops the day-before reminder', async () => {
      await svc.sendReminder({
        kind: 'reminder',
        tenantId: 't1',
        schemaName: 'grace',
        eventId: 'e1',
        startMs: start.getTime(),
      });
      expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
    });
  });
});
