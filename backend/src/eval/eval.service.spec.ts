import { NotFoundException } from '@nestjs/common';
import type { TokenService } from '@nestjs/authentication';
import type { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { EnvConfig } from '../config/env.schema.js';
import type { Database } from '../db/database.js';
import type { RiderLocationsService } from '../riders/rider-locations.service.js';
import { EvalService } from './eval.service.js';

describe('EvalService', () => {
  it('throws 404 when ENABLE_EVAL_HOOKS is false', async () => {
    const transaction = vi.fn();
    const issue = vi.fn();
    const db = { transaction } as unknown as Database;
    const tokens = { issue } as unknown as TokenService;
    const config = {
      get: vi.fn().mockReturnValue(false),
    } as unknown as ConfigService<EnvConfig, true>;
    const riderLocations = {
      seedLocations: vi.fn(),
    } as unknown as RiderLocationsService;

    const service = new EvalService(db, tokens, config, riderLocations);

    await expect(
      service.createActors({
        riders: 1,
        restaurants: 1,
        customers: 1,
        near: { lat: 12.9716, lng: 77.5946 },
        rider_capacity: 2,
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(transaction).not.toHaveBeenCalled();
    expect(issue).not.toHaveBeenCalled();
  });
});
