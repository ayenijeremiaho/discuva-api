// A church that has accepted the current terms; tests override per case.
export const mockDiscoverTerms = () => ({
  status: jest.fn().mockResolvedValue({
    version: 1,
    url: 'https://example.com/terms',
    accepted: {
      version: 1,
      acceptedAt: '2026-12-01T00:00:00.000Z',
      acceptedByName: 'Ada',
    },
    needed: false,
  }),
  require: jest.fn().mockResolvedValue(undefined),
  accept: jest.fn().mockResolvedValue(undefined),
  clearCurrent: jest.fn(),
  acceptedCounts: jest.fn().mockResolvedValue(new Map()),
});
