/** Failures a caller is allowed to read. Anything else is reported as `internal`. */
export type ErrorKind =
  | 'invalid_arguments'
  | 'not_found'
  | 'conflict'
  | 'refused'
  | 'unsupported'
  | 'daemon_unavailable'
  | 'daemon_error'
  | 'outcome_unknown'
  | 'internal';

export class BridgeError extends Error {
  readonly kind: ErrorKind;
  constructor(kind: ErrorKind, message: string) {
    super(message);
    this.kind = kind;
  }
}

export const invalid = (message: string) => new BridgeError('invalid_arguments', message);
export const refused = (message: string) => new BridgeError('refused', message);
export const notFound = (message: string) => new BridgeError('not_found', message);
