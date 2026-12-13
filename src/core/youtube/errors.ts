export class YouTubeRequestError extends Error {
  readonly status: number;
  readonly retryable: boolean;

  constructor(message: string, status: number, retryable: boolean) {
    super(message);
    this.name = 'YouTubeRequestError';
    this.status = status;
    this.retryable = retryable;
  }
}

export function isRetryableError(error: unknown): boolean {
  return error instanceof YouTubeRequestError && error.retryable;
}
