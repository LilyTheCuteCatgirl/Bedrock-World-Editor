import NBT from "prismarine-nbt";
import { createHash } from "node:crypto";
import { LILYMONEY_PACK_UUID, type LilyMoneyDiscoveryResult } from "./LilyMoneyData";
import { readChunkedDocument, readWorldAdminData, readPlayerIdentityIndex, readPlayerAdminData, type SettingValue } from "./LilyMoneyAdminData";
import { acceptsSetting, canEditJobs, canEditShop, knownEditVersion, MAX_CENTS, settingSpec, type AdminEdit } from "./LilyMoneyEditTypes";

// Work on typed NBT, never a simplified object (which would lose tag types).
type Tag = { type: string; value: unknown };
type Compound = Record<string, Tag>;
type Doc = Record<string, unknown>;
const worldKey = Buffer.from("DynamicProperties");
const shopKey = "lilymoney:shop_v2";
const locks = new WeakSet<TabManagerTab>();
export class LilyMoneyRescanRequired extends Error {}
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
function record(value: unknown): Doc {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object in the saved document.");
    return value as Doc;
}
function compound(tag: Tag | undefined): Compound {
    if (!tag || tag.type !== "compound") throw new Error("Expected an NBT compound.");
    return record(tag.value) as Compound;
}
function child(parent: Compound, key: string, create = false): Compound {
    if (!Object.hasOwn(parent,key) && create) parent[key] = { type: "compound", value: {} };
    return compound(parent[key]);
}
function json(ns: Compound, key: string, allowMissing = false, allowEmpty = false): Doc {
    const tag = ns[key];
    if (allowMissing && (!tag || (allowEmpty && tag.type === "string" && tag.value === ""))) return {};
    if (!tag || tag.type !== "string" || typeof tag.value !== "string") throw new Error("Invalid saved document: " + key);
    return record(JSON.parse(tag.value));
}
function putString(ns: Compound, key: string, value: string): void {
    if (ns[key] && ns[key]!.type !== "string") throw new Error("Unexpected NBT type: " + key);
    if (Buffer.byteLength(value,"utf8") > 32767) throw new Error("The edited document exceeds the addon's 32767-byte property limit.");
    ns[key] = { type: "string", value };
}
function putJson(ns: Compound, key: string, value: Doc): void {
    putString(ns,key,JSON.stringify(value));
}
function requireCents(value: number, min = 0): void {
    if (!Number.isSafeInteger(value) || value < min || value > MAX_CENTS) throw new Error("Invalid amount.");
}
function requireBool(value: boolean): void {
    if (typeof value !== "boolean") throw new Error("Invalid toggle value.");
}
function items(value: unknown): unknown[] {
    if (!Array.isArray(value)) throw new Error("Invalid saved array.");
    return value;
}
function plainNamespace(ns: Compound): Doc {
    return Object.fromEntries(Object.entries(ns).map(([key,tag])=>[key,tag.value]));
}

/** Same code-point-aware byte limit as the addon's chunkedDocument store. */
export function splitShopDocument(text: string): string[] {
    const parts: string[] = [];
    let start = 0, bytes = 0, offset = 0;
    for (const point of text) {
        const size = Buffer.byteLength(point,"utf8");
        if (bytes + size > 30000) { parts.push(text.slice(start,offset)); start = offset; bytes = 0; }
        bytes += size; offset += point.length;
    }
    parts.push(text.slice(start));
    if (parts.length >= 300) throw new Error("Shop exceeds the existing chunk limit.");
    return parts;
}
function applyShop(ns: Compound, edit: Extract<AdminEdit,{kind:"shop"}>, admin: ReturnType<typeof readWorldAdminData>): void {
    if (!canEditShop(admin) || !admin.shop.rows.some(row=>row.key===edit.key)) throw new Error("A complete supported saved shop is required.");
    requireCents(edit.buy); requireCents(edit.sell); requireBool(edit.allowBuy); requireBool(edit.allowSell);
    if ((edit.allowBuy && edit.buy === 0) || (edit.allowSell && edit.sell === 0)) throw new Error("Enabled trades require a positive price.");
    const doc = readChunkedDocument(plainNamespace(ns),shopKey,2,[4]).data;
    if (!doc || (doc.v !== 2 && doc.v !== 4)) throw new Error("Unsupported shop document version.");
    const [ci,ii] = edit.key.split(":").map(Number);
    const category = record(items(doc.categories)[ci!]);
    const offer = record(items(category.items)[ii!]);
    Object.assign(offer,{buy:edit.buy,sell:edit.sell,allowBuy:edit.allowBuy,allowSell:edit.allowSell});
    // The current addon migrates the inline legacy v4 catalog to chunked v2.
    // Keep an inline catalog inline when possible; never replace the stale backup.
    const chunked = ns[shopKey+":meta"] && ns[shopKey+":meta"]!.value !== "";
    const raw = JSON.stringify(doc);
    if (!chunked && Buffer.byteLength(raw,"utf8") <= 30000) { putString(ns,shopKey,raw); return; }
    doc.v = 2;
    const parts = splitShopDocument(JSON.stringify(doc));
    for (let i=0;i<parts.length;i++) putString(ns,shopKey+":part_"+i,parts[i]!);
    for (const key of Object.keys(ns)) if (key.startsWith(shopKey+":part_") && Number(key.slice((shopKey+":part_").length)) >= parts.length) putString(ns,key,"");
    const meta = chunked ? json(ns,shopKey+":meta") : {};
    putJson(ns,shopKey+":meta",{...meta,v:2,parts:parts.length});
}
function applyJob(ns: Compound, edit: Extract<AdminEdit,{kind:"job"|"rule"}>, admin: ReturnType<typeof readWorldAdminData>): void {
    if (!canEditJobs(admin)) throw new Error("A complete supported saved job document is required.");
    const key = admin.jobs.source;
    if (key !== "lilymoney:jobs_v2" && key !== "lilymoney:jobs_v1") throw new Error("Invalid jobs property.");
    const doc = json(ns,key);
    if (doc.v !== 1 && doc.v !== 2 && doc.v !== 4) throw new Error("Unsupported jobs document version.");
    const job = items(doc.jobs).map(record).find(j=>typeof j.id==="string" && j.id.trim().toLowerCase()===edit.id);
    if (!job) throw new Error("The saved job no longer exists.");
    if (edit.kind === "job") {
        const name = edit.name.trim(), description = edit.description.trim();
        if (!name || name.length>128 || description.length>1024) throw new Error("Enter a job name (1–128 characters) and description (up to 1024).");
        requireBool(edit.enabled); requireBool(edit.allowPlacedBreak);
        Object.assign(job,{name,description,enabled:edit.enabled,allowPlacedBreak:edit.allowPlacedBreak});
    } else {
        const action = edit.action.toLowerCase();
        if (!["break","place","kill"].includes(action)) throw new Error("Invalid reward action.");
        const rules = record(job.rules);
        const rulesForAction = rules[action] === undefined ? {} : record(rules[action]);
        const exists = Object.hasOwn(rulesForAction,edit.itemId);
        if (edit.create) {
            if (exists || !/^[a-z0-9_]+:[a-z0-9_./-]+$/.test(edit.itemId)) throw new Error("Enter a unique namespaced item or entity ID.");
            if (edit.reward === null) throw new Error("A new rule requires a reward.");
        } else if (!exists) throw new Error("That reward rule no longer exists.");
        if (edit.reward === null) delete rulesForAction[edit.itemId];
        else { requireCents(edit.reward,1); Object.defineProperty(rulesForAction,edit.itemId,{value:edit.reward,writable:true,enumerable:true,configurable:true}); }
        rules[action] = rulesForAction;
    }
    putJson(ns,key,doc);
}
const tagOptions: Readonly<Record<string, readonly [string,string]>> = {
    hud: ["lilymoney:hud_on","lilymoney:hud_off"],
    actionbar: ["lilymoney:actionbar_on","lilymoney:actionbar_off"],
    sound: ["lilymoney:sound_on","lilymoney:sound_off"],
    compact: ["lilymoney:compact_numbers","lilymoney:compact_off"],
};
const positions = ["Top right","Top left","Bottom right","Bottom left"];
const positionTag = (p: string) => "lilymoney:hud_"+p.toLowerCase().replace(" ","_");
function setTags(root: Compound, remove: readonly string[], add: string): void {
    let tags: string[] = [];
    if (root.Tags) {
        if (root.Tags.type !== "list") throw new Error("Unreadable player tags.");
        const list=record(root.Tags.value);
        if (!Array.isArray(list.value) || !list.value.every(t=>typeof t==="string") || (list.type!=="string" && !(list.type==="end" && list.value.length===0))) throw new Error("Unreadable player tags.");
        tags=list.value as string[];
    }
    root.Tags={type:"list",value:{type:"string",value:[...tags.filter(t=>!remove.includes(t)),add]}};
}
function writeSetting(root: Compound, ns: Compound, edit: Extract<AdminEdit,{kind:"setting"}>, versionKnown: boolean): void {
    if (!versionKnown) throw new Error("Settings editing requires the active v3.5.0 behavior pack.");
    const spec = settingSpec(edit.target,edit.key);
    if (!spec || !acceptsSetting(spec,edit.value)) throw new Error("Unsupported setting or invalid value.");
    const {key,value}=edit;
    if (edit.target==="server" && key==="startingMoney") {
        requireCents(value as number);
        const old=ns["lilymoney:start_money_cents"];
        if (old && old.type!=="double" && old.type!=="int" && old.type!=="float" && old.type!=="string" && old.type!=="long") throw new Error("Invalid starting-money NBT tag.");
        // Script API numeric dynamic properties are NBT doubles.
        ns["lilymoney:start_money_cents"]={type:"double",value};
        return;
    }
    if (edit.target==="player" && Object.hasOwn(tagOptions,key)) {
        const [on,off]=tagOptions[key]!;
        setTags(root,[on,off],value===true?on:off);
        return;
    }
    if (edit.target==="player" && key==="position") {
        setTags(root,positions.map(positionTag),positionTag(String(value)));
        return;
    }
    const dpKey = edit.target==="server" ? "lilymoney:server_options" : edit.target==="defaults" ? "lilymoney:money_personal_defaults" : "lilymoney:display_options";
    const doc = json(ns,dpKey,true,edit.target==="defaults");
    if (edit.target==="player" && key==="mode") {
        const [on,off]=tagOptions.compact!;
        setTags(root,[on,off],value==="Compact"?on:off);
        doc.smart=value==="Smart";
    } else doc[key]=value;
    if (edit.target==="player" && (key==="group" || key==="decimal") && (doc.group??"None")===(doc.decimal??"Period")) throw new Error("Choose different thousands and decimal separators.");
    putJson(ns,dpKey,doc);
}
function playerNamespace(root: Compound): Compound {
    return child(child(root,"DynamicProperties",true),LILYMONEY_PACK_UUID,true);
}

export function editModeAllowed(tab: TabManagerTab): boolean {
    // Don't silently write directly to the original world.
    return !tab.readonly && tab.mode === "copyUntilSave";
}
function checkTab(tab: TabManagerTab, key: Buffer): void {
    if (!editModeAllowed(tab) || !tab.db?.isOpen() || tab.isSaving) throw new Error("Open a writable world copy and wait for any active save to finish.");
    if (tab.openTabs.some(t=>t.target.type==="LevelDBEntry" && t.target.key.equals(key))) throw new Error("Close the separate editor for this LevelDB entry before applying the change.");
}
async function parseExact(bytes: Buffer) {
    const parsed=await NBT.parse(bytes);
    if (parsed.type !== "little" || !NBT.writeUncompressed(parsed.parsed,parsed.type).equals(bytes))
        throw new Error("This NBT record cannot be safely round-tripped. No changes were written.");
    return parsed;
}
export async function applyLilyMoneyEdit(tab: TabManagerTab, discovery: LilyMoneyDiscoveryResult, edit: AdminEdit): Promise<void> {
    if (locks.has(tab)) throw new Error("Another LilyMoney edit is already running.");
    locks.add(tab);
    try {
        const snapshot=discovery.editSnapshot;
        if (!snapshot?.world || !tab.db) throw new Error("Rescan to obtain a writable saved snapshot.");
        const isPlayer=edit.kind==="autoSellPause" || (edit.kind==="setting" && edit.target==="player");
        const identityId=edit.kind==="autoSellPause" || edit.kind==="setting" ? edit.identityId : "";
        const player=isPlayer?snapshot.players.get(identityId):undefined;
        if (isPlayer && (!player || !snapshot.scoreboard)) throw new Error("No unambiguous player record is available.");
        const key=player?.key ?? worldKey;
        checkTab(tab,key);
        const db=tab.db;
        const world=await db.get(worldKey);
        if (!world || hash(world)!==snapshot.world) throw new LilyMoneyRescanRequired("World data changed since the scan. Rescan before editing.");
        const original=player?await db.get(key):world;
        if (!original || hash(original)!==(player?.fingerprint??snapshot.world)) throw new LilyMoneyRescanRequired("The selected record changed since the scan. Rescan before editing.");
        const parsed=await parseExact(original);
        const root=compound(parsed.parsed as unknown as Tag);
        const admin=discovery.adminData;
        if (isPlayer) {
            if (!knownEditVersion(admin)) throw new Error("Player settings editing requires the active v3.5.0 behavior pack.");
            const scoreboard=await db.get("scoreboard");
            if (!scoreboard || hash(scoreboard)!==snapshot.scoreboard) throw new LilyMoneyRescanRequired("Player identity data changed. Rescan before editing.");
            const identities=readPlayerIdentityIndex(NBT.simplify((await NBT.parse(scoreboard)).parsed));
            const current=readPlayerAdminData(NBT.simplify(parsed.parsed),identities,LILYMONEY_PACK_UUID);
            if (!current || current.identityId!==identityId) throw new LilyMoneyRescanRequired("Player identity no longer matches.");
            if (edit.kind==="autoSellPause") {
                if (!current.autoSell) throw new Error("Unreadable saved auto-sell preferences.");
                requireBool(edit.paused);
                const ns=playerNamespace(root);
                const doc=json(ns,"lilymoney:autosell_v1",true);
                putJson(ns,"lilymoney:autosell_v1",{...doc,paused:edit.paused,items:doc.items??[]});
            } else if (edit.kind==="setting") {
                // Tag-only edits do not create an empty dynamic-property namespace.
                const tagOnly=Object.hasOwn(tagOptions,edit.key)||edit.key==="position";
                if (!tagOnly && current.displayOptions.values===null) throw new Error("Unreadable player display options.");
                writeSetting(root,tagOnly?{}:playerNamespace(root),edit,true);
            }
        } else {
            const ns=child(root,LILYMONEY_PACK_UUID);
            const current=readWorldAdminData(plainNamespace(ns),admin.packVersion);
            if (edit.kind==="shop") applyShop(ns,edit,current);
            else if (edit.kind==="job" || edit.kind==="rule") applyJob(ns,edit,current);
            else if (edit.kind==="setting") {
                if (edit.key==="startingMoney" && current.startingMoneyCents===null) throw new Error("Unreadable starting money.");
                if (edit.key!=="startingMoney" && (edit.target==="server"?current.serverOptions:current.personalDefaults).values===null) throw new Error("Unreadable settings document.");
                writeSetting(root,ns,edit,knownEditVersion(admin));
            } else throw new Error("Invalid edit target.");
        }
        const updated=NBT.writeUncompressed(parsed.parsed,parsed.type);
        if (updated.equals(original)) return;
        // A single atomic LevelDB put updates the entire typed NBT record,
        // including both chunk metadata and contents. Recheck before writing.
        checkTab(tab,key);
        if (tab.db!==db) throw new LilyMoneyRescanRequired("The database changed. Reopen this integration.");
        if (isPlayer) {
            const currentWorld=await db.get(worldKey), currentScoreboard=await db.get("scoreboard");
            if (!currentWorld?.equals(world) || !currentScoreboard || hash(currentScoreboard)!==snapshot.scoreboard) throw new LilyMoneyRescanRequired("World or identity data changed. Rescan before editing.");
        }
        const latest=await db.get(key);
        if (!latest?.equals(original)) throw new LilyMoneyRescanRequired("The selected record changed. Rescan before editing.");
        checkTab(tab,key);
        if (tab.db!==db) throw new LilyMoneyRescanRequired("The database changed. Reopen this integration.");
        try { await db.put(key,updated); }
        catch (error) {
            // Don't blindly roll back; a failed write may have completed.
            const actual=await db.get(key).catch(()=>null);
            if (actual?.equals(original)) throw error;
            tab.setLevelDBIsModified();
            if (!actual?.equals(updated)) throw new LilyMoneyRescanRequired("Write outcome could not be verified. Do not save the world; rescan or reopen a backup.");
        }
        tab.setLevelDBIsModified();
        const actual=await db.get(key).catch(()=>null);
        if (!actual?.equals(updated)) throw new LilyMoneyRescanRequired("Write verification failed. Do not save the world; rescan or reopen a backup.");
    } finally { locks.delete(tab); }
}
