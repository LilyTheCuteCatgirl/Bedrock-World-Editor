import NBT from "prismarine-nbt";
import { createHash } from "node:crypto";

// Work on typed NBT, never a simplified object (which would lose tag types).
/**
 *
 */
export interface Tag { type: string; value: unknown }
export type Compound = Record<string, Tag>;
export type Doc = Record<string, unknown>;
export class LilyMoneyRescanRequired extends Error {}
export const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
/**
 *
 */
export function record(value: unknown): Doc {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object in the saved document.");
    return value as Doc;
}
/**
 *
 */
export function compound(tag: Tag | undefined): Compound {
    if (!tag || tag.type !== "compound") throw new Error("Expected an NBT compound.");
    return record(tag.value) as Compound;
}
/**
 *
 * @param create
 */
export function child(parent: Compound, key: string, create = false): Compound {
    if (!Object.hasOwn(parent,key) && create) parent[key] = { type: "compound", value: {} };
    return compound(parent[key]);
}
/**
 *
 * @param allowMissing
 * @param allowEmpty
 */
export function json(ns: Compound, key: string, allowMissing = false, allowEmpty = false): Doc {
    const tag = ns[key];
    if (allowMissing && (!tag || (allowEmpty && tag.type === "string" && tag.value === ""))) return {};
    if (!tag || tag.type !== "string" || typeof tag.value !== "string") throw new Error(`Invalid saved document: ${  key}`);
    return record(JSON.parse(tag.value));
}
/**
 *
 */
export function putString(ns: Compound, key: string, value: string): void {
    if (ns[key] && ns[key].type !== "string") throw new Error(`Unexpected NBT type: ${  key}`);
    if (Buffer.byteLength(value,"utf8") > 32767) throw new Error("The edited document exceeds the addon's 32767-byte property limit.");
    ns[key] = { type: "string", value };
}
/**
 *
 */
export function putJson(ns: Compound, key: string, value: Doc): void {
    putString(ns,key,JSON.stringify(value));
}
/**
 *
 */
export function items(value: unknown): unknown[] {
    if (!Array.isArray(value)) throw new Error("Invalid saved array.");
    return value;
}
/**
 *
 */
export function plainNamespace(ns: Compound): Doc {
    return Object.fromEntries(Object.entries(ns).map(([key,tag])=>[key,tag.value]));
}

/**
 *
 */
export function editModeAllowed(tab: TabManagerTab): boolean {
    // Don't silently write directly to the original world.
    return !tab.readonly && tab.mode === "copyUntilSave";
}
/**
 *
 */
export function checkTab(tab: TabManagerTab, key: Buffer): void {
    if (!editModeAllowed(tab) || !tab.db?.isOpen() || tab.isSaving) throw new Error("Open a writable world copy and wait for any active save to finish.");
    if (tab.openTabs.some(t=>t.target.type==="LevelDBEntry" && t.target.key.equals(key))) throw new Error("Close the separate editor for this LevelDB entry before applying the change.");
}
/**
 *
 */
export async function parseExact(bytes: Buffer) {
    const parsed=await NBT.parse(bytes);
    if (parsed.type !== "little" || !NBT.writeUncompressed(parsed.parsed,parsed.type).equals(bytes))
        {throw new Error("This NBT record cannot be safely round-tripped. No changes were written.");}
    return parsed;
}
