/**
 * Read-only projections of Lily's Money's saved administration data.
 * Storage rules are based on the 3.5.0 addon; never rewrite or normalize disk bytes.
 */
import { scoreboardIdentity, type SavedPackVersion } from "./LilyMoneyCurrentState";
import { REFERENCE_SHOP, REFERENCE_JOBS } from "./LilyMoneyAdminDefaults";

type RecordData = Record<string, unknown>;
export type SettingValue = string | number | boolean;
/**
 *
 */
export interface SavedCollection<T> {
    rows: T[];
    status: "saved" | "empty" | "missing" | "partial" | "unavailable";
    source: string;
    issues: string[];
}

/**
 *
 */
export interface SavedAuction {
    id: string;
    sellerId: string;
    sellerName: string;
    itemId: string;
    template: RecordData;
    amount: number;
    priceCents: number;
    status: "active" | "expired";
    createdAt: number;
    expiresAt: number;
    collectUntil: number;
}
/**
 *
 */
export interface SavedOrder {
    id: string;
    ownerId: string;
    ownerName: string;
    itemId: string;
    quantity: number;
    delivered: number;
    collected: number;
    priceCents: number;
    escrowCents: number;
    status: "active" | "completed" | "cancelled" | "expired";
    createdAt: number;
    expiresAt: number;
    revision: number;
}
/**
 *
 */
export interface SavedContribution {
    identityId: string;
    name: string;
    amountCents: number;
}
/**
 *
 */
export interface SavedBounty {
    targetId: string;
    targetName: string;
    totalCents: number;
    revision: number;
    contributions: SavedContribution[];
}
/**
 *
 */
export interface ShopOffer {
    key: string;
    category: string;
    itemId: string;
    template: RecordData | null;
    buyCents: number;
    sellCents: number;
    allowBuy: boolean;
    allowSell: boolean;
}
/**
 *
 */
export interface JobDefinition {
    id: string;
    name: string;
    description: string;
    enabled: boolean;
    allowPlacedBreak: boolean;
    rules: { action: "Break" | "Place" | "Kill"; itemId: string; rewardCents: number }[];
}
/**
 *
 */
export interface SettingsDocument {
    values: Record<string, unknown> | null;
    source: string;
    issue: string | null;
}
/**
 *
 */
export interface PlayerAdminData {
    identityId: string;
    tags: string[] | null;
    displayOptions: SettingsDocument;
    autoSell: { paused: boolean; items: string[] } | null;
    autoSellIssue: string | null;
    autoSellStored: boolean;
    jobIds: string[];
}
/**
 *
 */
export interface WorldAdminData {
    auctions: SavedCollection<SavedAuction>;
    orders: SavedCollection<SavedOrder>;
    bounties: SavedCollection<SavedBounty>;
    shop: SavedCollection<ShopOffer>;
    jobs: SavedCollection<JobDefinition>;
    referenceShop: SavedCollection<ShopOffer>;
    referenceJobs: SavedCollection<JobDefinition>;
    auctionClock: number | null;
    orderClock: number | null;
    serverOptions: SettingsDocument;
    personalDefaults: SettingsDocument;
    startingMoneyCents: number | null;
    startingMoneyIssue: string | null;
    packVersion: SavedPackVersion | null;
    players: Map<string, PlayerAdminData>;
    playerScanIssues: string[];
    playerRecordsScanned: number;
}

const MONEY_MAX = 214748364799;
function object(v: unknown): v is RecordData {
    return v !== null && typeof v === "object" && !Array.isArray(v);
}
function int(v: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): v is number {
    return typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
}
function string(v: unknown): v is string {
    return typeof v === "string" && v.trim().length > 0;
}
function id(v: unknown): v is string {
    return typeof v === "string" && /^-?\d{1,20}$/.test(v);
}
function itemId(v: unknown): v is string {
    return string(v) && /^[a-z0-9_]+:[a-z0-9_./-]+$/i.test(v);
}
function normalizeItem(v: unknown): string | null {
    if (!string(v)) return null;
    const value = v.includes(":") ? v : `minecraft:${  v}`;
    return itemId(value) ? value : null;
}
function jsonObject(raw: unknown): RecordData {
    if (typeof raw !== "string" || !raw.length) throw new Error("Expected a non-empty JSON string.");
    const v: unknown = JSON.parse(raw);
    if (!object(v)) throw new Error("Expected a JSON object.");
    return v;
}
function message(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
function collection<T>(source: string, rows: T[], issues: string[], missing = false): SavedCollection<T> {
    return { source, rows, issues, status: issues.length ? (rows.length ? "partial" : "unavailable") : missing ? "missing" : rows.length ? "saved" : "empty" };
}
function unavailable<T>(source: string, reason: string): SavedCollection<T> {
    return collection(source, [], [reason]);
}

interface DocumentResult { data: RecordData | null; source: string; missing: boolean }
/**
 * Match the addon's chunkedDocument reader, including explicit zero-part empty
 * databases and cleared obsolete chunks. A corrupt current snapshot is not replaced
 * with the (possibly stale) inline legacy document.
 *
 * @param legacyVersions
 */
export function readChunkedDocument(namespace: RecordData, base: string, version: number, legacyVersions: readonly number[] = []): DocumentResult {
    const metaKey = `${base  }:meta`;
    const prefix = `${base  }:part_`;
    const meta = namespace[metaKey];
    let count = 0;
    if (meta !== undefined && meta !== "") {
        const parsed = jsonObject(meta);
        if ((parsed.v !== undefined && parsed.v !== version) || !int(parsed.parts, 0, 299)) throw new Error("Invalid chunk metadata or unsupported format.");
        count = parsed.parts;
    }
    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
        const part = namespace[prefix + i];
        if (typeof part !== "string" || !part.length) throw new Error(`Missing chunk ${  i  }.`);
        parts.push(part);
    }
    for (const [key, value] of Object.entries(namespace)) {
        if (!key.startsWith(prefix)) continue;
        const index = Number(key.slice(prefix.length));
        if (int(index, 0, count - 1) && key === prefix + index) continue;
        if (value !== undefined && value !== "") throw new Error(`Unexpected non-empty chunk ${  key  }.`);
    }
    if (!count && meta !== undefined && meta !== "") return { data: null, source: `${metaKey  } (explicitly empty)`, missing: false };
    const legacy = namespace[base];
    const raw = count ? parts.join("") : legacy;
    if (!count && (meta === "" || legacy === "") && !legacy) throw new Error("Incomplete cleared database.");
    const source = count ? `${base  } (${  count  } chunks)` : `${base  } (inline)`;
    if (raw === undefined) return { data: null, source: base, missing: true };
    const data = jsonObject(raw);
    if (data.v !== undefined && data.v !== version && (count !== 0 || !legacyVersions.some(v => v === data.v))) throw new Error("Unsupported saved document version.");
    return { data, source, missing: false };
}

function readAuctions(ns: RecordData | null): SavedCollection<SavedAuction> {
    const key = "lilymoney:ah_v1";
    if (!ns) return unavailable(key, "World dynamic properties are unavailable.");
    try {
        const doc = readChunkedDocument(ns, key, 1);
        if (!doc.data) return collection(doc.source, [], [], doc.missing);
        if (!Array.isArray(doc.data.auctions)) throw new Error("Missing auctions array.");
        const rows: SavedAuction[] = [];
        const issues: string[] = [];
        const ids = new Set<string>();
        for (const [index, a] of doc.data.auctions.entries()) {
            const template = object(a) && object(a.template) ? a.template : null;
            const item = template ? normalizeItem(template.typeId ?? template.id) : null;
            const auctionId = object(a) && (string(a.id) || int(a.id, 1)) ? String(a.id) : null;
            if (!object(a) || auctionId === null || ids.has(auctionId) || !id(a.sellerIdentityId) || !string(a.sellerName) || !template ||
                item === null || !int(a.amount, 1, 255) || !int(a.price, 1, MONEY_MAX) ||
                (a.status !== "active" && a.status !== "expired") || !int(a.createdAt) || !int(a.expiresAt, a.createdAt) || !int(a.collectUntil, a.expiresAt)) {
                issues.push(`Unreadable or duplicate auction at row ${  index + 1  }.`);
                continue;
            }
            ids.add(auctionId);
            rows.push({ id: auctionId, sellerId: a.sellerIdentityId, sellerName: a.sellerName, itemId: item, template,
                amount: a.amount, priceCents: a.price, status: a.status, createdAt: a.createdAt, expiresAt: a.expiresAt, collectUntil: a.collectUntil });
        }
        // Duplicate IDs are ambiguous; never present the first as safe to act on.
        const counts = new Map<string, number>();
        for (const a of doc.data.auctions) if (object(a) && (string(a.id) || int(a.id, 1))) counts.set(String(a.id), (counts.get(String(a.id)) ?? 0) + 1);
        return collection(doc.source, rows.filter(r => counts.get(r.id) === 1), issues);
    } catch (error) { return unavailable(key, message(error)); }
}

function readIndividual<T>(ns: RecordData | null, kind: "order" | "bounty", parse: (data: RecordData, keyId: string) => T): SavedCollection<T> {
    const prefix = `lilymoney:${  kind  }_v1:`;
    if (!ns) return unavailable(prefix, "World dynamic properties are unavailable.");
    const rows: T[] = [];
    const issues: string[] = [];
    for (const [key, raw] of Object.entries(ns)) {
        if (!key.startsWith(`lilymoney:${  kind  }_v`) || !/^lilymoney:(order|bounty)_v\d+:/.test(key)) continue;
        try {
            if (!key.startsWith(prefix)) throw new Error("Unsupported saved format.");
            rows.push(parse(jsonObject(raw), key.slice(prefix.length)));
        } catch (error) { issues.push(`${key  }: ${  message(error)}`); }
    }
    return collection(prefix, rows, issues);
}

function parseOrder(r: RecordData, key: string): SavedOrder {
    if (!/^\d{1,20}$/.test(key) || r.id !== key || r.v !== 1 || !int(r.revision, 1) ||
        !id(r.ownerId) || !string(r.ownerName) || r.ownerName.length > 100 || !itemId(r.itemId) || !/^minecraft:[a-z0-9_]+$/.test(r.itemId) ||
        !int(r.quantity, 1, 1000000) || !int(r.delivered, 0, r.quantity) ||
        !int(r.collected, 0, r.delivered) || !int(r.price, 1, MONEY_MAX) || !int(r.price * r.quantity, 1, MONEY_MAX) ||
        !int(r.created) || !int(r.expires, r.created + 1) || !int(r.escrow, 0, r.price * r.quantity) ||
        (r.status !== "active" && r.status !== "completed" && r.status !== "cancelled" && r.status !== "expired")) throw new Error("Invalid saved order.");
    const outstanding = (r.quantity - r.delivered) * r.price;
    if (r.status === "active" ? !outstanding || r.escrow !== outstanding :
        r.status === "completed" ? outstanding !== 0 || r.escrow !== 0 :
        r.status === "cancelled" ? r.escrow !== 0 : r.escrow !== 0 && r.escrow !== outstanding) throw new Error("Inconsistent order escrow.");
    return { id: key, ownerId: r.ownerId, ownerName: r.ownerName, itemId: r.itemId, quantity: r.quantity, delivered: r.delivered,
        collected: r.collected, priceCents: r.price, escrowCents: r.escrow, status: r.status, createdAt: r.created, expiresAt: r.expires, revision: r.revision };
}
function parseBounty(r: RecordData, key: string): SavedBounty {
    if (!id(key) || r.identityId !== key || r.v !== 1 || !int(r.revision, 1) || !string(r.name) ||
        r.name.length > 100 || !int(r.total, 1, MONEY_MAX) || !Array.isArray(r.contributions) ||
        !r.contributions.length || r.contributions.length > 100) throw new Error("Invalid saved bounty.");
    const contributions: SavedContribution[] = [];
    const seen = new Set<string>();
    let total = 0;
    for (const c of r.contributions) {
        if (!object(c) || !id(c.identityId) || seen.has(c.identityId) || !string(c.name) || c.name.length > 100 || !int(c.amount, 1, MONEY_MAX)) throw new Error("Invalid bounty contribution.");
        total += c.amount;
        seen.add(c.identityId);
        contributions.push({ identityId: c.identityId, name: c.name, amountCents: c.amount });
    }
    if (total !== r.total) throw new Error("Contribution total does not match the saved bounty.");
    return { targetId: key, targetName: r.name, totalCents: r.total, revision: r.revision, contributions };
}

function readShop(ns: RecordData | null): SavedCollection<ShopOffer> {
    const key = "lilymoney:shop_v2";
    if (!ns) return unavailable(key, "World dynamic properties are unavailable.");
    try {
        const doc = readChunkedDocument(ns, key, 2, [4]);
        if (!doc.data) return collection(doc.source, [], [], doc.missing);
        if (!Array.isArray(doc.data.categories)) throw new Error("Missing shop categories.");
        const rows: ShopOffer[] = [];
        const issues: string[] = [];
        for (const [ci, c] of doc.data.categories.entries()) {
            if (!object(c) || !string(c.name) || !Array.isArray(c.items)) { issues.push(`Invalid shop category ${  ci + 1  }.`); continue; }
            for (const [ii, offer] of c.items.entries()) {
                const template = object(offer) && object(offer.template) ? offer.template : null;
                const item = object(offer) ? normalizeItem(template?.typeId ?? template?.id ?? offer.id) : null;
                if (!object(offer) || (offer.template !== undefined && !template) || !item ||
                    !int(offer.buy, 0, MONEY_MAX) || !int(offer.sell, 0, MONEY_MAX) ||
                    typeof offer.allowBuy !== "boolean" || typeof offer.allowSell !== "boolean") {
                    issues.push(`Invalid shop offer at category ${  ci + 1  }, item ${  ii + 1  }.`);
                    continue;
                }
                rows.push({ key: `${ci  }:${  ii}`, category: c.name, itemId: item, template, buyCents: offer.buy, sellCents: offer.sell,
                    allowBuy: offer.allowBuy, allowSell: offer.allowSell });
            }
        }
        return collection(doc.source, rows, issues);
    } catch (error) { return unavailable(key, message(error)); }
}

function readJobs(ns: RecordData | null): SavedCollection<JobDefinition> {
    const current = "lilymoney:jobs_v2";
    const legacy = "lilymoney:jobs_v1";
    if (!ns) return unavailable(current, "World dynamic properties are unavailable.");
    const key = ns[current] !== undefined && ns[current] !== "" ? current : ns[legacy] !== undefined && ns[legacy] !== "" ? legacy : current;
    if (ns[key] === undefined || ns[key] === "") return collection(key, [], [], true);
    try {
        const data = jsonObject(ns[key]);
        if (data.v !== undefined && data.v !== 1 && data.v !== 2 && data.v !== 4) throw new Error("Unsupported saved jobs version.");
        if (!Array.isArray(data.jobs)) throw new Error("Missing jobs array.");
        const rows: JobDefinition[] = [];
        const issues: string[] = [];
        const counts = new Map<string, number>();
        for (const j of data.jobs) {if (object(j) && string(j.id)) {
            const key = j.id.trim().toLowerCase();
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }}
        for (const [i, j] of data.jobs.entries()) {
            if (!object(j) || !string(j.id) || !string(j.name) || counts.get(j.id.trim().toLowerCase()) !== 1 || !object(j.rules)) {
                issues.push(`Invalid or duplicate job at row ${  i + 1  }.`); continue;
            }
            const rules: JobDefinition["rules"] = [];
            for (const [key, action] of [["break", "Break"], ["place", "Place"], ["kill", "Kill"]] as const) {
                const rule = j.rules[key];
                if (rule === undefined) continue;
                if (!object(rule)) { issues.push(`${j.id  }: invalid ${  key  } rules.`); continue; }
                for (const [itemId, reward] of Object.entries(rule)) {
                    if (!string(itemId) || !int(reward, 1, MONEY_MAX)) { issues.push(`${j.id  }: invalid reward for ${  itemId  }.`); continue; }
                    rules.push({ action, itemId, rewardCents: reward });
                }
            }
            rows.push({ id: j.id.trim().toLowerCase(), name: j.name, description: typeof j.description === "string" ? j.description : "",
                enabled: j.enabled !== false, allowPlacedBreak: j.allowPlacedBreak === true, rules });
        }
        return collection(key, rows, issues);
    } catch (error) { return unavailable(key, message(error)); }
}

function settingsDocument(ns: RecordData | null, key: string, allowEmpty = false): SettingsDocument {
    if (!ns) return { values: null, source: key, issue: "Saved namespace unavailable." };
    if (ns[key] === undefined || (allowEmpty && ns[key] === "")) return { values: {}, source: key, issue: null };
    try { return { values: jsonObject(ns[key]), source: key, issue: null }; }
    catch (error) { return { values: null, source: key, issue: message(error) }; }
}
function clock(ns: RecordData | null, key: string): number | null {
    if (!ns) return null;
    const raw = ns[key] ?? 0;
    return int(raw) ? raw : null;
}
// Decode reference data through the same validators, but keep it separate from disk data.
const referenceShop = readShop({"lilymoney:shop_v2": JSON.stringify(REFERENCE_SHOP)});
const referenceJobs = readJobs({"lilymoney:jobs_v2": JSON.stringify(REFERENCE_JOBS)});
/**
 *
 */
export function readWorldAdminData(ns: RecordData | null, packVersion: SavedPackVersion | null): WorldAdminData {
    const start = ns?.["lilymoney:start_money_cents"];
    const startNumber = typeof start === "string" && /^\d+$/.test(start) ? Number(start) : start;
    const startingMoneyCents = !ns ? null : start === undefined ? 0 : int(startNumber, 0, MONEY_MAX) ? startNumber : null;
    return { auctions: readAuctions(ns), orders: readIndividual(ns, "order", parseOrder), bounties: readIndividual(ns, "bounty", parseBounty),
        shop: readShop(ns), jobs: readJobs(ns), referenceShop, referenceJobs,
        auctionClock: clock(ns, "lilymoney:ah_v1:clock_ticks"), orderClock: clock(ns, "lilymoney:order_clock_ticks"),
        serverOptions: settingsDocument(ns, "lilymoney:server_options"), personalDefaults: settingsDocument(ns, "lilymoney:money_personal_defaults", true),
        startingMoneyCents, startingMoneyIssue: startingMoneyCents === null ? "Starting money is unavailable or invalid." : null,
        packVersion, players: new Map(), playerScanIssues: [], playerRecordsScanned: 0 };
}

/**
 * Join ScoreboardId -> PlayerId -> player NBT UniqueID; never assume a UUID or name
 * in a LevelDB key equals the addon's scoreboard identity. Ambiguous IDs are excluded.
 */
export function readPlayerIdentityIndex(scoreboard: unknown): Map<string, string> {
    const result = new Map<string, string>();
    if (!object(scoreboard) || !Array.isArray(scoreboard.Entries)) return result;
    const candidates: { uniqueId: string; scoreboardId: string }[] = [];
    const byUnique = new Map<string, number>(), byScore = new Map<string, number>();
    for (const entry of scoreboard.Entries) {
        if (!object(entry)) continue;
        const scoreboardId = scoreboardIdentity(entry.ScoreboardId);
        if (scoreboardId !== null) byScore.set(scoreboardId, (byScore.get(scoreboardId) ?? 0) + 1);
        if (entry.IdentityType !== 1) continue;
        const uniqueId = scoreboardIdentity(entry.PlayerId);
        if (uniqueId === null || scoreboardId === null) continue;
        candidates.push({ uniqueId, scoreboardId });
        byUnique.set(uniqueId, (byUnique.get(uniqueId) ?? 0) + 1);
    }
    for (const { uniqueId, scoreboardId } of candidates) if (byUnique.get(uniqueId) === 1 && byScore.get(scoreboardId) === 1) result.set(uniqueId, scoreboardId);
    return result;
}
/**
 *
 */
export function readPlayerAdminData(nbt: unknown, identities: ReadonlyMap<string, string>, packUuid: string): PlayerAdminData | null {
    if (!object(nbt)) return null;
    const uniqueId = scoreboardIdentity(nbt.UniqueID);
    if (uniqueId === null) return null;
    const identityId = identities.get(uniqueId);
    if (!identityId) return null;
    const tags = nbt.Tags === undefined ? [] : Array.isArray(nbt.Tags) && nbt.Tags.every(t => typeof t === "string") ? nbt.Tags : null;
    let ns: RecordData | null = {};
    if (nbt.DynamicProperties !== undefined) {
        if (!object(nbt.DynamicProperties)) ns = null;
        else {
            const raw = nbt.DynamicProperties[packUuid];
            if (raw !== undefined) ns = object(raw) ? raw : null;
        }
    }
    const displayOptions = settingsDocument(ns, "lilymoney:display_options");
    const autoKey = "lilymoney:autosell_v1";
    let autoSell: PlayerAdminData["autoSell"] = null, autoSellIssue: string | null = null;
    try {
        if (!ns) throw new Error("Player dynamic property namespace unavailable.");
        if (ns[autoKey] === undefined) autoSell = { paused: false, items: [] };
        else {
            const data = jsonObject(ns[autoKey]);
            if (typeof data.paused !== "boolean" || !Array.isArray(data.items) ||
                !data.items.every(item => typeof item === "string" && /^minecraft:[a-z0-9_]+$/.test(item))) throw new Error("Invalid auto-sell preferences.");
            autoSell = { paused: data.paused, items: [...new Set<string>(data.items as string[])] };
        }
    } catch (error) { autoSellIssue = message(error); }
    return { identityId, tags, displayOptions, autoSell, autoSellIssue, autoSellStored: ns !== null && ns[autoKey] !== undefined,
        jobIds: (tags ?? []).filter(tag => tag.startsWith("job:")).map(tag => tag.slice(4)).filter(Boolean) };
}
