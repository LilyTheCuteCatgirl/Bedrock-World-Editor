import type { SettingTarget } from "./LilyMoneyEditTypes";
import type { PlayerAdminData, SettingsDocument, SettingValue, WorldAdminData } from "./LilyMoneyAdminData";

/**
 *
 */
export interface SettingRow {
    key: string;
    label: string;
    group: string;
    value: SettingValue | null;
    source: string;
    money?: boolean;
    target?: SettingTarget;
}
type Field = readonly [key: string, label: string, defaultValue: SettingValue, money?: boolean];
type Group = readonly [title: string, fields: readonly Field[]];

const SERVER_FIELDS: readonly Group[] = [
    ["General Economy", [["pay", "Player payments", true], ["sidebar", "Money sidebar", true], ["belowname", "Below-name display", true]]],
    ["Shop", [["shop", "Shop enabled", true], ["buy", "Allow buying", true], ["sell", "Allow selling", true], ["autosell", "Auto-sell enabled", true],
        ["maxItems", "Maximum items per transaction", 2304], ["search", "Maximum search results", 30]]],
    ["Auction House", [["auctions", "Auction trading enabled", true], ["sort", "Default sort", "Newest"], ["active", "Max active listings per player", 20],
        ["days", "Listing duration (days of world runtime)", 30], ["collect", "Expired item collection duration (days)", 100]]],
    ["Orders", [["orders", "Orders enabled", true], ["orderActive", "Max active orders per player", 20], ["orderQuantity", "Max quantity per order", 1000000],
        ["orderMinimum", "Minimum price per item", 1, true], ["orderDays", "Order duration (days of world runtime)", 30]]],
    ["Bounties", [["bounties", "Bounties enabled", true], ["bountyAnnouncements", "Announce bounties", true], ["bountyMinimum", "Minimum contribution", 100, true]]],
    ["Jobs", [["jobs", "Jobs enabled", true], ["cooldown", "Job change cooldown (minutes)", 0]]],
    ["Performance & timing", [["normalize", "Scoreboard normalization (ticks)", 100], ["poll", "HUD balance polling (ticks)", 20],
        ["refresh", "HUD preferences refresh (ticks)", 40], ["retry", "Scoreboard initialization retry (ticks)", 200],
        ["stats", "Job statistics save (ticks)", 400], ["cleanup", "Placed-block cleanup (ticks)", 200],
        ["expiry", "Auction/order clock updates (ticks)", 72000], ["boot", "Initial startup delay (ticks)", 20],
        ["join", "Player initialization delay (ticks)", 2]]],
];
const DEFAULT_FIELDS: readonly Group[] = [
    ["Default Player Settings", [["hud", "Money HUD", true], ["actionbar", "Money actionbar", false], ["position", "HUD position", "Bottom right"],
        ["notifications", "HUD notifications", true], ["duration", "Notification duration (seconds)", 3],
        ["sound", "Money sounds", true], ["compact", "Compact numbers", false], ["confirmBuy", "Confirm shop purchases", true],
        ["confirmSell", "Confirm shop sales", true], ["confirmAuctionBuy", "Confirm auction purchases", true],
        ["confirmAuctionList", "Confirm new auction listings", true]]],
];
const DISPLAY_FIELDS: readonly Group[] = [
    ["HUD & Appearance", [["color", "HUD text color", "White"], ["boldBalance", "Bold balance text", true]]],
    ["Notifications", [["notifications", "HUD notifications", true], ["duration", "Notification duration (seconds)", 3],
        ["combine", "Combine repeated notifications", true], ["animate", "Notification animations", true]]],
    ["Notification Categories", [["job", "Job rewards", true], ["shop", "Shop", true], ["auction", "Auction House", true],
        ["payment", "Payments", true], ["bounty", "Bounties", true], ["order", "Orders", true], ["admin", "Admin money changes", true],
        ["other", "Other scoreboard changes", true]]],
    ["Notification Details", [["spending", "Show spending", true], ["names", "Show item/mob names", true], ["quantity", "Show quantity", true]]],
    ["Sounds", [["effect", "Money sound effect", "XP Orb"], ["volume", "Sound volume (%)", 100], ["receiveSound", "Receiving money", true],
        ["spendSound", "Spending money", true], ["jobSound", "Job rewards", true], ["auctionSound", "Auction sales", true], ["combineSound", "Combine rapid sounds", false]]],
    ["Number Formatting", [["smart", "Smart money display", false], ["cents", "Display cents", "Always"], ["group", "Thousands separator", "None"],
        ["decimal", "Decimal separator", "Period"]]],
    ["Trade Confirmations", [["confirmBuy", "Confirm shop purchases", true], ["confirmSell", "Confirm shop sales", true],
        ["confirmAuctionBuy", "Confirm auction purchases", true], ["confirmAuctionList", "Confirm auction listings", true]]],
    ["Payment Requests", [["payRequests", "Allow incoming payment requests", true]]],
];

/**
 *
 */
export function settingText(value: SettingValue | null): string {
    return value === null ? "Unavailable" : typeof value === "boolean" ? value ? "On" : "Off" : typeof value === "number" ? value.toLocaleString() : value;
}
function scalar(v: unknown): v is SettingValue {
    return typeof v === "string" || typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v));
}
function knownDefaults(admin: WorldAdminData): boolean {
    // A folder manifest not in the active pack list cannot confirm the runtime defaults.
    return admin.packVersion?.version === "3.5.0" && admin.packVersion.source !== "local manifest";
}
function row(field: Field, group: string, value: SettingValue | null, source: string): SettingRow {
    return { key: field[0], label: field[1], group, value, source, ...(field[3] ? { money: true } : {}) };
}
function ownValue(document: SettingsDocument, key: string): unknown {
    return document.values !== null && Object.hasOwn(document.values, key) ? document.values[key] : undefined;
}
function resolve(field: Field, group: string, doc: SettingsDocument, known: boolean, source = "Saved"): SettingRow {
    if (!doc.values) return row(field, group, null, doc.issue ?? "Cannot read saved settings");
    const v = ownValue(doc, field[0]);
    if (v !== undefined) {
        return scalar(v) && typeof v === typeof field[2]
            ? row(field, group, v, source) : row(field, group, null, "Invalid stored value");
    }
    return row(field, group, known ? field[2] : null, known ? "Addon default (3.5.0)" : "Not saved · addon default unconfirmed");
}
function fields(groups: readonly Group[], doc: SettingsDocument, known: boolean, source?: string): SettingRow[] {
    return groups.flatMap(([group, list]) => list.map(field => resolve(field, group, doc, known, source)));
}
function extras(groups: readonly Group[], doc: SettingsDocument, source: string): SettingRow[] {
    const known = new Set(groups.flatMap(([, list]) => list.map(field => field[0])));
    return Object.entries(doc.values ?? {}).filter(([key]) => !known.has(key)).map(([key, value]) => ({
        key, label: key, group: "Other saved settings", value: scalar(value) ? value : null, source: scalar(value) ? source : "Unsupported stored value",
    }));
}
/**
 *
 */
export function serverSettingRows(admin: WorldAdminData, loggingEnabled: boolean | null): SettingRow[] {
    return [
        { target:"server", key: "startingMoney", label: "Starting money", group: "General Economy", value: admin.startingMoneyCents, source: admin.startingMoneyIssue ?? "Saved value or addon default (zero)", money: true },
        ...fields(SERVER_FIELDS, admin.serverOptions, knownDefaults(admin)).map(r=>({...r,target:"server" as const})), ...extras(SERVER_FIELDS, admin.serverOptions, "Saved server option"),
        { key: "logging", label: "Persistent transaction logging", group: "Logging & History", value: loggingEnabled, source: "Saved world logging state" },
        ...fields(DEFAULT_FIELDS, admin.personalDefaults, knownDefaults(admin), "Saved server default").map(r=>({...r,target:"defaults" as const})), ...extras(DEFAULT_FIELDS, admin.personalDefaults, "Saved server default"),
    ];
}
const inheritedKeys = new Set(["notifications", "duration", "confirmBuy", "confirmSell", "confirmAuctionBuy", "confirmAuctionList"]);
function playerFallback(field: Field, group: string, admin: WorldAdminData): SettingRow {
    return resolve(field, group, admin.personalDefaults, knownDefaults(admin), "Inherited server default");
}
function tagged(field: Field, group: string, admin: WorldAdminData, player: PlayerAdminData, on: string, off: string): SettingRow {
    if (player.tags === null) return row(field, group, null, "Unreadable player tags");
    if (player.tags.includes(on)) return row(field, group, true, player.tags.includes(off) ? "Saved tags (conflicting; on takes precedence)" : "Saved player tag");
    if (player.tags.includes(off)) return row(field, group, false, "Saved player tag");
    return playerFallback(field, group, admin);
}
/**
 *
 */
export function playerSettingRows(admin: WorldAdminData, player: PlayerAdminData): SettingRow[] {
    const tagGroup = "HUD & Appearance";
    const position: Field = ["position", "HUD position", "Bottom right"];
    const positions = ["Top right", "Top left", "Bottom right", "Bottom left"];
    const positionOverrides = positions.filter(p => player.tags?.includes(`lilymoney:hud_${  p.toLowerCase().replace(" ", "_")}`));
    const rows: SettingRow[] = [
        tagged(["hud", "Money HUD", true], tagGroup, admin, player, "lilymoney:hud_on", "lilymoney:hud_off"),
        tagged(["actionbar", "Money actionbar", false], tagGroup, admin, player, "lilymoney:actionbar_on", "lilymoney:actionbar_off"),
        player.tags === null ? row(position, tagGroup, null, "Unreadable player tags") :
            positionOverrides.length ? row(position, tagGroup, positionOverrides[0]!, positionOverrides.length > 1 ? "Conflicting saved tags; first takes precedence" : "Saved player tag") :
            playerFallback(position, tagGroup, admin),
        tagged(["sound", "Money sounds", true], "Sounds", admin, player, "lilymoney:sound_on", "lilymoney:sound_off"),

    ];
    const compact=tagged(["compact","Compact money display",false],"Number Formatting",admin,player,"lilymoney:compact_numbers","lilymoney:compact_off");
    const smart=resolve(["smart","Smart money display",false],"Number Formatting",player.displayOptions,knownDefaults(admin),"Saved player override");
    const mode = smart.value === true ? "Smart" : smart.value === false && compact.value === true ? "Compact" : smart.value === false && compact.value === false ? "Full" : null;
    rows.push({key:"mode",label:"Money display format",group:"Number Formatting",value:mode,source:mode === null ? "Unavailable" : "Saved tags and display options"});
    for (const [group, list] of DISPLAY_FIELDS) {for (const field of list) {
        if(field[0]==="smart") continue;
        const doc = player.displayOptions;
        if (doc.values === null) rows.push(row(field, group, null, doc.issue ?? "Unreadable player options"));
        else if (ownValue(doc, field[0]) !== undefined) rows.push(resolve(field, group, doc, knownDefaults(admin), "Saved player override"));
        else if (inheritedKeys.has(field[0])) rows.push(playerFallback(field, group, admin));
        else rows.push(resolve(field, group, doc, knownDefaults(admin)));
    }}
    return [...rows.map(r=>({...r,target:"player" as const})),...extras(DISPLAY_FIELDS, player.displayOptions,"Saved player override")];
}
