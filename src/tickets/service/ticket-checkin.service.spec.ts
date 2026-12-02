import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { TicketCheckinService } from './ticket-checkin.service';
import { SelfCheckin, TicketOrderStatus } from '../tickets.constants';

const order = (over: Record<string, unknown> = {}) => ({
  id: 'o1',
  eventId: 'e1',
  reference: 'TKT-NW-7K4Q',
  buyerName: 'The Eze family',
  status: TicketOrderStatus.PAID,
  checkedInAt: null,
  checkedInBy: null,
  checkinMethod: null,
  items: [
    {
      id: 'i1',
      quantity: 3,
      checkedIn: 0,
      unitPriceMinor: '500000',
      ticketType: { name: 'Regular' },
    },
    {
      id: 'i2',
      quantity: 2,
      checkedIn: 0,
      unitPriceMinor: '0',
      ticketType: { name: 'Free registration' },
    },
  ],
  ...over,
});

describe('TicketCheckinService', () => {
  let svc: TicketCheckinService;
  let repos: Record<string, any>;
  let discover: any;
  const soon = new Date(Date.now() + 30 * 60_000);

  beforeEach(() => {
    repos = {
      event: {
        findOne: jest
          .fn()
          .mockResolvedValue({ id: 'e1', name: 'Night of Worship' }),
      },
      settings: { findOneBy: jest.fn() },
      order: {
        findOne: jest.fn(),
        update: jest.fn(),
        createQueryBuilder: jest.fn(),
      },
      item: {
        query: jest
          .fn()
          .mockImplementation((sql: string) =>
            sql.startsWith('UPDATE')
              ? Promise.resolve([[{ id: 'x' }], 1])
              : Promise.resolve([{ tickets: 139, in: 86 }]),
          ),
      },
      member: { findOne: jest.fn() },
    };
    discover = {
      event: jest.fn().mockResolvedValue({
        startsAt: soon,
        endsAt: new Date(soon.getTime() + 3 * 3_600_000),
        latitude: 6.6018,
        longitude: 3.3515,
        timezone: 'Africa/Lagos',
      }),
    };
    svc = new TicketCheckinService(
      repos.event,
      repos.settings,
      repos.order,
      repos.item,
      repos.member,
      { assertHasCapability: jest.fn() } as any,
      discover,
      {} as any,
    );
  });

  it('checks part of a group in, oldest tickets first', async () => {
    repos.order.findOne.mockResolvedValue(order());
    const res = await svc.checkIn('e1', 'o1', 4, 'Femi Ade');
    expect(repos.item.query).toHaveBeenCalledWith(
      expect.stringContaining('checked_in + $2 <= quantity'),
      ['i1', 3],
    );
    expect(repos.item.query).toHaveBeenCalledWith(expect.any(String), [
      'i2',
      1,
    ]);
    expect(res.checkedIn).toBe(4);
    expect(res).toEqual(expect.objectContaining({ in: 86, tickets: 139 }));
    expect(repos.order.update).toHaveBeenCalledWith('o1', {
      checkedInAt: expect.any(Date),
      checkedInBy: 'Femi Ade',
      checkinMethod: 'door',
    });
  });

  it('refuses a ticket that is fully used', async () => {
    repos.order.findOne.mockResolvedValue(
      order({
        items: [{ id: 'i1', quantity: 1, checkedIn: 1, unitPriceMinor: '0' }],
      }),
    );
    await expect(svc.checkIn('e1', 'o1', undefined, 'Femi')).rejects.toThrow(
      'already checked in',
    );
  });

  it('refuses refunded tickets and tickets for another event', async () => {
    repos.order.findOne.mockResolvedValue(
      order({ status: TicketOrderStatus.REFUNDED }),
    );
    await expect(svc.checkIn('e1', 'o1', undefined, 'Femi')).rejects.toThrow(
      'refunded',
    );
    repos.order.findOne.mockResolvedValue(order({ eventId: 'e2' }));
    await expect(svc.checkIn('e1', 'o1', undefined, 'Femi')).rejects.toThrow(
      'different event',
    );
  });

  it('stops two ushers letting in more people than were bought', async () => {
    repos.order.findOne.mockResolvedValue(order());
    repos.item.query.mockResolvedValueOnce([[], 0]);
    await expect(svc.checkIn('e1', 'o1', 1, 'Femi')).rejects.toThrow(
      BadRequestException,
    );
  });

  it('says which event a scanned code belongs to', async () => {
    repos.order.findOne.mockResolvedValue(order({ eventId: 'e2' }));
    repos.event.findOne
      .mockResolvedValueOnce({ id: 'e1', name: 'Night of Worship' })
      .mockResolvedValueOnce({ id: 'e2', name: 'Youth Praise Jam' });
    const { matches } = await svc.lookup('e1', 'tkt-nw-7k4q');
    expect(matches[0]).toEqual(
      expect.objectContaining({
        problem: 'WRONG_EVENT',
        otherEvent: 'Youth Praise Jam',
      }),
    );
  });

  describe('self check-in', () => {
    beforeEach(() => repos.order.findOne.mockResolvedValue(order()));

    it('is off unless the church turns it on', async () => {
      repos.settings.findOneBy.mockResolvedValue({
        selfCheckin: SelfCheckin.OFF,
      });
      await expect(svc.selfCheckIn(order() as any, {})).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('keeps paid tickets at the door when only free registrations may self check in', async () => {
      repos.settings.findOneBy.mockResolvedValue({
        selfCheckin: SelfCheckin.FREE,
      });
      await expect(svc.selfCheckIn(order() as any, {})).rejects.toThrow(
        'Show this ticket at the door.',
      );
    });

    it('lets people in at the venue', async () => {
      repos.settings.findOneBy.mockResolvedValue({
        selfCheckin: SelfCheckin.ALL,
        venueCode: '4827',
      });
      const res = await svc.selfCheckIn(order() as any, {
        latitude: 6.6019,
        longitude: 3.3516,
        accuracy: 20,
      });
      expect(res.checkedIn).toBe(5);
      expect(repos.order.update).toHaveBeenCalledWith(
        'o1',
        expect.objectContaining({
          checkinMethod: 'self',
          checkedInBy: 'Checked in by guest',
        }),
      );
    });

    it('accepts the venue code when location is off, and refuses far-away phones', async () => {
      repos.settings.findOneBy.mockResolvedValue({
        selfCheckin: SelfCheckin.ALL,
        venueCode: '4827',
      });
      await expect(
        svc.selfCheckIn(order() as any, { latitude: 6.45, longitude: 3.4 }),
      ).rejects.toThrow("don't seem to be at the venue");
      await expect(
        svc.selfCheckIn(order() as any, {}, '4827'),
      ).resolves.toBeTruthy();
    });

    it('opens an hour before the start', async () => {
      repos.settings.findOneBy.mockResolvedValue({
        selfCheckin: SelfCheckin.ALL,
        venueCode: '4827',
      });
      discover.event.mockResolvedValue({
        startsAt: new Date(Date.now() + 5 * 3_600_000),
        endsAt: new Date(Date.now() + 8 * 3_600_000),
        latitude: 6.6,
        longitude: 3.35,
        timezone: 'Africa/Lagos',
      });
      await expect(svc.selfCheckIn(order() as any, {}, '4827')).rejects.toThrow(
        'Check-in opens at',
      );
    });
  });
});
