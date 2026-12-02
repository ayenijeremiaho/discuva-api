import { BadRequestException } from '@nestjs/common';
import { EventCancelService } from './event-cancel.service';
import { EventAudienceEnum } from '../../event/enums/event-audience.enum';
import { PushNotificationKey } from '../../notification-catalogue/push-catalogue';

describe('EventCancelService', () => {
  const start = new Date(Date.now() + 3 * 86_400_000);
  const end = new Date(start.getTime() + 2 * 3_600_000);
  const event = {
    id: 'e1',
    name: "Men's Breakfast",
    startTime: start,
    endTime: end,
    audience: EventAudienceEnum.EVERYONE,
    audienceGroupId: null,
    recurringEventId: null,
    showOnDiscover: false,
    cancelledAt: null,
  };
  let svc: EventCancelService;
  let eventRepo: any;
  let memberQb: any;
  let deps: Record<string, any>;
  const flush = () => new Promise((r) => setImmediate(r));

  const counts = (o: Partial<Record<string, unknown>> = {}) => [
    {
      paidOrders: 0,
      paidMinor: '0',
      currency: null,
      freeOrders: 0,
      plannedVisits: 0,
      ...o,
    },
  ];

  beforeEach(() => {
    eventRepo = {
      findOne: jest.fn().mockResolvedValue(event),
      find: jest.fn(),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      query: jest.fn(async (sql: string) =>
        sql.includes('rota_assignments')
          ? [
              { id: 'm2', kind: 'serving', dept: null },
              { id: 'm3', kind: 'programme', dept: 'd1' },
              { id: 'm9', kind: 'programme', dept: 'd1' },
            ]
          : counts(),
      ),
    };
    memberQb = {
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest.fn().mockResolvedValue([{ id: 'm1' }, { id: 'm2' }]),
    };
    deps = {
      member: {
        createQueryBuilder: jest.fn(() => memberQb),
        find: jest.fn().mockResolvedValue([
          { id: 'm1', email: 'a@example.com' },
          { id: 'm2', email: null },
        ]),
      },
      announcement: { create: jest.fn((v) => v), save: jest.fn() },
      series: { deactivate: jest.fn() },
      tickets: { cancelled: jest.fn() },
      visits: { eventCancelled: jest.fn().mockResolvedValue(0) },
      adverts: {
        returnableForEvent: jest
          .fn()
          .mockResolvedValue({ adverts: 0, credits: 0 }),
        endForEvent: jest.fn().mockResolvedValue({ adverts: 0, returned: 0 }),
      },
      dispatch: { notifyMember: jest.fn() },
      audit: { log: jest.fn() },
      tz: { get: jest.fn().mockResolvedValue('Africa/Lagos') },
    };
    svc = new EventCancelService(
      eventRepo,
      deps.member,
      deps.announcement,
      deps.series,
      deps.tickets,
      deps.visits,
      deps.adverts,
      deps.dispatch,
      deps.audit,
      deps.tz,
      { isActive: () => false } as any,
    );
  });

  it('previews who is told: the audience, people serving and programme parts, each person once', async () => {
    eventRepo.query.mockImplementation(async (sql: string) =>
      sql.includes('rota_assignments')
        ? [
            { id: 'm2', kind: 'serving', dept: null },
            { id: 'm3', kind: 'programme', dept: 'd1' },
          ]
        : counts({
            paidOrders: 35,
            paidMinor: '35000000',
            currency: 'NGN',
            freeOrders: 7,
            plannedVisits: 7,
          }),
    );
    deps.adverts.returnableForEvent.mockResolvedValue({
      adverts: 1,
      credits: 90,
    });
    const p = await svc.preview('e1');
    expect(p).toEqual(
      expect.objectContaining({
        dates: 1,
        paidOrders: 35,
        paidMinor: 35000000,
        freeOrders: 7,
        plannedVisits: 7,
        adverts: { adverts: 1, credits: 90 },
        members: 2,
        serving: 1,
        programme: 1,
        departments: 1,
        told: 3 + 35 + 7 + 7,
        nobodyToTell: false,
      }),
    );
  });

  it('says nobody needs to be told when nothing and no one is attached', async () => {
    memberQb.getMany.mockResolvedValue([]);
    eventRepo.query.mockImplementation(async (sql: string) =>
      sql.includes('rota_assignments') ? [] : counts(),
    );
    expect((await svc.preview('e1')).nobodyToTell).toBe(true);
  });

  it('cancels, then tells everyone once it is saved: push to each person, email only when asked', async () => {
    const res = await svc.cancel(
      'e1',
      { reason: 'Moved to next month.', emailMembers: false },
      'admin-member',
    );
    expect(eventRepo.update).toHaveBeenCalledWith(
      { id: expect.anything(), cancelledAt: expect.anything() },
      {
        cancelledAt: expect.any(Date),
        cancelReason: 'Moved to next month.',
        cancelledBy: 'admin-member',
      },
    );
    expect(deps.announcement.save).toHaveBeenCalled();
    expect(deps.dispatch.notifyMember).not.toHaveBeenCalled();
    await flush();
    expect(deps.tickets.cancelled).toHaveBeenCalledWith('e1');
    expect(deps.adverts.endForEvent).toHaveBeenCalledWith('e1');
    const { push, email } = deps.dispatch.notifyMember.mock.calls[0][0];
    expect(push.key).toBe(PushNotificationKey.EVENT_CANCELLED);
    expect(new Set(push.memberIds)).toEqual(new Set(['m1', 'm2', 'm3', 'm9']));
    expect(push.idempotencyKey).toBe('event-cancelled:e1');
    expect(push.vars.reason).toBe('Moved to next month.');
    expect(email).toBeUndefined();
    expect(res).toEqual({ cancelled: 1, told: 4, toRefund: 0 });
    expect(deps.audit.log).toHaveBeenCalledWith(
      'EVENT_CANCELLED',
      expect.objectContaining({ targetId: 'e1' }),
    );
  });

  it('emails members with an address when "Also email them" is ticked', async () => {
    await svc.cancel(
      'e1',
      { reason: 'Moved to next month.', emailMembers: true },
      'admin-member',
    );
    await flush();
    const { email } = deps.dispatch.notifyMember.mock.calls[0][0];
    expect(email.to).toEqual(['a@example.com']);
    expect(email.template).toBe('event-cancelled');
  });

  it('cancels this and all later dates of a series, and stops the series', async () => {
    const series = { ...event, recurringEventId: 's1' };
    eventRepo.findOne.mockResolvedValue(series);
    eventRepo.find.mockResolvedValue([
      series,
      {
        ...series,
        id: 'e2',
        startTime: new Date(start.getTime() + 7 * 86_400_000),
      },
    ]);
    const res = await svc.cancel(
      'e1',
      { reason: 'The group is taking a break.', scope: 'following' },
      'admin-member',
    );
    expect(res.cancelled).toBe(2);
    expect(deps.series.deactivate).toHaveBeenCalledWith('s1');
    expect(deps.visits.eventCancelled).toHaveBeenCalledTimes(2);
    await flush();
    const { push } = deps.dispatch.notifyMember.mock.calls[0][0];
    expect(push.vars.event_date).toMatch(/and 1 later date$/);
  });

  it('refuses past and already cancelled events', async () => {
    eventRepo.findOne.mockResolvedValueOnce({
      ...event,
      endTime: new Date(Date.now() - 1000),
    });
    await expect(
      svc.cancel('e1', { reason: 'Too late now.' }, 'a'),
    ).rejects.toThrow(BadRequestException);
    eventRepo.findOne.mockResolvedValueOnce({
      ...event,
      cancelledAt: new Date(),
    });
    await expect(svc.preview('e1')).rejects.toThrow('already cancelled');
  });
});
