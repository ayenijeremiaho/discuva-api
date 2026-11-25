import { ChurchSetting } from '../../church-settings/entity/church-setting.entity';
import {
  formatWindow,
  readOnlineWindowMinutes,
} from '../../attendance/util/online-window';
import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue, OnQueueFailed, Process, Processor } from '@nestjs/bull';
import { Job, Queue } from 'bull';
import { InjectRepository } from '@nestjs/typeorm';
import { In, Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { Event } from '../../event/entity/event.entity';
import { Attendance } from '../../attendance/entity/attendance.entity';
import { AttendanceStatusEnum } from '../../attendance/enums/check-in.enum';
import { EmailQueueService } from '../../utility/service/email-queue.service';
import { EmailCategory } from '../../utility/email-provider/email-category.enum';
import { FollowUpService } from '../service/follow-up.service';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import {
  buildJobEnvelope,
  TenantJobEnvelope,
} from '../../tenant/utility/job-envelope';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { NotificationDispatchService } from '../../utility/service/notification-dispatch.service';
import { ReminderSettingsService } from '../../reminder-settings/service/reminder-settings.service';
import { ReminderSettingKey } from '../../reminder-settings/enum/reminder-setting-key.enum';
import { PushNotificationKey } from '../../notification-catalogue/push-catalogue';

export const FOLLOW_UP_QUEUE = 'follow-up';
export const POST_EVENT_JOB = 'post-event';
export const ONLINE_WINDOW_CLOSED_JOB = 'online-window-closed';
export const THANK_YOU_JOB = 'thank-you';
const THANK_YOU_MAX_DELAY_MINUTES = 180;

export interface ThankYouJobData extends TenantJobEnvelope {
  eventId: string;
}

// The earliest non-negative value set in Reminder Settings, capped at 3 hours.
export function thankYouDelayMinutes(thresholds: number[]): number {
  const valid = thresholds.filter((m) => Number.isFinite(m) && m >= 0);
  return valid.length
    ? Math.min(Math.min(...valid), THANK_YOU_MAX_DELAY_MINUTES)
    : 0;
}

export interface PostEventJobData extends TenantJobEnvelope {
  eventId: string;
}

export interface OnlineWindowClosedJobData extends TenantJobEnvelope {
  eventId: string;
}

@Injectable()
@Processor(FOLLOW_UP_QUEUE)
export class PostEventProcessor {
  private readonly logger = new Logger(PostEventProcessor.name);
  private readonly defaultWindowHours: number;
  private readonly churchName: string;

  constructor(
    private readonly configService: ConfigService,
    private readonly emailQueueService: EmailQueueService,
    private readonly followUpService: FollowUpService,
    @InjectQueue(FOLLOW_UP_QUEUE)
    private readonly followUpQueue: Queue,
    @InjectRepository(Event)
    private readonly eventRepo: Repository<Event>,
    @InjectRepository(Attendance)
    private readonly attendanceRepo: Repository<Attendance>,
    @InjectRepository(ChurchSetting)
    private readonly settingRepo: Repository<ChurchSetting>,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
    private readonly notifications: NotificationDispatchService,
    private readonly reminderSettings: ReminderSettingsService,
  ) {
    this.defaultWindowHours =
      this.configService.get<number>('ONLINE_CHECKIN_WINDOW_HOURS') ?? 3;
    this.churchName = this.configService.get<string>('CHURCH_NAME');
  }

  @Process(POST_EVENT_JOB)
  async handlePostEvent(job: Job<PostEventJobData>): Promise<void> {
    return runInTenantContext(this.cls, this.txHost, job.data, () =>
      this.doHandlePostEvent(job.data),
    );
  }

  private async doHandlePostEvent(data: PostEventJobData): Promise<void> {
    const { eventId } = data;
    this.logger.log(`Processing post-event job for event ${eventId}`);

    const event = await this.eventRepo.findOne({ where: { id: eventId } });
    if (!event) {
      this.logger.warn(`Event ${eventId} not found; skipping post-event job`);
      return;
    }
    if (event.cancelledAt) return;

    const attendances = await this.attendanceRepo.find({
      where: { event: { id: eventId } },
      relations: ['member'],
    });

    if (!event.thankYouSentAt) await this.scheduleThankYou(event);

    if (!event.onlineAttendanceEnabled || event.onlineNotificationSentAt)
      return;

    const absentMembers = attendances.filter(
      (a) => a.status === AttendanceStatusEnum.ABSENT,
    );

    if (!absentMembers.length) return;

    const { minutes: windowMinutes } = await readOnlineWindowMinutes(
      this.settingRepo,
      this.defaultWindowHours,
    );
    const sentAt = new Date();
    await this.eventRepo.update(eventId, {
      onlineNotificationSentAt: sentAt,
      onlineConfirmClosesAt: new Date(
        sentAt.getTime() + windowMinutes * 60_000,
      ),
    });

    // The service's page in this church's member app, where "Confirm Online Attendance" lives.
    const confirmUrl = await this.emailQueueService.resolveMemberUrl(
      `/events/${eventId}`,
    );
    for (const record of absentMembers) {
      if (!record.member?.email) continue;
      this.emailQueueService
        .queueEmailWithTemplate(
          record.member.email,
          `Did you attend ${event.name} online?`,
          'online-attendance-request',
          {
            name: record.member.firstname,
            eventName: event.name,
            churchName: this.churchName,
            eventId,
            confirmUrl,
            windowHours: Math.round((windowMinutes / 60) * 100) / 100,
            windowLabel: formatWindow(windowMinutes),
          },
          undefined,
          EmailCategory.FOLLOW_UP,
        )
        .catch(this.emailQueueService.logFailure);
    }

    this.logger.log(
      `Queued ${absentMembers.length} online-confirm email(s) for event "${event.name}"`,
    );

    const delayMs = windowMinutes * 60_000;
    await this.followUpQueue.add(
      ONLINE_WINDOW_CLOSED_JOB,
      { eventId, ...buildJobEnvelope(this.cls) },
      { delay: delayMs, attempts: 3, backoff: { type: 'fixed', delay: 5000 } },
    );
  }

  // Counted from the service's end, as services often run over and people should get it once they've left.
  private async scheduleThankYou(event: Event): Promise<void> {
    const { enabled, thresholds } = await this.reminderSettings.getConfig(
      ReminderSettingKey.THANK_YOU,
    );
    if (!enabled) return;
    const sendAt =
      new Date(event.endTime).getTime() +
      thankYouDelayMinutes(thresholds) * 60_000;
    await this.followUpQueue.add(
      THANK_YOU_JOB,
      { eventId: event.id, ...buildJobEnvelope(this.cls) },
      {
        delay: Math.max(0, sendAt - Date.now()),
        jobId: `thank-you:${this.cls.get('schemaName') ?? ''}:${event.id}`,
        attempts: 2,
        backoff: { type: 'fixed', delay: 5000 },
      },
    );
  }

  @Process(THANK_YOU_JOB)
  async handleThankYou(job: Job<ThankYouJobData>): Promise<void> {
    return runInTenantContext(this.cls, this.txHost, job.data, () =>
      this.sendThankYou(job.data.eventId),
    );
  }

  private async sendThankYou(eventId: string): Promise<void> {
    const event = await this.eventRepo.findOne({ where: { id: eventId } });
    if (!event || event.thankYouSentAt || event.cancelledAt) return;

    const attended = await this.attendanceRepo.find({
      where: {
        event: { id: eventId },
        status: In([AttendanceStatusEnum.PRESENT, AttendanceStatusEnum.LATE]),
      },
      relations: ['member'],
    });
    const members = attended.map((a) => a.member).filter(Boolean);
    // Marked before sending: a retry must not thank anyone twice.
    await this.eventRepo.update(eventId, { thankYouSentAt: new Date() });
    if (!members.length) return;

    const ids = members.map((m) => m.id);
    await this.notifications.notifyMember({
      category: EmailCategory.FOLLOW_UP,
      push: {
        memberIds: ids,
        key: PushNotificationKey.THANK_YOU_ATTENDANCE,
        vars: { event_name: event.name },
        url: `/events/${eventId}`,
        idempotencyKey: `thank-you:${eventId}`,
      },
    });
    const pushOnly = await this.notifications.pushCovered(
      EmailCategory.FOLLOW_UP,
      ids,
    );
    let emailed = 0;
    for (const member of members) {
      if (!member.email || pushOnly.has(member.id)) continue;
      this.emailQueueService
        .queueEmailWithTemplate(
          member.email,
          `Thank you for attending — ${event.name}`,
          'thank-you-attendance',
          {
            name: member.firstname,
            eventName: event.name,
            churchName: this.churchName,
          },
          undefined,
          EmailCategory.FOLLOW_UP,
        )
        .catch(this.emailQueueService.logFailure);
      emailed++;
    }
    this.logger.log(
      `Thanked ${members.length} attendee(s) of "${event.name}" (${emailed} email(s))`,
    );
  }

  @Process(ONLINE_WINDOW_CLOSED_JOB)
  async handleOnlineWindowClosed(
    job: Job<OnlineWindowClosedJobData>,
  ): Promise<void> {
    return runInTenantContext(this.cls, this.txHost, job.data, () =>
      this.doHandleOnlineWindowClosed(job.data),
    );
  }

  private async doHandleOnlineWindowClosed(
    data: OnlineWindowClosedJobData,
  ): Promise<void> {
    const { eventId } = data;
    this.logger.log(
      `Online window closed for event ${eventId}; creating follow-up tasks`,
    );

    const nonResponders = await this.attendanceRepo.find({
      where: { event: { id: eventId }, status: AttendanceStatusEnum.ABSENT },
      relations: ['member'],
    });

    let created = 0;
    for (const record of nonResponders) {
      if (!record.member) continue;
      const task = await this.followUpService.createTaskForOnlineNonResponder(
        record.member.id,
        eventId,
      );
      if (task) created++;
    }

    this.logger.log(
      `Created ${created} follow-up task(s) for online non-responders on event ${eventId}`,
    );
  }

  @OnQueueFailed()
  onFailed(job: Job, error: Error): void {
    this.logger.error(
      `Follow-up job "${job.name}" (${job.id}) failed: ${error.message}`,
    );
  }
}
