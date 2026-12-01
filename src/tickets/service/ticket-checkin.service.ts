import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { Brackets, Repository } from 'typeorm';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { Event } from '../../event/entity/event.entity';
import { Member } from '../../member/entity/member.entity';
import { DepartmentAccessService } from '../../department/service/department-access.service';
import { DepartmentCapability } from '../../department/enums/department-capability.enum';
import { DiscoverPublicService } from '../../discover/service/discover-public.service';
import { UtilityService } from '../../utility/service/utility.service';
import { EventTicketSettings } from '../entity/event-ticket-settings.entity';
import { TicketOrder } from '../entity/ticket-order.entity';
import { TicketOrderItem } from '../entity/ticket-order-item.entity';
import { SelfCheckin, TicketOrderStatus } from '../tickets.constants';

export type DoorProblem =
  'ALREADY_IN' | 'REFUNDED' | 'NOT_PAID' | 'WRONG_EVENT';

// The door list opens this long before the start and stays open until the end.
const DOOR_OPENS_HOURS = 3;
const SELF_OPENS_HOURS = 1;
// Self check-in accepts a phone this close to the event's pin, plus its reported accuracy (capped).
const SELF_DISTANCE_M = 250;
const MAX_LOOKUP = 10;

@Injectable()
export class TicketCheckinService {
  constructor(
    @InjectRepository(Event)
    private readonly eventRepo: Repository<Event>,
    @InjectRepository(EventTicketSettings)
    private readonly settingsRepo: Repository<EventTicketSettings>,
    @InjectRepository(TicketOrder)
    private readonly orderRepo: Repository<TicketOrder>,
    @InjectRepository(TicketOrderItem)
    private readonly itemRepo: Repository<TicketOrderItem>,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    private readonly departments: DepartmentAccessService,
    private readonly discover: DiscoverPublicService,
    private readonly cls: ClsService<AppClsStore>,
  ) {}

  // Member app: ushers in a department with "Event door check-in".
  async assertUsher(memberId: string): Promise<void> {
    await this.departments.assertHasCapability(
      memberId,
      DepartmentCapability.EVENT_DOOR_CHECK_IN,
      'Only workers in a department with Event door check-in can do this.',
    );
  }

  async usherName(memberId: string): Promise<string> {
    const m = await this.memberRepo.findOne({
      where: { id: memberId },
      select: { id: true, firstname: true, lastname: true },
    });
    return [m?.firstname, m?.lastname].filter(Boolean).join(' ') || 'Usher';
  }

  // Ticketed events whose door is open now (3 hours before the start until the end).
  async openDoors() {
    const now = new Date();
    const soon = new Date(now.getTime() + DOOR_OPENS_HOURS * 3_600_000);
    const events = await this.eventRepo
      .createQueryBuilder('e')
      .innerJoin(
        EventTicketSettings,
        's',
        's.event_id = e.id AND s.selling = true',
      )
      .select(['e.id', 'e.name', 'e.startTime', 'e.endTime'])
      .where('e.start_time <= :soon AND e.end_time >= :now', { soon, now })
      .andWhere('e.cancelled_at IS NULL')
      .orderBy('e.start_time', 'ASC')
      .getMany();
    return Promise.all(
      events.map(async (e) => ({
        id: e.id,
        name: e.name,
        startTime: e.startTime,
        endTime: e.endTime,
        ...(await this.counts(e.id)),
      })),
    );
  }

  async door(eventId: string) {
    const event = await this.event(eventId);
    return {
      event: {
        id: event.id,
        name: event.name,
        startTime: event.startTime,
        endTime: event.endTime,
      },
      ...(await this.counts(eventId)),
    };
  }

  // Scan (exact TKT- code) or search by name, email or code; a code from another event says so.
  async lookup(eventId: string, q: string) {
    await this.event(eventId);
    const term = q.trim();
    if (term.length < 2) return { matches: [] };
    const code = term.toUpperCase();
    if (/^TKT-[A-Z]{2}-[A-Z0-9]{4}$/.test(code)) {
      const order = await this.orderRepo.findOne({
        where: { reference: code },
        relations: ['items', 'items.ticketType'],
      });
      if (!order) return { matches: [] };
      if (order.eventId !== eventId) {
        const other = await this.eventRepo.findOne({
          where: { id: order.eventId },
          select: { id: true, name: true },
        });
        return {
          matches: [
            {
              ...this.match(order),
              problem: 'WRONG_EVENT' as DoorProblem,
              otherEvent: other?.name ?? null,
            },
          ],
        };
      }
      return { matches: [this.match(order)] };
    }
    const like = `%${term}%`;
    const orders = await this.orderRepo
      .createQueryBuilder('o')
      .leftJoinAndSelect('o.items', 'i')
      .leftJoinAndSelect('i.ticketType', 't')
      .where('o.event_id = :eventId', { eventId })
      .andWhere("o.status IN ('paid', 'free', 'refunded')")
      .andWhere(
        new Brackets((w) =>
          w
            .where('o.buyer_name ILIKE :like', { like })
            .orWhere('o.email ILIKE :like', { like })
            .orWhere('o.reference ILIKE :like', { like }),
        ),
      )
      .orderBy('o.buyerName', 'ASC')
      .take(MAX_LOOKUP)
      .getMany();
    return { matches: orders.map((o) => this.match(o)) };
  }

  // Lets in some or all of an order; repeat scans of a fully used ticket are refused.
  async checkIn(
    eventId: string,
    orderId: string,
    count: number | undefined,
    by: string,
    method: 'door' | 'self' = 'door',
  ) {
    const order = await this.orderRepo.findOne({
      where: { id: orderId },
      relations: ['items', 'items.ticketType'],
    });
    if (!order) throw new NotFoundException('Ticket not found.');
    if ((await this.event(eventId)).cancelledAt)
      throw new BadRequestException('This event was cancelled.');
    const problem = this.problemOf(order, eventId);
    if (problem && problem !== 'ALREADY_IN')
      throw new BadRequestException(problemText(problem));
    const remaining = order.items.reduce(
      (n, i) => n + (i.quantity - i.checkedIn),
      0,
    );
    if (!remaining) throw new BadRequestException(problemText('ALREADY_IN'));
    let todo = Math.min(count ?? remaining, remaining);
    if (todo < 1)
      throw new BadRequestException('Check in at least one person.');
    for (const item of order.items) {
      const take = Math.min(item.quantity - item.checkedIn, todo);
      if (!take) continue;
      // The WHERE keeps two ushers scanning the same code at once from letting in more than were bought.
      const rows = await this.itemRepo.query(
        `UPDATE ticket_order_items SET checked_in = checked_in + $2, updated_at = now()
         WHERE id = $1 AND checked_in + $2 <= quantity RETURNING id`,
        [item.id, take],
      );
      if (!(Array.isArray(rows[0]) ? rows[0].length : rows.length))
        throw new BadRequestException(problemText('ALREADY_IN'));
      item.checkedIn += take;
      todo -= take;
      if (!todo) break;
    }
    await this.orderRepo.update(order.id, {
      checkedInAt: new Date(),
      checkedInBy: by.slice(0, 120),
      checkinMethod: method,
    });
    return {
      ...this.match({
        ...order,
        checkedInAt: new Date(),
        checkedInBy: by,
        checkinMethod: method,
      }),
      ...(await this.counts(eventId)),
    };
  }

  // Self check-in from the buyer's own ticket page, when the church allows it.
  async selfCheckIn(
    order: TicketOrder,
    location: { latitude?: number; longitude?: number; accuracy?: number },
    venueCode?: string,
  ) {
    const settings = await this.settingsRepo.findOneBy({
      eventId: order.eventId,
    });
    const mode = settings?.selfCheckin ?? SelfCheckin.OFF;
    const allFree = order.items.every((i) => Number(i.unitPriceMinor) === 0);
    if (mode === SelfCheckin.OFF || (mode === SelfCheckin.FREE && !allFree))
      throw new ForbiddenException('Show this ticket at the door.');
    const event = await this.discover.event(order.eventId);
    if (event.cancelledAt)
      throw new BadRequestException('This event was cancelled.');
    const now = Date.now();
    const opens =
      new Date(event.startsAt).getTime() - SELF_OPENS_HOURS * 3_600_000;
    if (now < opens)
      throw new BadRequestException(
        `Check-in opens at ${new Date(opens).toLocaleTimeString('en-GB', { timeZone: event.timezone, hour: 'numeric', minute: '2-digit', hour12: true })}.`,
      );
    if (now > new Date(event.endsAt).getTime())
      throw new BadRequestException('This event has ended.');
    const byCode =
      !!venueCode &&
      !!settings?.venueCode &&
      venueCode.trim() === settings.venueCode;
    const byPlace =
      location.latitude !== undefined &&
      location.longitude !== undefined &&
      event.latitude !== null &&
      event.longitude !== null &&
      UtilityService.calculateDistanceInMeters(
        location.latitude,
        location.longitude,
        event.latitude,
        event.longitude,
      ) -
        Math.min(location.accuracy ?? 0, SELF_DISTANCE_M) <=
        SELF_DISTANCE_M;
    if (!byCode && !byPlace)
      throw new BadRequestException(
        "You don't seem to be at the venue. Move inside and try again, or type the code shown at the entrance.",
      );
    return this.checkIn(
      order.eventId,
      order.id,
      undefined,
      'Checked in by guest',
      'self',
    );
  }

  private match(order: TicketOrder) {
    const total = order.items.reduce((n, i) => n + i.quantity, 0);
    const checkedIn = order.items.reduce((n, i) => n + i.checkedIn, 0);
    return {
      orderId: order.id,
      reference: order.reference,
      name: order.buyerName,
      status: order.status,
      lines: order.items.map((i) => ({
        name: i.ticketType?.name ?? 'Ticket',
        quantity: i.quantity,
        checkedIn: i.checkedIn,
      })),
      total,
      checkedIn,
      checkedInAt: order.checkedInAt,
      checkedInBy: order.checkedInBy,
      checkinMethod: order.checkinMethod,
      problem: this.problemOf(order, order.eventId),
    };
  }

  private problemOf(order: TicketOrder, eventId: string): DoorProblem | null {
    if (order.eventId !== eventId) return 'WRONG_EVENT';
    if (order.status === TicketOrderStatus.REFUNDED) return 'REFUNDED';
    if (
      order.status !== TicketOrderStatus.PAID &&
      order.status !== TicketOrderStatus.FREE
    )
      return 'NOT_PAID';
    if (order.items.every((i) => i.checkedIn >= i.quantity))
      return 'ALREADY_IN';
    return null;
  }

  // "86 of 139 in": tickets issued and checked in, from the order indexes.
  private async counts(
    eventId: string,
  ): Promise<{ in: number; tickets: number }> {
    const [row] = await this.itemRepo.query(
      `SELECT COALESCE(sum(i.quantity), 0)::int AS tickets, COALESCE(sum(i.checked_in), 0)::int AS "in"
       FROM ticket_order_items i JOIN ticket_orders o ON o.id = i.order_id
       WHERE o.event_id = $1 AND o.status IN ('paid', 'free')`,
      [eventId],
    );
    return { in: row?.in ?? 0, tickets: row?.tickets ?? 0 };
  }

  private async event(eventId: string) {
    const event = await this.eventRepo.findOne({
      where: { id: eventId },
      select: {
        id: true,
        name: true,
        startTime: true,
        endTime: true,
        cancelledAt: true,
      },
    });
    if (!event) throw new NotFoundException('Event not found.');
    return event;
  }
}

export function problemText(problem: DoorProblem): string {
  switch (problem) {
    case 'ALREADY_IN':
      return 'Everyone on this ticket is already checked in.';
    case 'REFUNDED':
      return 'This ticket was refunded and can’t be used.';
    case 'NOT_PAID':
      return "This ticket wasn't paid for.";
    default:
      return 'This ticket is for a different event.';
  }
}
