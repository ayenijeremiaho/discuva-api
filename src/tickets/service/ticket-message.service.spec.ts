import { TicketMessageService } from './ticket-message.service';
import * as tenantContext from '../../tenant/utility/run-in-tenant-context';
import {
  TicketChannel,
  TicketMessageKind,
} from '../entity/ticket-message.entity';
import { mockConnectionHealth } from '../../connection-health/connection-health.testing';

describe('TicketMessageService', () => {
  let svc: TicketMessageService;
  let qb: any;
  let repos: Record<string, any>;
  let email: any;
  let sms: any;
  let push: any;
  let smsConfig: any;
  let health: ReturnType<typeof mockConnectionHealth>;
  const people = [
    {
      orderId: 'o1',
      name: 'Ada Okafor',
      email: 'ada@example.com',
      phone: '0803',
      reference: 'TKT-NW-AAAA',
    },
    {
      orderId: 'o2',
      name: 'Tunde Bakare',
      email: 'tunde@example.com',
      phone: null,
      reference: 'TKT-NW-BBBB',
    },
  ];

  beforeEach(() => {
    qb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      getRawMany: jest.fn().mockResolvedValue(people),
    };
    repos = {
      message: {
        create: jest.fn((v) => ({ id: 'm1', ...v })),
        save: jest.fn(async (v) => v),
        findOneBy: jest.fn(),
        update: jest.fn(),
        find: jest.fn(),
      },
      order: {
        createQueryBuilder: jest.fn(() => qb),
        query: jest.fn().mockResolvedValue([{ id: 'mem1' }]),
      },
      event: {
        findOne: jest.fn().mockResolvedValue({
          id: 'e1',
          name: 'Night of Worship',
          startTime: new Date('2026-11-20T18:00:00Z'),
        }),
      },
      tenant: {
        findOne: jest.fn().mockResolvedValue({
          id: 't1',
          subdomain: 'grace',
          timezone: 'Africa/Lagos',
        }),
      },
    };
    email = {
      queueEmailWithTemplate: jest.fn().mockResolvedValue('1'),
      logFailure: jest.fn(),
    };
    sms = { send: jest.fn().mockResolvedValue({ acceptedCount: 1 }) };
    push = { dispatchToMemberIds: jest.fn().mockResolvedValue(undefined) };
    smsConfig = {
      resolveConfig: jest.fn().mockResolvedValue({ providerId: 'termii' }),
    };
    health = mockConnectionHealth();
    svc = new TicketMessageService(
      repos.message,
      repos.order,
      repos.event,
      repos.tenant,
      { add: jest.fn() } as any,
      {
        ticketPageUrl: (s: string, id: string) =>
          `https://discuva.org/tickets/${s}.${id}`,
      } as any,
      email,
      {
        resolveConfig: jest.fn().mockResolvedValue({ providerId: 'gmail' }),
      } as any,
      smsConfig,
      sms,
      push,
      health as any,
      { get: () => 't1' } as any,
      {} as any,
    );
    jest
      .spyOn(tenantContext, 'runInTenantContext')
      .mockImplementation((...args: any[]) => args[3]());
  });

  afterEach(() => jest.restoreAllMocks());

  it('counts who each channel reaches', async () => {
    const counts = await svc.audience('e1', { who: 'all' });
    expect(counts).toEqual(
      expect.objectContaining({
        people: 2,
        email: 2,
        sms: 1,
        push: 1,
        emailReady: true,
      }),
    );
  });

  it('sends promotions only to people who agreed, with a way out', async () => {
    repos.message.findOneBy.mockResolvedValue({
      id: 'm1',
      eventId: 'e1',
      kind: TicketMessageKind.PROMOTION,
      subject: 'Youth Praise Jam',
      body: 'Join us next month.',
      audience: { who: 'all' },
      channels: [TicketChannel.EMAIL, TicketChannel.SMS, TicketChannel.PUSH],
      sentAt: null,
    });
    await svc.deliver('t1', 'grace', 'm1');
    expect(qb.andWhere).toHaveBeenCalledWith(
      'o.keep_in_touch = true AND o.promo_opt_out_at IS NULL',
    );
    const [to, , template, data, , , route] =
      email.queueEmailWithTemplate.mock.calls[0];
    expect(to).toBe('ada@example.com');
    expect(template).toBe('ticket-buyer-message');
    expect(route).toBe('tenant');
    expect(data.unsubscribeUrl).toBe(
      'https://discuva.org/tickets/grace.o1?stop=promotions',
    );
    expect(sms.send.mock.calls[0][1]).toMatch(/Reply STOP to opt out\.$/);
    expect(repos.message.update).toHaveBeenCalledWith('m1', {
      recipients: 2,
      emailSent: 2,
      smsSent: 1,
      pushSent: 1,
      sentAt: expect.any(Date),
    });
  });

  it('skips email entirely while the church has no working email of its own', async () => {
    health.isUsable.mockResolvedValue(false);
    repos.message.findOneBy.mockResolvedValue({
      id: 'm1',
      eventId: 'e1',
      kind: TicketMessageKind.CHANGE,
      subject: 'change of time',
      body: 'Doors open at 6 pm.',
      audience: { who: 'types', typeIds: ['ty1'] },
      channels: [TicketChannel.EMAIL],
      sentAt: null,
    });
    await svc.deliver('t1', 'grace', 'm1');
    expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('i.ticket_type_id IN (:...typeIds)'),
      { typeIds: ['ty1'] },
    );
    expect(repos.message.update).toHaveBeenCalledWith(
      'm1',
      expect.objectContaining({ emailSent: 0 }),
    );
  });

  it('never sends the same message twice', async () => {
    repos.message.findOneBy.mockResolvedValue({ id: 'm1', sentAt: new Date() });
    await svc.deliver('t1', 'grace', 'm1');
    expect(qb.getRawMany).not.toHaveBeenCalled();
  });
});
