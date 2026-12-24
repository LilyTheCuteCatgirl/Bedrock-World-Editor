import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

/**
 *
 */
export interface SavedWallet {
    identityId: string;
    balanceCents: number;
}

/**
 *
 */
export interface SavedPackVersion {
    version: string;
    source: "manifest" | "world pack list" | "local manifest";
}

/**
 *
 */
export interface ReservedFunds {
    ordersCents: number | null;
    bountiesCents: number | null;
}

type ObjectData = Record<string, unknown>;
function object(value: unknown): value is ObjectData {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function safeInteger(value: unknown): number | null {
    return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

/** Prismarine NBT simplifies a TAG_Long to a high/low pair (or BigInt). */
export function scoreboardIdentity(value: unknown): string | null {
    if (typeof value === "bigint") return value.toString();
    if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
    if (typeof value === "string" && /^-?\d+$/.test(value)) return BigInt(value).toString();
    if (Array.isArray(value) && value.length === 2) {
        const high = safeInteger(value[0]);
        const low = safeInteger(value[1]);
        if (high !== null && low !== null && high >= -2147483648 && high <= 4294967295 && low >= -2147483648 && low <= 4294967295) {
            return BigInt.asIntN(64, (BigInt(high) << 32n) | BigInt(low >>> 0)).toString();
        }
    }
    return null;
}

/**
 * Uses only actual player entries (IdentityType 1), not fake-player or entity scores.
 * Both objectives must be present. A missing component for an existing wallet
 * is zero, exactly as LilyMoney computes balances in-game.
 */
export function readSavedWallets(scoreboard: unknown): SavedWallet[] | null {
    if (!object(scoreboard) || !Array.isArray(scoreboard.Objectives) || !Array.isArray(scoreboard.Entries)) return null;
    const entries = new Map<string, number>();
    for (const entry of scoreboard.Entries) {
        if (!object(entry)) return null;
        const id = scoreboardIdentity(entry.ScoreboardId);
        const type = safeInteger(entry.IdentityType);
        if (id === null || type === null || ![1, 2, 3].includes(type) || entries.has(id)) return null;
        entries.set(id, type);
    }

    function scores(name: string): Map<string, number> | null {
        const matches = (scoreboard as { Objectives: unknown[] }).Objectives.filter(
            (value): boolean => object(value) && value.Name === name
        );
        const objective = matches[0];
        if (matches.length !== 1 || !object(objective) || !Array.isArray(objective.Scores)) return null;
        const result = new Map<string, number>();
        for (const row of objective.Scores) {
            if (!object(row)) return null;
            const id = scoreboardIdentity(row.ScoreboardId);
            const score = safeInteger(row.Score);
            if (id === null || score === null || score < -2147483648 || score > 2147483647 || !entries.has(id)) return null;
            if (entries.get(id) !== 1) continue;
            if (result.has(id)) return null;
            result.set(id, score);
        }
        return result;
    }

    const dollars = scores("money");
    const cents = scores("moneycent");
    if (dollars === null || cents === null) return null;
    return [...new Set([...dollars.keys(), ...cents.keys()])].map((identityId): SavedWallet => ({
        identityId,
        balanceCents: (dollars.get(identityId) ?? 0) * 100 + (cents.get(identityId) ?? 0),
    }));
}

/**
 * Sum active and recoverable reserved funds, including expired orders that
 * have not yet been refunded. Malformed or future-version data is unknown,
 * never silently treated as a zero balance.
 */
export function readReservedFunds(namespace: ObjectData | null): ReservedFunds {
    if (namespace === null) return { ordersCents: null, bountiesCents: null };
    function sum(kind: "order" | "bounty"): number | null {
        let total = 0;
        const prefix = `lilymoney:${kind}_v1:`;
        for (const [key, raw] of Object.entries(namespace!)) {
            if (!key.startsWith(`lilymoney:${kind}_v`) || !/^lilymoney:(order|bounty)_v\d+:/.test(key)) continue;
            if (!key.startsWith(prefix) || typeof raw !== "string") return null;
            try {
                const record: unknown = JSON.parse(raw);
                if (!object(record) || record.v !== 1) return null;
                if (kind === "order" && String(record.id) !== key.slice(prefix.length)) return null;
                if (kind === "bounty" && String(record.identityId) !== key.slice(prefix.length)) return null;
                const amount = safeInteger(kind === "order" ? record.escrow : record.total);
                if (amount === null || amount < 0) return null;
                if (kind === "bounty") {
                    if (!Array.isArray(record.contributions)) return null;
                    let contributions = 0;
                    for (const row of record.contributions) {
                        if (!object(row)) return null;
                        const value = safeInteger(row.amount);
                        if (value === null || value <= 0) return null;
                        contributions += value;
                    }
                    if (contributions !== amount) return null;
                } else {
                    const quantity = safeInteger(record.quantity);
                    const delivered = safeInteger(record.delivered);
                    const price = safeInteger(record.price);
                    if (quantity === null || delivered === null || price === null || quantity <= 0 || delivered < 0 || delivered > quantity || price <= 0) return null;
                    const remaining = (quantity - delivered) * price;
                    if (!Number.isSafeInteger(remaining)) return null;
                    if (record.status === "active" ? amount !== remaining :
                        record.status === "completed" || record.status === "cancelled" ? amount !== 0 :
                        record.status === "expired" ? amount !== 0 && amount !== remaining : true) return null;
                }
                total += amount;
                if (!Number.isSafeInteger(total)) return null;
            } catch {
                return null;
            }
        }
        return total;
    }
    return { ordersCents: sum("order"), bountiesCents: sum("bounty") };
}

function versionString(raw: unknown): string | null {
    if (Array.isArray(raw) && raw.length === 3 && raw.every((value): boolean => Number.isInteger(value) && value >= 0)) return raw.join(".");
    if (typeof raw === "string" && /^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(raw)) return raw;
    return null;
}

async function readJson(file: string): Promise<unknown> {
    try {
        return JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
    } catch {
        return null;
    }
}

/**
 * Prefer a manifest confirmed by the world's enabled pack list. The pack may
 * be globally installed (not copied into the world), so the active pack list
 * is a reliable fallback; a local-only manifest is explicitly labeled.
 */
export async function detectSavedPackVersion(worldPath: string, packUuid: string): Promise<SavedPackVersion | null> {
    const list = await readJson(path.join(worldPath, "world_behavior_packs.json"));
    const active = Array.isArray(list) ? list.find((entry): boolean => object(entry) && String(entry.pack_id).toLowerCase() === packUuid) : null;
    const activeVersion = object(active) ? versionString(active.version) : null;
    const versions = new Set<string>();
    try {
        const folders = await readdir(path.join(worldPath, "behavior_packs"), { withFileTypes: true });
        for (const folder of folders) {
            if (!folder.isDirectory()) continue;
            const manifest = await readJson(path.join(worldPath, "behavior_packs", folder.name, "manifest.json"));
            if (!object(manifest) || !object(manifest.header) || String(manifest.header.uuid).toLowerCase() !== packUuid) continue;
            const version = versionString(manifest.header.version);
            if (version) versions.add(version);
        }
    } catch {
        // Direct LevelDB/world downloads may contain no embedded packs.
    }
    if (activeVersion) return { version: activeVersion, source: versions.has(activeVersion) ? "manifest" : "world pack list" };
    if (versions.size === 1 && !Array.isArray(list)) return { version: [...versions][0]!, source: "local manifest" };
    return null;
}
