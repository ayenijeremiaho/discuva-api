import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { Repository } from 'typeorm';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { TenantGivingProviderConfig } from '../../giving-checkout/entity/tenant-giving-provider-config.entity';
import { GivingProvider } from '../../giving-checkout/entity/giving-provider.entity';
import { TenantCommunicationProviderConfig } from '../../platform-admin/entity/tenant-communication-provider-config.entity';
import { CommunicationProvider } from '../../platform-admin/entity/communication-provider.entity';
import { TenantYoutubeIntegration } from '../../integrations/youtube/entity/tenant-youtube-integration.entity';
import { SocialAccount } from '../../social-media/entity/social-account.entity';
import { ConnectionHealth } from '../entity/connection-health.entity';
import {
  CONNECTION_EFFECT,
  ConnectionKind,
  ConnectionStatus,
} from '../connection-health.constants';

export type ConnectionState =
  'working' | 'warning' | 'failing' | 'provider_down' | 'not_connected';

export interface ConnectionView {
  kind: ConnectionKind;
  ref: string;
  provider: string | null;
  label: string | null;
  state: ConnectionState;
  problem: string | null;
  effect: string | null;
  lastSuccessAt: Date | null;
  lastFailureAt: Date | null;
  failingSince: Date | null;
  expiresAt: Date | null;
}

export interface ConsoleConnectionQuery {
  kind?: ConnectionKind;
  search?: string;
  page?: number;
  limit?: number;
}

const stateOf = (row?: ConnectionHealth): ConnectionState => {
  if (!row || row.status === ConnectionStatus.WORKING) return 'working';
  if (row.status === ConnectionStatus.WARNING) return 'warning';
  return row.providerDown ? 'provider_down' : 'failing';
};

@Injectable()
export class ConnectionViewService {
  constructor(
    @InjectRepository(ConnectionHealth)
    private readonly repo: Repository<ConnectionHealth>,
    @InjectRepository(TenantGivingProviderConfig)
    private readonly givingRepo: Repository<TenantGivingProviderConfig>,
    @InjectRepository(GivingProvider)
    private readonly givingProviderRepo: Repository<GivingProvider>,
    @InjectRepository(TenantCommunicationProviderConfig)
    private readonly commRepo: Repository<TenantCommunicationProviderConfig>,
    @InjectRepository(CommunicationProvider)
    private readonly commProviderRepo: Repository<CommunicationProvider>,
    @InjectRepository(TenantYoutubeIntegration)
    private readonly youtubeRepo: Repository<TenantYoutubeIntegration>,
    @InjectRepository(SocialAccount)
    private readonly socialRepo: Repository<SocialAccount>,
    private readonly cls: ClsService<AppClsStore>,
  ) {}

  // Every connection the church has set up, with its health; unused ones read as working until first use.
  async list(): Promise<ConnectionView[]> {
    const tenantId = this.cls.get('tenantId');
    const [health, giving, comms, youtube, social] = await Promise.all([
      this.repo.find({ where: { tenantId } }),
      this.givingRepo.find({ where: { tenantId, isActive: true } }),
      this.commRepo.find({ where: { tenantId, isActive: true } }),
      this.youtubeRepo.findOne({
        where: { tenantId, isActive: true },
        select: { id: true, channelTitle: true },
      }),
      this.socialRepo.find({
        where: { isConnected: true },
        select: { id: true, platform: true, displayName: true },
      }),
    ]);
    const providerIds = [
      ...giving.map((g) => g.providerId),
      ...comms.map((c) => c.providerId),
    ];
    const [givingNames, commProviders] = await Promise.all([
      providerIds.length ? this.givingProviderRepo.find() : [],
      providerIds.length ? this.commProviderRepo.find() : [],
    ]);
    const nameOf = (id: string) =>
      givingNames.find((p) => p.id === id)?.name ??
      commProviders.find((p) => p.id === id)?.name ??
      id;
    const channelOf = (id: string) =>
      commProviders.find((p) => p.id === id)?.channel;
    const byKey = new Map(health.map((h) => [`${h.kind}:${h.ref}`, h]));
    const view = (
      kind: ConnectionKind,
      ref: string,
      provider: string | null,
      label: string | null,
    ): ConnectionView => {
      const row = byKey.get(`${kind}:${ref}`);
      const state = stateOf(row);
      return {
        kind,
        ref,
        provider,
        label: label ?? row?.label ?? null,
        state,
        problem: row?.problem ?? null,
        effect: state === 'failing' ? CONNECTION_EFFECT[kind] : null,
        lastSuccessAt: row?.lastSuccessAt ?? null,
        lastFailureAt: row?.lastFailureAt ?? null,
        failingSince: row?.failingSince ?? null,
        expiresAt: row?.expiresAt ?? null,
      };
    };
    const missing = (kind: ConnectionKind): ConnectionView => ({
      ...view(kind, '', null, null),
      state: 'not_connected',
    });

    const email = comms.find((c) => channelOf(c.providerId) === 'email');
    const sms = comms.find((c) => channelOf(c.providerId) === 'sms');
    const givingConfig = giving.find((g) => g.purpose === 'giving');
    const ticketsConfig = giving.find((g) => g.purpose === 'tickets');
    return [
      email
        ? view(
            ConnectionKind.EMAIL,
            '',
            nameOf(email.providerId),
            email.senderIdentity,
          )
        : missing(ConnectionKind.EMAIL),
      givingConfig
        ? view(
            ConnectionKind.PAYMENT_GIVING,
            '',
            nameOf(givingConfig.providerId),
            null,
          )
        : missing(ConnectionKind.PAYMENT_GIVING),
      ...(ticketsConfig
        ? [
            view(
              ConnectionKind.PAYMENT_TICKETS,
              '',
              nameOf(ticketsConfig.providerId),
              null,
            ),
          ]
        : []),
      sms
        ? view(
            ConnectionKind.SMS,
            '',
            nameOf(sms.providerId),
            sms.senderIdentity,
          )
        : missing(ConnectionKind.SMS),
      ...social.map((a) =>
        view(ConnectionKind.SOCIAL, a.id, a.platform, a.displayName),
      ),
      youtube
        ? view(ConnectionKind.YOUTUBE, '', 'YouTube', youtube.channelTitle)
        : missing(ConnectionKind.YOUTUBE),
    ];
  }

  // For the admin portal's banner: only what's broken or about to be.
  async problems(): Promise<ConnectionView[]> {
    const tenantId = this.cls.get('tenantId');
    const rows = await this.repo
      .createQueryBuilder('h')
      .where('h.tenantId = :tenantId', { tenantId })
      .andWhere("h.status <> 'working'")
      .getMany();
    return rows.map((row) => {
      const state = stateOf(row);
      return {
        kind: row.kind,
        ref: row.ref,
        provider: row.provider,
        label: row.label,
        state,
        problem: row.problem,
        effect: state === 'failing' ? CONNECTION_EFFECT[row.kind] : null,
        lastSuccessAt: row.lastSuccessAt,
        lastFailureAt: row.lastFailureAt,
        failingSince: row.failingSince,
        expiresAt: row.expiresAt,
      };
    });
  }

  // Console: problems across churches, newest first, from the partial index.
  async consoleProblems(query: ConsoleConnectionQuery) {
    const limit = Math.min(query.limit ?? 25, 100);
    const page = Math.max(query.page ?? 1, 1);
    const qb = this.repo
      .createQueryBuilder('h')
      .innerJoin('tenants', 't', 't.id = h.tenant_id')
      .select([
        'h.id AS id',
        'h.tenant_id AS "tenantId"',
        't.name AS church',
        'h.kind AS kind',
        'h.provider AS provider',
        'h.label AS label',
        'h.status AS status',
        'h.provider_down AS "providerDown"',
        'h.problem AS problem',
        'h.failing_since AS "failingSince"',
        'h.last_failure_at AS "lastFailureAt"',
        'h.reminders_sent AS "remindersSent"',
      ])
      .where("h.status <> 'working'");
    if (query.kind) qb.andWhere('h.kind = :kind', { kind: query.kind });
    if (query.search?.trim())
      qb.andWhere('t.name ILIKE :search', {
        search: `%${query.search.trim()}%`,
      });
    const [items, total] = await Promise.all([
      qb
        .clone()
        .orderBy('h.last_failure_at', 'DESC', 'NULLS LAST')
        .offset((page - 1) * limit)
        .limit(limit)
        .getRawMany(),
      qb.clone().getCount(),
    ]);
    return {
      items: items.map((i) => ({
        ...i,
        effect:
          i.status === ConnectionStatus.FAILING
            ? CONNECTION_EFFECT[i.kind as ConnectionKind]
            : null,
      })),
      total,
      page,
      limit,
    };
  }

  // Totals and any provider that's failing for many churches at once.
  // Working counts every connection churches have set up that isn't failing or warning, used yet or not.
  // Social accounts live in each church's own schema, so only ones already checked are counted.
  async consoleSummary() {
    const [counts, setUp, outages] = await Promise.all([
      this.repo.query(
        `SELECT status, count(*)::int AS n, count(*) FILTER (WHERE kind = 'social')::int AS social
         FROM connection_health GROUP BY status`,
      ) as Promise<{ status: string; n: number; social: number }[]>,
      this.repo.query(
        `WITH setup AS (
           SELECT tenant_id, CASE WHEN purpose = 'tickets' THEN 'payment_tickets' ELSE 'payment_giving' END AS kind
           FROM tenant_giving_provider_configs WHERE is_active
           UNION
           SELECT c.tenant_id, p.channel FROM tenant_communication_provider_configs c
           JOIN communication_providers p ON p.id = c.provider_id
           WHERE c.is_active AND p.channel IN ('email', 'sms')
           UNION
           SELECT tenant_id, 'youtube' FROM tenant_youtube_integrations WHERE is_active
         )
         SELECT count(*)::int AS n FROM setup s
         WHERE NOT EXISTS (
           SELECT 1 FROM connection_health h
           WHERE h.tenant_id = s.tenant_id AND h.kind = s.kind AND h.ref = '' AND h.status <> 'working'
         )`,
      ) as Promise<{ n: number }[]>,
      this.repo.query(
        `SELECT provider, count(*)::int AS churches, max(last_failure_at) AS since
         FROM connection_health WHERE status = 'failing' AND provider_down GROUP BY provider`,
      ) as Promise<{ provider: string; churches: number; since: Date }[]>,
    ]);
    const row = (s: string) => counts.find((c) => c.status === s);
    return {
      working: (setUp[0]?.n ?? 0) + (row('working')?.social ?? 0),
      failing: row('failing')?.n ?? 0,
      warnings: row('warning')?.n ?? 0,
      outages,
    };
  }
}
