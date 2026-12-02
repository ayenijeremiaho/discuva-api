import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { TenantMiddleware } from './tenant.middleware';
import { Tenant } from '../entity/tenant.entity';
import { TenantOnboardingStatus } from '../enum/tenant-onboarding-status.enum';
import refreshJwtConfig from '../../config/refresh.jwt.config';

const mockTenantRepo = { findOneBy: jest.fn() };
const clsStore: Record<string, unknown> = {};
const mockCls = {
  set: jest.fn((k: string, v: unknown) => {
    clsStore[k] = v;
  }),
  get: jest.fn((k: string) => clsStore[k]),
  runWith: jest.fn((_store: unknown, fn: () => unknown) => fn()),
};
const mockConfigService = { get: jest.fn().mockReturnValue('localhost') };
const mockTx = { query: jest.fn() };
const mockTxHost = {
  tx: mockTx,
  withTransaction: jest.fn((fn: () => unknown) => fn()),
};
const mockJwtService = { verifyAsync: jest.fn() };
const mockJwtRefreshConfig = { secret: 'refresh-secret' };

function makeReq(
  hostname: string,
  opts: {
    authorization?: string;
    refreshCookie?: string;
    tenantSubdomainHeader?: string;
  } = {},
) {
  return {
    hostname,
    headers: {
      ...(opts.authorization && { authorization: opts.authorization }),
      ...(opts.tenantSubdomainHeader && {
        'x-tenant-subdomain': opts.tenantSubdomainHeader,
      }),
    },
    cookies: opts.refreshCookie
      ? { refresh_token: opts.refreshCookie }
      : undefined,
  } as any;
}

// Minimal EventEmitter-shaped res stub — real TenantMiddleware waits on
// res.once('finish'/'close') to know when to commit/roll back the
// transaction it opened; the happy-path test below fires 'finish' manually
// once next() has run to let that promise resolve.
function makeRes(statusCode = 200) {
  const handlers: Record<string, () => void> = {};
  const res: any = {
    statusCode,
    writableEnded: false,
    end: jest.fn(() => {
      res.writableEnded = true;
      return res;
    }),
    once: jest.fn((event: string, cb: () => void) => {
      handlers[event] = cb;
    }),
    fire: (event: string) => handlers[event]?.(),
  };
  return res;
}

describe('TenantMiddleware', () => {
  let middleware: TenantMiddleware;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockConfigService.get.mockReturnValue('localhost');

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TenantMiddleware,
        { provide: ClsService, useValue: mockCls },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: TransactionHost, useValue: mockTxHost },
        { provide: JwtService, useValue: mockJwtService },
        { provide: refreshJwtConfig.KEY, useValue: mockJwtRefreshConfig },
        { provide: getRepositoryToken(Tenant), useValue: mockTenantRepo },
      ],
    }).compile();
    middleware = module.get(TenantMiddleware);
  });

  it('throws NotFoundException when the hostname carries no subdomain at all', async () => {
    const next = jest.fn();
    await expect(
      middleware.use(makeReq('localhost'), makeRes(), next),
    ).rejects.toThrow(NotFoundException);
    expect(mockTenantRepo.findOneBy).not.toHaveBeenCalled();
  });

  it('throws NotFoundException when no tenant row exists for the subdomain', async () => {
    mockTenantRepo.findOneBy.mockResolvedValue(null);
    const next = jest.fn();

    await expect(
      middleware.use(makeReq('nope.localhost'), makeRes(), next),
    ).rejects.toThrow(NotFoundException);
  });

  it.each([
    TenantOnboardingStatus.PENDING,
    TenantOnboardingStatus.PROVISIONING,
  ])(
    'throws ServiceUnavailableException ("still being set up") when onboardingStatus is %s',
    async (onboardingStatus) => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        id: 't1',
        subdomain: 'church-a',
        schemaName: 'church_a',
        isActive: false,
        onboardingStatus,
      });
      const next = jest.fn();

      await expect(
        middleware.use(makeReq('church-a.localhost'), makeRes(), next),
      ).rejects.toThrow(ServiceUnavailableException);
      await expect(
        middleware.use(makeReq('church-a.localhost'), makeRes(), next),
      ).rejects.toThrow('still being set up');
    },
  );

  it('throws ServiceUnavailableException with a distinct message when onboardingStatus is FAILED', async () => {
    mockTenantRepo.findOneBy.mockResolvedValue({
      id: 't1',
      subdomain: 'church-a',
      schemaName: 'church_a',
      isActive: false,
      onboardingStatus: TenantOnboardingStatus.FAILED,
    });
    const next = jest.fn();

    await expect(
      middleware.use(makeReq('church-a.localhost'), makeRes(), next),
    ).rejects.toThrow('problem setting up');
  });

  it('throws ForbiddenException (not NotFoundException) for a suspended, previously-active tenant', async () => {
    mockTenantRepo.findOneBy.mockResolvedValue({
      id: 't1',
      subdomain: 'church-a',
      schemaName: 'church_a',
      isActive: false,
      onboardingStatus: TenantOnboardingStatus.ACTIVE,
    });
    const next = jest.fn();

    await expect(
      middleware.use(makeReq('church-a.localhost'), makeRes(), next),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      middleware.use(makeReq('church-a.localhost'), makeRes(), next),
    ).rejects.toThrow('suspended');
  });

  it('proceeds normally (sets CLS, calls next) for an active tenant', async () => {
    mockTenantRepo.findOneBy.mockResolvedValue({
      id: 't1',
      subdomain: 'church-a',
      schemaName: 'church_a',
      clusterId: 'default',
      isActive: true,
      onboardingStatus: TenantOnboardingStatus.ACTIVE,
    });
    const res = makeRes(200);
    const next = jest.fn(() => res.fire('finish'));

    await middleware.use(makeReq('church-a.localhost'), res, next);

    expect(mockCls.set).toHaveBeenCalledWith('tenantId', 't1');
    expect(mockCls.set).toHaveBeenCalledWith('schemaName', 'church_a');
    expect(mockCls.set).toHaveBeenCalledWith('phoneRegion', 'NG');
    expect(next).toHaveBeenCalled();
    expect(mockTx.query).toHaveBeenCalledWith(
      'SET LOCAL search_path TO "church_a", public',
    );
  });

  describe('a closed branch', () => {
    const closed = {
      id: 't1',
      subdomain: 'church-a',
      schemaName: 'church_a',
      clusterId: 'default',
      isActive: false,
      closedAt: new Date('2026-12-01T00:05:00Z'),
      onboardingStatus: TenantOnboardingStatus.ACTIVE,
    };
    const as = (method: string, path: string) =>
      Object.assign(makeReq('church-a.localhost'), { method, path });

    it('stays readable for its admins', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(closed);
      const res = makeRes(200);
      const next = jest.fn(() => res.fire('finish'));
      await middleware.use(as('GET', '/v1/members') as any, res, next);
      expect(next).toHaveBeenCalled();
    });

    it('refuses any change, but still lets admins sign in and out', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(closed);
      await expect(
        middleware.use(
          as('POST', '/v1/members') as any,
          makeRes(200),
          jest.fn(),
        ),
      ).rejects.toMatchObject({ response: { code: 'BRANCH_CLOSED' } });
      const res = makeRes(200);
      const next = jest.fn(() => res.fire('finish'));
      await middleware.use(
        as('POST', '/v1/auth/admin-login') as any,
        res,
        next,
      );
      expect(next).toHaveBeenCalled();
    });
  });

  describe('after-commit tasks', () => {
    const activeTenant = {
      id: 't1',
      subdomain: 'church-a',
      schemaName: 'church_a',
      clusterId: 'default',
      isActive: true,
      onboardingStatus: TenantOnboardingStatus.ACTIVE,
    };

    it('runs them once the request has committed', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(activeTenant);
      const task = jest.fn();
      const res = makeRes(200);
      const next = jest.fn(() => {
        (clsStore.afterCommit as Array<() => unknown>).push(task);
        res.fire('finish');
      });
      await middleware.use(makeReq('church-a.localhost'), res, next);
      expect(task).toHaveBeenCalledTimes(1);
    });

    it('drops them when the request fails and rolls back', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(activeTenant);
      mockTxHost.withTransaction.mockImplementationOnce(
        async (fn: () => Promise<unknown>) => fn(),
      );
      const task = jest.fn();
      const res = makeRes(500);
      const next = jest.fn(() => {
        (clsStore.afterCommit as Array<() => unknown>).push(task);
        res.fire('finish');
      });
      await middleware.use(makeReq('church-a.localhost'), res, next);
      expect(task).not.toHaveBeenCalled();
    });
  });

  describe('after-rollback tasks', () => {
    const activeTenant = {
      id: 't1',
      subdomain: 'church-a',
      schemaName: 'church_a',
      clusterId: 'default',
      isActive: true,
      onboardingStatus: TenantOnboardingStatus.ACTIVE,
    };

    it('runs them in a fresh transaction after a failed request rolls back', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(activeTenant);
      const task = jest.fn();
      const res = makeRes(400);
      const next = jest.fn(() => {
        (clsStore.afterRollback as Array<() => unknown>).push(task);
        res.fire('finish');
      });
      mockTxHost.withTransaction.mockClear();

      await middleware.use(makeReq('church-a.localhost'), res, next);

      expect(task).toHaveBeenCalledTimes(1);
      // Once for the request, once more for the after-rollback task.
      expect(mockTxHost.withTransaction).toHaveBeenCalledTimes(2);
    });

    it('does not run them when the request succeeds', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(activeTenant);
      const task = jest.fn();
      const res = makeRes(201);
      const next = jest.fn(() => {
        (clsStore.afterRollback as Array<() => unknown>).push(task);
        res.fire('finish');
      });
      await middleware.use(makeReq('church-a.localhost'), res, next);
      expect(task).not.toHaveBeenCalled();
    });
  });

  describe('fallback resolution for a Host header with no subdomain', () => {
    it('resolves the tenant from a verified Bearer access-token claim', async () => {
      mockJwtService.verifyAsync.mockResolvedValueOnce({
        sub: 'member-1',
        tenantId: 't1',
      });
      mockTenantRepo.findOneBy.mockResolvedValue({
        id: 't1',
        subdomain: 'church-a',
        schemaName: 'church_a',
        clusterId: 'default',
        isActive: true,
        onboardingStatus: TenantOnboardingStatus.ACTIVE,
      });
      const res = makeRes(200);
      const next = jest.fn(() => res.fire('finish'));

      await middleware.use(
        makeReq('admin.localhost', { authorization: 'Bearer valid-token' }),
        res,
        next,
      );

      expect(mockJwtService.verifyAsync).toHaveBeenCalledWith('valid-token', {
        ignoreExpiration: true,
      });
      expect(mockTenantRepo.findOneBy).toHaveBeenCalledWith({ id: 't1' });
      expect(mockCls.set).toHaveBeenCalledWith('tenantId', 't1');
      expect(next).toHaveBeenCalled();
    });

    it("resolves a REFRESH token sent via the Authorization header (discuva-member's mobile-style /auth/refresh, no cookie) by retrying with the refresh secret", async () => {
      mockJwtService.verifyAsync.mockImplementation(
        async (_token: string, options?: { secret?: string }) => {
          if (options?.secret === 'refresh-secret') {
            return { sub: 'member-1', tenantId: 't1' };
          }
          throw new Error('invalid signature for access secret');
        },
      );
      mockTenantRepo.findOneBy.mockResolvedValue({
        id: 't1',
        subdomain: 'church-a',
        schemaName: 'church_a',
        clusterId: 'default',
        isActive: true,
        onboardingStatus: TenantOnboardingStatus.ACTIVE,
      });
      const res = makeRes(200);
      const next = jest.fn(() => res.fire('finish'));

      await middleware.use(
        makeReq('admin.localhost', {
          authorization: 'Bearer refresh-token-not-access-token',
        }),
        res,
        next,
      );

      expect(mockJwtService.verifyAsync).toHaveBeenCalledWith(
        'refresh-token-not-access-token',
        { ignoreExpiration: true },
      );
      expect(mockJwtService.verifyAsync).toHaveBeenCalledWith(
        'refresh-token-not-access-token',
        { secret: 'refresh-secret', ignoreExpiration: true },
      );
      expect(mockTenantRepo.findOneBy).toHaveBeenCalledWith({ id: 't1' });
      expect(next).toHaveBeenCalled();
    });

    it("uses the church a member app names over an admin's refresh cookie from the same browser", async () => {
      mockJwtService.verifyAsync.mockResolvedValue({
        sub: 'admin-1',
        tenantId: 'admin-church',
      });
      mockTenantRepo.findOneBy.mockResolvedValue({
        id: 't2',
        subdomain: 'church-b',
        schemaName: 'church_b',
        clusterId: 'default',
        isActive: true,
        onboardingStatus: TenantOnboardingStatus.ACTIVE,
      });
      const res = makeRes(200);
      const next = jest.fn(() => res.fire('finish'));

      await middleware.use(
        makeReq('api.localhost', {
          refreshCookie: 'admin-refresh-jwt',
          tenantSubdomainHeader: 'church-b',
        }),
        res,
        next,
      );

      expect(mockTenantRepo.findOneBy).toHaveBeenCalledWith({
        subdomain: 'church-b',
      });
      expect(mockTenantRepo.findOneBy).not.toHaveBeenCalledWith({
        id: 'admin-church',
      });
      expect(mockJwtService.verifyAsync).not.toHaveBeenCalledWith(
        'admin-refresh-jwt',
        expect.anything(),
      );
    });

    it('falls through to the refresh-token cookie, verified with the refresh secret, when no access token resolves anything', async () => {
      mockJwtService.verifyAsync.mockImplementation(
        async (_token: string, options?: { secret?: string }) => {
          if (options?.secret === 'refresh-secret') {
            return { sub: 'member-1', tenantId: 't1' };
          }
          throw new Error('invalid signature');
        },
      );
      mockTenantRepo.findOneBy.mockResolvedValue({
        id: 't1',
        subdomain: 'church-a',
        schemaName: 'church_a',
        clusterId: 'default',
        isActive: true,
        onboardingStatus: TenantOnboardingStatus.ACTIVE,
      });
      const res = makeRes(200);
      const next = jest.fn(() => res.fire('finish'));

      await middleware.use(
        makeReq('admin.localhost', { refreshCookie: 'refresh-jwt' }),
        res,
        next,
      );

      expect(mockJwtService.verifyAsync).toHaveBeenCalledWith('refresh-jwt', {
        secret: 'refresh-secret',
        ignoreExpiration: false,
      });
      expect(mockTenantRepo.findOneBy).toHaveBeenCalledWith({ id: 't1' });
      expect(next).toHaveBeenCalled();
    });

    it('falls through to X-Tenant-Subdomain when no token is present at all (the login request)', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        id: 't1',
        subdomain: 'church-a',
        schemaName: 'church_a',
        clusterId: 'default',
        isActive: true,
        onboardingStatus: TenantOnboardingStatus.ACTIVE,
      });
      const res = makeRes(200);
      const next = jest.fn(() => res.fire('finish'));

      await middleware.use(
        makeReq('admin.localhost', { tenantSubdomainHeader: 'Church-A' }),
        res,
        next,
      );

      expect(mockJwtService.verifyAsync).not.toHaveBeenCalled();
      expect(mockTenantRepo.findOneBy).toHaveBeenCalledWith({
        subdomain: 'church-a',
      });
      expect(next).toHaveBeenCalled();
    });

    it('throws NotFoundException when the token is invalid AND no X-Tenant-Subdomain header is present', async () => {
      mockJwtService.verifyAsync.mockRejectedValue(new Error('bad token'));
      const next = jest.fn();

      await expect(
        middleware.use(
          makeReq('admin.localhost', { authorization: 'Bearer garbage' }),
          makeRes(),
          next,
        ),
      ).rejects.toThrow(NotFoundException);
      expect(mockTenantRepo.findOneBy).not.toHaveBeenCalled();
    });

    it('never consults the fallback path when the Host header already resolved a subdomain', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue({
        id: 't1',
        subdomain: 'church-a',
        schemaName: 'church_a',
        clusterId: 'default',
        isActive: true,
        onboardingStatus: TenantOnboardingStatus.ACTIVE,
      });
      const res = makeRes(200);
      const next = jest.fn(() => res.fire('finish'));

      await middleware.use(
        makeReq('church-a.localhost', {
          authorization: 'Bearer should-be-ignored',
        }),
        res,
        next,
      );

      expect(mockJwtService.verifyAsync).not.toHaveBeenCalled();
      expect(mockTenantRepo.findOneBy).toHaveBeenCalledWith({
        subdomain: 'church-a',
      });
    });
  });

  describe('when the client leaves before the response', () => {
    const activeTenant = {
      id: 't1',
      subdomain: 'church-a',
      schemaName: 'church_a',
      clusterId: 'default',
      isActive: true,
      onboardingStatus: TenantOnboardingStatus.ACTIVE,
    };

    it('keeps the transaction open until the handler finishes', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(activeTenant);
      const res = makeRes(200);
      let done = false;
      const next = jest.fn(() => res.fire('close'));

      const pending = middleware
        .use(makeReq('church-a.localhost'), res, next)
        .then(() => (done = true));
      await new Promise((r) => setImmediate(r));
      expect(done).toBe(false);

      res.end();
      await pending;
      expect(done).toBe(true);
    });

    it('rolls back when the unfinished handler fails', async () => {
      mockTenantRepo.findOneBy.mockResolvedValue(activeTenant);
      mockTxHost.withTransaction.mockImplementationOnce(
        async (fn: () => Promise<unknown>) => fn(),
      );
      const task = jest.fn();
      const res = makeRes(500);
      const next = jest.fn(() => {
        (clsStore.afterCommit as Array<() => unknown>).push(task);
        res.fire('close');
        res.end();
      });

      await middleware.use(makeReq('church-a.localhost'), res, next);
      expect(task).not.toHaveBeenCalled();
    });

    it('gives up after two minutes if the handler never finishes', async () => {
      jest.useFakeTimers();
      try {
        mockTenantRepo.findOneBy.mockResolvedValue(activeTenant);
        mockTxHost.withTransaction.mockImplementationOnce(
          async (fn: () => Promise<unknown>) => fn(),
        );
        const res = makeRes(200);
        const next = jest.fn(() => res.fire('close'));

        const pending = middleware.use(
          makeReq('church-a.localhost'),
          res,
          next,
        );
        await jest.advanceTimersByTimeAsync(2 * 60_000);
        await expect(pending).resolves.toBeUndefined();
      } finally {
        jest.useRealTimers();
      }
    });
  });
});
