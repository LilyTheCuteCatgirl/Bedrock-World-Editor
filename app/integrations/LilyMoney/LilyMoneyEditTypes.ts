import type { SettingValue, WorldAdminData, SavedCollection } from "./LilyMoneyAdminData";

export const MAX_CENTS = 214748364799;
export const MIN_CENTS = -214748364700;
/**
 *
 */
export interface EditSnapshot {
    world: string | null;
    scoreboard: string | null;
    players: Map<string, { key: Buffer; fingerprint: string }>;
    storages?: Map<string,string>;
}
export type SettingTarget = "server" | "defaults" | "player";
export type AdminEdit =
    | { kind: "shop"; key: string; buy: number; sell: number; allowBuy: boolean; allowSell: boolean }
    | { kind: "job"; id: string; name: string; description: string; enabled: boolean; allowPlacedBreak: boolean }
    | { kind: "rule"; id: string; action: "Break" | "Place" | "Kill"; itemId: string; reward: number | null; create: boolean }
    | { kind: "setting"; target: SettingTarget; identityId: string; key: string; value: SettingValue }
    | { kind: "autoSellPause"; identityId: string; paused: boolean }
    | { kind: "balance"; identityId: string; cents: number }
    | { kind: "auction"; id: string; disposition: "refund" | "destroy" }
    | { kind: "order"; id: string; disposition: "refund" | "destroy" }
    | { kind: "bounty"; id: string; disposition: "refund" | "destroy" }
    | { kind: "logging"; enabled: boolean };

export type EditHandler = (edit: AdminEdit) => Promise<void>;
export type SettingSpec = { type: "boolean" } | { type: "choice"; choices: readonly SettingValue[] } | { type: "integer" | "money"; min: number; max: number };

const bool = { type: "boolean" } as const;
const choice = (...choices: SettingValue[]): SettingSpec => ({ type: "choice", choices });
const integer = (min: number, max: number): SettingSpec => ({ type: "integer", min, max });
const money = (min: number): SettingSpec => ({ type: "money", min, max: MAX_CENTS });
const position = choice("Top right", "Top left", "Bottom right", "Bottom left");
const duration = choice(1, 2, 3, 4, 5, 7, 10);
const personal: Readonly<Record<string, SettingSpec>> = {
    hud: bool, actionbar: bool, position, notifications: bool, duration, sound: bool, compact: bool,
    confirmBuy: bool, confirmSell: bool, confirmAuctionBuy: bool, confirmAuctionList: bool,
};
const server: Readonly<Record<string, SettingSpec>> = {
    startingMoney: money(0), pay: bool, sidebar: bool, belowname: bool, shop: bool, buy: bool, sell: bool, autosell: bool,
    maxItems: integer(1, 2304), search: choice(10,25,30,50,100), auctions: bool, sort: choice("Newest","Cheapest","Most Expensive"),
    active: integer(1,100), days: choice(1,3,7,14,30), collect: choice(7,30,60,100),
    orders: bool, orderActive: integer(1,100), orderQuantity: integer(1,1000000), orderMinimum: money(1), orderDays: choice(1,3,7,14,30),
    bounties: bool, bountyAnnouncements: bool, bountyMinimum: money(1), jobs: bool, cooldown: choice(0,1,5,15,30,60),
    normalize: choice(100,200,400), poll: choice(20,40,60), refresh: choice(40,80,120), retry: choice(200,400,600),
    stats: choice(400,600,1200), cleanup: choice(200,400,600), expiry: choice(18000,36000,72000), boot: choice(20,40,60), join: choice(2,5,10),
};
const player: Readonly<Record<string, SettingSpec>> = {
    ...personal, mode: choice("Full","Compact","Smart"), color: choice("White","Pink","Purple","Gold","Green"), boldBalance: bool,
    combine: bool, animate: bool, job: bool, shop: bool, auction: bool, payment: bool, bounty: bool, order: bool, admin: bool, other: bool,
    spending: bool, names: bool, quantity: bool, effect: choice("XP Orb","Coin","Soft"), volume: choice(25,50,75,100),
    receiveSound: bool, spendSound: bool, jobSound: bool, auctionSound: bool, combineSound: bool, smart: bool,
    cents: choice("Always","Hide .00","Never"), group: choice("None","Comma","Period","Space"), decimal: choice("Period","Comma"), payRequests: bool,
};
/**
 *
 */
export function settingSpec(target: SettingTarget, key: string): SettingSpec | undefined {
    const specs = target === "server" ? server : target === "defaults" ? personal : player;
    return Object.hasOwn(specs,key) ? specs[key] : undefined;
}
/**
 *
 */
export function acceptsSetting(spec: SettingSpec, value: SettingValue): boolean {
    if (spec.type === "boolean") return typeof value === "boolean";
    if (spec.type === "choice") return spec.choices.includes(value);
    return typeof value === "number" && Number.isSafeInteger(value) && value >= spec.min && value <= spec.max;
}
/**
 *
 * @param min
 */
export function parseMoneyInput(raw: string, min = 0): number {
    const match = /^(-?)(\d+)(?:[.,](\d{1,2}))?$/.exec(raw.trim());
    if (!match) throw new Error("Enter an amount with at most two decimal places.");
    const cents = (match[1] === "-" ? -1 : 1) * (Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2,"0")));
    if (!Number.isSafeInteger(cents) || cents > MAX_CENTS || cents < min) throw new Error("Amount exceeds LilyMoney's supported limit.");
    return cents;
}
/**
 *
 */
export function moneyInput(cents: number): string { return (cents / 100).toFixed(2); }
/**
 *
 */
export function completeSaved<T>(collection: SavedCollection<T>): boolean {
    return collection.status === "saved" || collection.status === "empty";
}
/**
 *
 */
export function knownEditVersion(admin: WorldAdminData): boolean {
    return admin.packVersion?.version === "3.5.0" && admin.packVersion.source !== "local manifest";
}
/**
 * Only enable formats explicitly verified against the test addon. An absent
 * manifest is allowed for already-saved shop/jobs formats, not for new settings.
 */
export function canEditShop(admin: WorldAdminData): boolean {
    return completeSaved(admin.shop) && (!admin.packVersion || knownEditVersion(admin));
}
/**
 *
 */
export function canEditJobs(admin: WorldAdminData): boolean {
    return completeSaved(admin.jobs) && (!admin.packVersion || knownEditVersion(admin));
}
