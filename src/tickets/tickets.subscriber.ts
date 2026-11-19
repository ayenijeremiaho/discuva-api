import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntitySubscriberInterface, UpdateEvent } from 'typeorm';
import { Event } from '../event/entity/event.entity';
import { TicketNoticeService } from './service/ticket-notice.service';

// A ticketed event whose start time changes tells its ticket holders (the notice job checks the time really moved).
@Injectable()
export class TicketsSubscriber implements EntitySubscriberInterface<Event> {
  private readonly logger = new Logger(TicketsSubscriber.name);

  constructor(
    @InjectDataSource() dataSource: DataSource,
    private readonly notices: TicketNoticeService,
  ) {
    dataSource.subscribers.push(this);
  }

  listenTo() {
    return Event;
  }

  afterUpdate(event: UpdateEvent<Event>): void {
    const moved = event.updatedColumns.some(
      (c) => c.propertyName === 'startTime',
    );
    const id =
      (event.entity as Event | undefined)?.id ?? event.databaseEntity?.id;
    if (!moved || !id) return;
    this.notices
      .eventMoved(id)
      .catch((err: Error) =>
        this.logger.warn(`Ticket change notice not queued: ${err.message}`),
      );
  }
}
