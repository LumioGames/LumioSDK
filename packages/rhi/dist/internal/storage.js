import { utf8ByteLength } from '../reliability.js';
import { fail, mapError, ok } from '../result.js';
/** Platforms without a conditional-put API can detect observed stale data, but cannot offer server CAS. */
export function storageHandlers(ctx, port, maxBytes, errors) {
    async function read(slot) {
        try {
            const raw = await port.get(slot);
            if (raw == null)
                return ok(null);
            const row = JSON.parse(raw);
            if (!row ||
                !Object.hasOwn(row, 'value') ||
                !Number.isSafeInteger(row.revision) ||
                row.revision < 1 ||
                !Number.isFinite(row.updatedAt))
                return fail('input.invalid', 'Invalid cloud save envelope');
            return ok(row);
        }
        catch (e) {
            return mapError(e, errors);
        }
    }
    return {
        'cloudSave.read': read,
        async 'cloudSave.write'(slot, value, expected) {
            const isCurrent = ctx.captureSession();
            const current = await read(slot);
            if (!isCurrent())
                return fail('session.changed');
            if (!current.ok)
                return current;
            if ((current.value?.revision ?? null) !== expected)
                return ok({ conflict: current.value });
            const revision = (expected ?? 0) + 1;
            const raw = JSON.stringify({ revision, updatedAt: Date.now(), value });
            if (maxBytes !== undefined && utf8ByteLength(raw) > maxBytes)
                return fail('save.too_large');
            try {
                await port.set(slot, raw);
            }
            catch (e) {
                if (e?.code !== 'VERSION_CONFLICT')
                    return mapError(e, errors);
                const latest = await read(slot);
                return latest.ok ? ok({ conflict: latest.value }) : latest;
            }
            return ok({ revision });
        },
    };
}
