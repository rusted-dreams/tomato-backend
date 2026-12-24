import { ArgumentsHost, BadRequestException, HttpStatus } from '@nestjs/common';
import { vi } from 'vitest';
import { AppException } from './app-error.js';
import { HttpErrorFilter } from './http-error.filter.js';

function makeHost(requestId = 'req-123') {
  const json = vi.fn();
  const status = vi.fn().mockReturnValue({ json });
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ requestId }),
      getResponse: () => ({ status }),
    }),
  } as unknown as ArgumentsHost;
  return { host, status, json };
}

describe('HttpErrorFilter', () => {
  const filter = new HttpErrorFilter();

  it('formats AppException with custom code and request_id', () => {
    const { host, status, json } = makeHost('req-abc');
    filter.catch(
      new AppException(
        'INVALID_TRANSITION',
        'Cannot move order from PLACED to DELIVERED',
        HttpStatus.CONFLICT,
      ),
      host,
    );

    expect(status).toHaveBeenCalledWith(HttpStatus.CONFLICT);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: 'INVALID_TRANSITION',
        message: 'Cannot move order from PLACED to DELIVERED',
        request_id: 'req-abc',
      },
    });
  });

  it('formats Nest HttpException array messages cleanly', () => {
    const { host, status, json } = makeHost('req-val');
    filter.catch(new BadRequestException(['a is required', 'b is invalid']), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.BAD_REQUEST);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: 'BAD_REQUEST',
        message: 'a is required; b is invalid',
        request_id: 'req-val',
      },
    });
  });

  it('hides details of unexpected errors as 500 INTERNAL_ERROR', () => {
    const { host, status, json } = makeHost('req-500');
    const errorSpy = vi
      .spyOn(
        (filter as unknown as { logger: { error: () => void } }).logger,
        'error',
      )
      .mockImplementation(() => {});

    filter.catch(new Error('secret db password exploded'), host);

    expect(status).toHaveBeenCalledWith(HttpStatus.INTERNAL_SERVER_ERROR);
    expect(json).toHaveBeenCalledWith({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        request_id: 'req-500',
      },
    });
    errorSpy.mockRestore();
  });
});
