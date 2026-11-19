import { ConnectionHealthService } from './service/connection-health.service';

export const mockConnectionHealth = () => ({
  succeeded: jest.fn(),
  failed: jest.fn(),
  warn: jest.fn(),
  fixed: jest.fn(),
  removed: jest.fn(),
  expiresAt: jest.fn(),
  onRecovered: jest.fn(),
  isUsable: jest.fn().mockResolvedValue(true),
});

export const connectionHealthTestProvider = (
  value = mockConnectionHealth(),
) => ({ provide: ConnectionHealthService, useValue: value });
