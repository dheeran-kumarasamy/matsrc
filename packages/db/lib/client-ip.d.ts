export type HeaderLike =
  | Headers
  | Record<string, string | string[] | undefined>
  | null
  | undefined;

export function getTrustedClientIp(
  headers: HeaderLike,
  fallbackIp?: string | null,
  env?: NodeJS.ProcessEnv
): string | null;

