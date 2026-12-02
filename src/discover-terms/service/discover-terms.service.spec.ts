import { ConflictException } from '@nestjs/common';
import { DiscoverTermsService, TERMS_REQUIRED } from './discover-terms.service';

describe('DiscoverTermsService', () => {
  let termsRepo: { find: jest.Mock };
  let acceptRepo: {
    findOne: jest.Mock;
    createQueryBuilder: jest.Mock;
    query: jest.Mock;
  };
  let cache: {
    getGlobal: jest.Mock;
    setGlobal: jest.Mock;
    delGlobal: jest.Mock;
  };
  let insert: {
    insert: jest.Mock;
    values: jest.Mock;
    orIgnore: jest.Mock;
    execute: jest.Mock;
  };
  let svc: DiscoverTermsService;

  beforeEach(() => {
    termsRepo = {
      find: jest.fn().mockResolvedValue([{ version: 2, url: 'https://t/2' }]),
    };
    insert = {
      insert: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue(undefined),
    };
    acceptRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      createQueryBuilder: jest.fn(() => insert),
      query: jest.fn(),
    };
    cache = {
      getGlobal: jest.fn().mockResolvedValue(undefined),
      setGlobal: jest.fn().mockResolvedValue(undefined),
      delGlobal: jest.fn().mockResolvedValue(1),
    };
    svc = new DiscoverTermsService(
      termsRepo as any,
      acceptRepo as any,
      cache as any,
      { get: () => 't1' } as any,
    );
  });

  it('needs accepting when the church has never accepted', async () => {
    const s = await svc.status();
    expect(s).toEqual({
      version: 2,
      url: 'https://t/2',
      accepted: null,
      needed: true,
    });
    await expect(svc.require()).rejects.toMatchObject({
      response: expect.objectContaining({ code: TERMS_REQUIRED }),
    });
  });

  it('asks again when a newer version is published', async () => {
    acceptRepo.findOne.mockResolvedValue({
      version: 1,
      acceptedAt: new Date('2026-11-01'),
      acceptedByName: 'Ada',
    });
    expect((await svc.status()).needed).toBe(true);
  });

  it('lets everything through before any terms are published', async () => {
    termsRepo.find.mockResolvedValue([]);
    expect((await svc.status()).needed).toBe(false);
    await expect(svc.require()).resolves.toBeUndefined();
  });

  it('uses the cached answers without touching the database', async () => {
    cache.getGlobal.mockImplementation(async (k: string) =>
      k === 'discover-terms:current'
        ? { version: 2, url: 'https://t/2' }
        : {
            version: 2,
            acceptedAt: '2026-12-01T00:00:00.000Z',
            acceptedByName: 'Ada',
          },
    );
    expect((await svc.status()).needed).toBe(false);
    expect(termsRepo.find).not.toHaveBeenCalled();
    expect(acceptRepo.findOne).not.toHaveBeenCalled();
  });

  it('records one acceptance per version and clears the church cache', async () => {
    await svc.accept(2, { id: 'a1', name: 'Ada Obi' }, 'tickets');
    expect(insert.values).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: 't1',
        version: 2,
        acceptedBy: 'a1',
        acceptedByName: 'Ada Obi',
        via: 'tickets',
      }),
    );
    expect(insert.orIgnore).toHaveBeenCalled();
    expect(cache.delGlobal).toHaveBeenCalledWith('discover-terms:accepted:t1');
  });

  it('refuses an old version', async () => {
    await expect(
      svc.accept(1, { id: 'a1', name: null }, 'listing'),
    ).rejects.toThrow(ConflictException);
    expect(insert.execute).not.toHaveBeenCalled();
  });
});
