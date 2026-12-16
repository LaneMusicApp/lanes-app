/** A lost refresh response may have rotated the token. Allow a bounded recovery
 * window matching the server's refresh replay grace, without accepting invalid
 * tokens indefinitely. This state is scoped to the exact token and memory only. */
export const REFRESH_RECOVERY_MS = 120_000;
export class RefreshAmbiguity {
  private uncertain: { token: string; until: number } | null = null;
  mark(token: string, now = Date.now()): void {
    if (this.uncertain?.token !== token) this.uncertain = { token, until: now + REFRESH_RECOVERY_MS };
  }
  remaining(token: string, now = Date.now()): number {
    return this.uncertain?.token === token ? Math.max(0, this.uncertain.until - now) : 0;
  }
  resetIfChanged(token: string | undefined): void {
    if (this.uncertain?.token !== token) this.uncertain = null;
  }
}
