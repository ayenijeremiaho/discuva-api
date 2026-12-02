import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { Repository } from 'typeorm';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { Admin } from '../../admin/entity/admin.entity';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { UtilityService } from '../../utility/service/utility.service';
import { PushNotificationService } from '../../push-notification/service/push-notification.service';
import { ConnectionHealth } from '../entity/connection-health.entity';
import {
  CONNECTION_EFFECT,
  CONNECTION_KIND_LABEL,
  ConnectionKind,
} from '../connection-health.constants';

interface Recipient {
  memberId: string;
  email: string | null;
  firstname: string | null;
}

// Tells the people who can fix a connection, by Discuva's own email (the church's may be what broke) and push.
@Injectable()
export class ConnectionAlertService {
  private readonly logger = new Logger(ConnectionAlertService.name);

  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(Admin)
    private readonly adminRepo: Repository<Admin>,
    private readonly utility: UtilityService,
    private readonly push: PushNotificationService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
  ) {}

  problem(row: ConnectionHealth): Promise<void> {
    const name = connectionName(row);
    const heading = row.providerDown
      ? `${row.provider ?? name} is having problems`
      : `${name} stopped working`;
    const message = row.providerDown
      ? `${row.provider ?? name} is failing for many churches right now. There's nothing for you to fix; we'll tell you when it's back. ${CONNECTION_EFFECT[row.kind]}`
      : `${row.problem ?? 'It stopped working.'} ${CONNECTION_EFFECT[row.kind]} Open Settings → Connections in the admin portal to fix it.`;
    return this.send(
      row,
      heading,
      message,
      `connection:${row.id}:${row.failingSince?.toISOString() ?? ''}`,
    );
  }

  reminder(row: ConnectionHealth): Promise<void> {
    const name = connectionName(row);
    return this.send(
      row,
      `Reminder: ${name} still isn't working`,
      `${row.problem ?? 'It stopped working.'} ${CONNECTION_EFFECT[row.kind]} Open Settings → Connections in the admin portal to fix it.`,
      `connection-reminder:${row.id}:${row.remindersSent}`,
    );
  }

  warning(row: ConnectionHealth): Promise<void> {
    const name = connectionName(row);
    return this.send(
      row,
      `${name} needs attention soon`,
      `${row.problem ?? ''} It still works for now. Open Settings → Connections in the admin portal.`,
      `connection-warning:${row.id}:${row.problem ?? ''}`,
    );
  }

  private async send(
    row: ConnectionHealth,
    heading: string,
    message: string,
    idempotencyKey: string,
  ): Promise<void> {
    const tenant = await this.tenantRepo.findOne({
      where: { id: row.tenantId },
      select: { id: true, schemaName: true },
    });
    if (!tenant) return;
    await runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId: tenant.id, schemaName: tenant.schemaName },
      async () => {
        const people = await this.recipients();
        people
          .filter((p) => p.email)
          .forEach((p) =>
            this.utility.sendSystemEmailWithTemplate(
              p.email!,
              heading,
              'admin-security-notice',
              { name: p.firstname ?? 'Admin', heading, message },
            ),
          );
        await this.push
          .dispatchToMemberIds(
            people.map((p) => p.memberId),
            {
              idempotencyKey,
              title: heading.slice(0, 60),
              body: message.slice(0, 150),
              url: '/home',
            },
          )
          .catch((err: Error) =>
            this.logger.warn(`Connection push not sent: ${err.message}`),
          );
      },
    );
  }

  // Owners, plus admins whose role can change connection settings.
  private async recipients(): Promise<Recipient[]> {
    const admins = await this.adminRepo
      .createQueryBuilder('a')
      .innerJoin('a.member', 'm')
      .leftJoin('a.adminRole', 'r')
      .select(['a.id', 'm.id', 'm.email', 'm.firstname'])
      .where('a.isActive = true')
      .andWhere('(a.isOwner = true OR :perm = ANY(r.permissions))', {
        perm: AdminPermission.COMMUNICATION_PROVIDERS_WRITE,
      })
      .getRawMany<{
        m_id: string;
        m_email: string | null;
        m_firstname: string | null;
      }>();
    const seen = new Set<string>();
    return admins
      .filter((a) => !seen.has(a.m_id) && seen.add(a.m_id))
      .map((a) => ({
        memberId: a.m_id,
        email: a.m_email,
        firstname: a.m_firstname,
      }));
  }
}

export function connectionName(row: ConnectionHealth): string {
  const kind = CONNECTION_KIND_LABEL[row.kind as ConnectionKind];
  return row.provider ? `${kind} (${row.provider})` : kind;
}
