import type { DecodeLegacyEnvelope, DriverContext, Handlers, MaybePromise, SaveSlot } from '../contract.js';
import { utf8ByteLength } from '../reliability.js';
import { fail, mapError, ok, type FailureCode, type Result } from '../result.js';

export interface StoragePort {
  get(key: string): MaybePromise<string | null | undefined>;
  set(key: string, value: string): MaybePromise<void>;
}
/** Known 0.1-era game envelopes. Unrecognised objects must be decoded explicitly. */
function legacySlot(row: Record<string, unknown> | null): SaveSlot | undefined {
  if (!row || typeof row !== 'object' || !Object.hasOwn(row, 'rev')) return;
  const key = Object.hasOwn(row, 'data') ? 'data' : 'v';
  if (!Object.hasOwn(row, key)) return;
  return { revision: row.rev, updatedAt: row.updatedAt ?? row.at ?? 0, value: row[key] } as SaveSlot;
}

/** Platforms without a conditional-put API can detect observed stale data, but cannot offer server CAS. */
export function storageHandlers(
  ctx: DriverContext,
  port: StoragePort,
  maxBytes?: number,
  errors?: Readonly<Record<string, FailureCode>>,
  decodeLegacyEnvelope?: DecodeLegacyEnvelope,
): Handlers {
  async function read(slot: string): Promise<Result<SaveSlot | null>> {
    try {
      const raw = await port.get(slot);
      if (raw == null || raw === '') return ok(null);
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return fail('input.invalid', 'Malformed cloud save JSON');
      }
      const valid = (r: SaveSlot | undefined): r is SaveSlot =>
        !!r &&
        typeof r === 'object' &&
        Object.hasOwn(r, 'value') &&
        Number.isSafeInteger(r.revision) &&
        r.revision > 0 &&
        Number.isFinite(r.updatedAt);
      const row = valid(parsed) ? parsed : (decodeLegacyEnvelope?.(parsed, slot) ?? legacySlot(parsed));
      if (!valid(row)) return fail('input.invalid', 'Invalid cloud save envelope');
      return ok(row);
    } catch (e) {
      return mapError(e, errors);
    }
  }
  return {
    'cloudSave.read': read,
    async 'cloudSave.write'(slot, value, expected) {
      const isCurrent = ctx.captureSession();
      const current = await read(slot);
      if (!isCurrent()) return fail('session.changed');
      if (!current.ok) return current;
      if ((current.value?.revision ?? null) !== expected) return ok({ conflict: current.value });
      const revision = (expected ?? 0) + 1;
      const raw = JSON.stringify({ revision, updatedAt: Date.now(), value });
      if (maxBytes !== undefined && utf8ByteLength(raw) > maxBytes) return fail('save.too_large');
      try {
        await port.set(slot, raw);
      } catch (e) {
        if ((e as { code?: string })?.code !== 'VERSION_CONFLICT') return mapError(e, errors);
        const latest = await read(slot);
        return latest.ok ? ok({ conflict: latest.value }) : latest;
      }
      return ok({ revision });
    },
  };
}
