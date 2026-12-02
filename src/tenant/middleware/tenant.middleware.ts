import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NestMiddleware,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService, ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { NextFunction, Request, Response } from 'express';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { JwtService } from '@nestjs/jwt';
import { Tenant } from '../entity/tenant.entity';
import { AppClsStore } from '../interface/tenant-cls-store.interface';
import { extractSubdomain } from '../utility/extract-subdomain';
import { TenantOnboardingStatus } from '../enum/tenant-onboarding-status.enum';
import { JwtPayload } from '../../auth/interface/auth.interface';
import refreshJwtConfig from '../../config/refresh.jwt.config';
import { flushAfterCommit, flushAfterRollback } from '../utility/after-commit';
import { churchPhoneRegion } from '../../utility/decorators/normalize-phone.decorator';

const VALID_SCHEMA_NAME = /^[a-z_][a-z0-9_]*$/;
const REFRESH_COOKIE_NAME = 'refresh_token';

// Thrown inside the withTransaction callback purely to signal "roll back,
// don't commit" once a >=400 response has already gone out to the client —
// by that point res.on('finish') has already fired, so there's nothing
// left to respond with. Caught and swallowed in use(), never rethrown.
class RollbackSignal extends Error {}

const ABANDONED_REQUEST_MS = 2 * 60_000;

// Resolves the tenant from the Host header, writes it into CLS, AND wraps
// the entire rest of the request — guards, interceptors, handler, all of
// it — in one transaction with SET LOCAL search_path.
//
// That last part has to happen here, in middleware, not in an interceptor
// (which is what the first version of this did, via
// TenantTransactionInterceptor — now retired). NestJS's request lifecycle
// runs Guards BEFORE Interceptors; a transaction opened at the interceptor
// layer never covers guard-level DB access. Confirmed empirically: real
// tenant admin login always failed against a freshly provisioned tenant,
// because LocalAuthGuard's credential lookup ran before SET LOCAL
// search_path was ever issued, so it queried `public` (no such member
// there) instead of the tenant's own schema.
//
// Express middleware has no built-in "wrap everything downstream" hook the
// way an interceptor's Observable does, so this uses the res.on('finish')
// trick: call next() to run the rest of the pipeline, then await a promise
// that resolves when the response actually completes, keeping the
// transaction open for that whole span. A response status >= 400 rolls
// back — a 401/404/500 means nothing should have committed.

const READ_ONLY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
// Sign-in, refresh and sign-out keep working on a closed branch, so its admins can still look back.
const CLOSED_ALLOWED =
  /^\/(v1\/)?auth\/(login|admin-login|refresh|logout|forgot-password|reset-password)(\/|$)/;
@Injectable()
export class TenantMiddleware implements NestMiddleware {
  private readonly logger = new Logger(TenantMiddleware.name);

  constructor(
    private readonly cls: ClsService<AppClsStore>,
    private readonly config: ConfigService,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
    private readonly jwtService: JwtService,
    @Inject(refreshJwtConfig.KEY)
    private readonly jwtRefreshConfig: ConfigType<typeof refreshJwtConfig>,
    @InjectRepository(Tenant)
    private readonly tenantRepository: Repository<Tenant>,
  ) {}

  async use(req: Request, res: Response, next: NextFunction): Promise<void> {
    const baseDomain = this.config.get<string>('APP_BASE_DOMAIN');
    const subdomain = extractSubdomain(req.hostname, baseDomain);
    const identity = subdomain
      ? { subdomain, tenantId: null }
      : await this.resolveFallbackIdentity(req);

    // Not filtered by isActive here — a row that exists but isn't active
    // yet needs a different response than one that never existed at all
    // (see the branches below), which a single findOneBy({ isActive: true })
    // can't distinguish: both would 404 identically otherwise.
    const tenant = identity.tenantId
      ? await this.tenantRepository.findOneBy({ id: identity.tenantId })
      : await this.tenantRepository.findOneBy({
          subdomain: identity.subdomain!,
        });

    if (!tenant) {
      throw new NotFoundException('Tenant not found');
    }

    if (tenant.onboardingStatus !== TenantOnboardingStatus.ACTIVE) {
      if (
        tenant.onboardingStatus === TenantOnboardingStatus.PENDING ||
        tenant.onboardingStatus === TenantOnboardingStatus.AWAITING_APPROVAL ||
        tenant.onboardingStatus ===
          TenantOnboardingStatus.AWAITING_CONFIRMATION ||
        tenant.onboardingStatus === TenantOnboardingStatus.PROVISIONING
      ) {
        throw new ServiceUnavailableException(
          'This workspace is still being set up. Please check back in a moment.',
        );
      }
      // FAILED — a genuine setup problem, not something a visitor can fix
      // by waiting. Deliberately no technical detail here; that's what
      // GET /platform/tenants/:id/onboarding-events is for.
      throw new ServiceUnavailableException(
        'There was a problem setting up this workspace. Please contact support.',
      );
    }

    // onboardingStatus reaching ACTIVE never reverts — a previously-active
    // tenant with isActive now false was suspended by a platform admin
    // (PlatformTenantService.suspendTenant), a distinct case from "still
    // provisioning" that deserves its own message, not a generic 404.
    if (!tenant.isActive && !tenant.closedAt) {
      throw new ForbiddenException(
        'This account has been suspended. Please contact support.',
      );
    }
    // A closed branch stays readable for its admins; nothing in it can change (signing in and out still works).
    if (
      tenant.closedAt &&
      !READ_ONLY_METHODS.has(req.method) &&
      !CLOSED_ALLOWED.test(req.path)
    ) {
      throw new ForbiddenException({
        message: `This branch closed on ${tenant.closedAt.toISOString().slice(0, 10)}. Its records are kept read-only.`,
        code: 'BRANCH_CLOSED',
      });
    }

    if (!VALID_SCHEMA_NAME.test(tenant.schemaName)) {
      throw new NotFoundException('Tenant not found');
    }

    this.cls.set('tenantId', tenant.id);
    this.cls.set('schemaName', tenant.schemaName);
    this.cls.set('clusterId', tenant.clusterId);
    this.cls.set('phoneRegion', churchPhoneRegion(tenant));
    this.cls.set('afterCommit', []);
    this.cls.set('afterRollback', []);

    try {
      await this.txHost.withTransaction(async () => {
        await this.txHost.tx.query(
          `SET LOCAL search_path TO "${tenant.schemaName}", public`,
        );

        await new Promise<void>((resolve, reject) => {
          let settled = false;
          let closed = false;
          let abandoned: NodeJS.Timeout | undefined;
          const settle = () => {
            if (settled) return;
            settled = true;
            clearTimeout(abandoned);
            if (res.statusCode >= 400) {
              reject(
                new RollbackSignal(
                  `Request completed with status ${res.statusCode}`,
                ),
              );
            } else {
              resolve();
            }
          };
          // A client hanging up doesn't stop the handler: ending the transaction then would send its remaining queries to public.
          const end = res.end.bind(res) as (...args: unknown[]) => Response;
          res.end = ((...args: unknown[]) => {
            const out = end(...args);
            if (closed) settle();
            return out;
          }) as Response['end'];
          res.once('finish', settle);
          res.once('close', () => {
            closed = true;
            if (res.writableEnded) return settle();
            abandoned = setTimeout(() => {
              if (settled) return;
              settled = true;
              reject(new RollbackSignal('Client left; handler never finished'));
            }, ABANDONED_REQUEST_MS);
          });
          next();
        });
      });
      await flushAfterCommit(this.cls);
    } catch (err) {
      // The response has already been fully sent by the time either of
      // these fire (res.on('finish')/('close') only fire post-response) —
      // nothing left to do but decide commit vs rollback, which
      // withTransaction already did before this catch runs. A
      // RollbackSignal is expected and silent; anything else (a genuine
      // error inside the SET LOCAL query itself, say) gets logged since
      // there's no exception filter left downstream to report it.
      if (err instanceof RollbackSignal) {
        await flushAfterRollback(this.cls, this.txHost);
      } else {
        this.logger.error(
          `Unexpected error in tenant-scoped transaction: ${(err as Error).message}`,
        );
      }
    }
  }

  // Only reached when the Host header itself carries no tenant subdomain —
  // either a fixed, non-wildcard origin shared by every tenant (e.g.
  // admin.discuva.org), or a real per-tenant wildcard app (discuva-member)
  // whose API calls land on a dedicated host that isn't itself tenant-
  // scoped (api.discuva.org). Two fallbacks, tried in order; see use()'s
  // own comment for the security reasoning behind each. Throws the same
  // NotFoundException the normal path would if neither resolves anything,
  // so callers never need their own "not found" branch on top of this.
  private async resolveFallbackIdentity(
    req: Request,
  ): Promise<{ subdomain: string | null; tenantId: string | null }> {
    const tenantIdFromAccessToken =
      await this.resolveTenantIdFromAuthorizationHeader(req);
    if (tenantIdFromAccessToken) {
      return { subdomain: null, tenantId: tenantIdFromAccessToken };
    }

    // A request that names its church wins over an admin's refresh cookie: the cookie lives on the shared API host,
    // so a member app open in the same browser as the admin app would otherwise be treated as the admin's church.
    const header = req.headers['x-tenant-subdomain'];
    const headerValue = (Array.isArray(header) ? header[0] : header)?.trim();
    if (headerValue) {
      return { subdomain: headerValue.toLowerCase(), tenantId: null };
    }

    const tenantIdFromRefreshToken =
      await this.resolveTenantIdFromRefreshCookie(req);
    if (tenantIdFromRefreshToken) {
      return { subdomain: null, tenantId: tenantIdFromRefreshToken };
    }

    throw new NotFoundException('Tenant not found');
  }

  // A Bearer header can legitimately carry either an access token or a
  // refresh token — RefreshJwtStrategy accepts both cookie- and
  // header-carried refresh tokens (discuva-admin uses the cookie,
  // discuva-member's mobile-style refresh flow uses this header instead),
  // and each token type is signed with its own secret. Try the access
  // secret first (the common case for most requests), then the refresh
  // one, rather than assuming which kind of token this is.
  private async resolveTenantIdFromAuthorizationHeader(
    req: Request,
  ): Promise<string | null> {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return null;
    const token = header.slice('Bearer '.length);
    // An expired but correctly signed token still says which church it's for. Resolving the church from it lets the
    // auth guard answer 401 (which the apps refresh on) instead of a 404 here; the guard still rejects the token.
    return (
      (await this.verifyTenantClaim(token, undefined, true)) ??
      (await this.verifyTenantClaim(token, this.jwtRefreshConfig.secret, true))
    );
  }

  private async resolveTenantIdFromRefreshCookie(
    req: Request,
  ): Promise<string | null> {
    const token = (req as Request & { cookies?: Record<string, string> })
      .cookies?.[REFRESH_COOKIE_NAME];
    if (!token) return null;
    return this.verifyTenantClaim(token, this.jwtRefreshConfig.secret);
  }

  // Cryptographic verification, not a blind decode — an unsigned or
  // wrong-secret token yields no claim at all, same as no token present.
  private async verifyTenantClaim(
    token: string,
    secret?: string | Buffer,
    ignoreExpiration = false,
  ): Promise<string | null> {
    try {
      const payload = await this.jwtService.verifyAsync<JwtPayload>(token, {
        ...(secret ? { secret } : {}),
        ignoreExpiration,
      });
      return payload.tenantId ?? null;
    } catch {
      return null;
    }
  }
}
