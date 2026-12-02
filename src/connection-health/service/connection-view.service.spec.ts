import { ConnectionViewService } from './connection-view.service';

describe('ConnectionViewService.consoleSummary', () => {
  const query = jest.fn();
  const none = {} as never;
  const service = new ConnectionViewService(
    { query } as never,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
  );

  beforeEach(() => query.mockReset());

  it('counts set-up connections as working until they fail, plus checked social accounts', async () => {
    query
      .mockResolvedValueOnce([
        { status: 'working', n: 3, social: 2 },
        { status: 'failing', n: 1, social: 0 },
        { status: 'warning', n: 2, social: 1 },
      ])
      .mockResolvedValueOnce([{ n: 5 }])
      .mockResolvedValueOnce([]);

    await expect(service.consoleSummary()).resolves.toEqual({
      working: 7,
      failing: 1,
      warnings: 2,
      outages: [],
    });
  });

  it('shows zeros when nothing is set up', async () => {
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ n: 0 }])
      .mockResolvedValueOnce([]);

    await expect(service.consoleSummary()).resolves.toMatchObject({
      working: 0,
      failing: 0,
      warnings: 0,
    });
  });
});
