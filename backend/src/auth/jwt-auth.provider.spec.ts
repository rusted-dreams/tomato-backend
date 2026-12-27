import type { AuthenticationRegistry } from '@nestjs/authentication';
import { vi } from 'vitest';
import type { ActorsRepository } from '../actors/actors.repository.js';
import { JwtAuthProvider } from './jwt-auth.provider.js';

describe('JwtAuthProvider', () => {
  const actor = {
    id: '11111111-1111-4111-8111-111111111111',
    role: 'customer' as const,
    name: 'Alice',
    email: 'alice@example.com',
  };

  function makeProvider(findById = vi.fn().mockResolvedValue(actor)) {
    const registerProvider = vi.fn();
    const registry = { registerProvider } as unknown as AuthenticationRegistry;
    const actors = { findById } as unknown as ActorsRepository;
    const provider = new JwtAuthProvider(actors, registry);
    return { provider, findById, registerProvider };
  }

  it('registers itself with the authentication registry', () => {
    const { registerProvider } = makeProvider();
    expect(registerProvider).toHaveBeenCalledTimes(1);
  });

  it('loads the actor from the repository for a valid UUID sub', async () => {
    const { provider, findById } = makeProvider();
    const result = await provider.validate({ sub: actor.id });
    expect(findById).toHaveBeenCalledWith(actor.id);
    expect(result).toEqual(actor);
  });

  it('returns null without querying DB when sub is missing or not a UUID', async () => {
    const { provider, findById } = makeProvider();
    expect(await provider.validate({})).toBeNull();
    expect(await provider.validate({ sub: 'not-a-uuid' })).toBeNull();
    expect(findById).not.toHaveBeenCalled();
  });
});
