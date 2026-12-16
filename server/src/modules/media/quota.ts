import type { DatabaseSync } from 'node:sqlite';

export class QuotaManager {
  private inFlightByUser = new Map<string, number>();

  getUsedBytes(db: DatabaseSync, userId: string): number {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(size_bytes), 0) AS total
         FROM media_assets WHERE owner_user_id = ? AND status = 'ready'`
      )
      .get(userId) as { total: number };
    return row.total ?? 0;
  }

  getTusReservedBytes(db: DatabaseSync, userId: string): number {
    const row = db
      .prepare(
        `SELECT COALESCE(SUM(total_size), 0) AS total
         FROM tus_uploads WHERE owner_user_id = ?`
      )
      .get(userId) as { total: number };
    return row.total ?? 0;
  }

  getInFlightBytes(db: DatabaseSync, userId: string): number {
    return (this.inFlightByUser.get(userId) ?? 0) + this.getTusReservedBytes(db, userId);
  }

  tryReserve(
    db: DatabaseSync,
    userId: string,
    reserveBytes: number,
    quotaBytes: number
  ): { ok: boolean; usedBytes: number; inFlightBytes: number } {
    const usedBytes = this.getUsedBytes(db, userId);
    const inFlightBytes = this.getInFlightBytes(db, userId);
    if (usedBytes + inFlightBytes + reserveBytes > quotaBytes) {
      return { ok: false, usedBytes, inFlightBytes };
    }
    const memInFlight = this.inFlightByUser.get(userId) ?? 0;
    this.inFlightByUser.set(userId, memInFlight + reserveBytes);
    return { ok: true, usedBytes, inFlightBytes: inFlightBytes + reserveBytes };
  }

  adjustReservation(userId: string, oldBytes: number, newBytes: number): void {
    const current = this.inFlightByUser.get(userId) ?? 0;
    const next = Math.max(0, current - Math.max(0, oldBytes) + Math.max(0, newBytes));
    if (next === 0) {
      this.inFlightByUser.delete(userId);
    } else {
      this.inFlightByUser.set(userId, next);
    }
  }

  release(userId: string, reservedBytes: number): void {
    if (reservedBytes <= 0) return;
    const current = this.inFlightByUser.get(userId) ?? 0;
    const next = Math.max(0, current - reservedBytes);
    if (next === 0) {
      this.inFlightByUser.delete(userId);
    } else {
      this.inFlightByUser.set(userId, next);
    }
  }
}
