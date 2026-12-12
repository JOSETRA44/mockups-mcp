/**
 * Errors caused by the caller (bad input, missing things, wrong state). The code says what
 * went wrong and decides the HTTP status, so clients can branch on `code` instead of parsing
 * messages. Anything that is not a UnicaliError (or a core CommandError / ZodError) is a bug
 * or an environment failure and is reported as 500.
 */
export type ErrorCode = 'INVALID_ARGS' | 'BAD_JSON' | 'NOT_FOUND' | 'CONFLICT' | 'TOO_LARGE' | 'FORBIDDEN'

export const STATUS: Record<ErrorCode, number> = {
  INVALID_ARGS: 400,
  BAD_JSON: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  TOO_LARGE: 413,
}

export class UnicaliError extends Error {
  readonly code: ErrorCode
  constructor(code: ErrorCode, message: string) {
    super(message)
    this.code = code
    this.name = 'UnicaliError'
  }

  get status() {
    return STATUS[this.code]
  }
}

export class NotFoundError extends UnicaliError {
  constructor(message: string) {
    super('NOT_FOUND', message)
    this.name = 'NotFoundError'
  }
}
