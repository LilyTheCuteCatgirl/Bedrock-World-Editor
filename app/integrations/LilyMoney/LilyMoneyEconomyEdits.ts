import NBT from "prismarine-nbt";
import { LILYMONEY_PACK_UUID, type LilyMoneyDiscoveryResult } from "./LilyMoneyData";
import { readSavedWallets, scoreboardIdentity } from "./LilyMoneyCurrentState";
import { readWorldAdminData, readChunkedDocument, type WorldAdminData } from "./LilyMoneyAdminData";
import { resolveLilyMoneyName } from "./LilyMoneyNames";
import { knownEditVersion, completeSaved, MIN_CENTS, MAX_CENTS, type AdminEdit } from "./LilyMoneyEditTypes";
import { checkTab, hash, parseExact, child, compound, record, json, putJson, putString, plainNamespace, LilyMoneyRescanRequired, type Compound, type Tag, type Doc } from "./LilyMoneyEditNBT";
import { planLogAppend, historyWriteIssue, type LogEvent, type PlannedWrite } from "./LilyMoneyLogWriter";

type EconomyEdit = Extract<AdminEdit,{kind:"balance"|"auction"|"order"|"bounty"|"logging"}>;
/**
 *
 */
export function isEconomyEdit(edit:AdminEdit):edit is EconomyEdit {
    return ["balance","auction","order","bounty","logging"].includes(edit.kind);
}
const worldKey=Buffer.from("DynamicProperties");
const scoreboardKey=Buffer.from("scoreboard");
const loggingKey="lilymoney:transaction_logging";
const actorName="Bedrock World Editor";
const clean=(v:string)=>v.replace(/§./g,"").replace(/[\r\n]+/g," ").trim();
const safeInt=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n);
function amount(value:number):void{
    if(!safeInt(value)||value<MIN_CENTS||value>MAX_CENTS)throw new Error("Balance is outside LilyMoney's supported range.");
}
function list(tag:Tag|undefined):Compound[]{
    if(tag?.type!=="list")throw new Error("Unsupported scoreboard list type.");
    const v=record(tag.value);
    if(!Array.isArray(v.value)||v.type!=="compound"&&!(v.type==="end"&&v.value.length===0))throw new Error("Unsupported scoreboard compound list.");
    return v.value as Compound[];
}
function idTag(tag:Tag|undefined):string|null{
    return tag?scoreboardIdentity(tag.value):null;
}
/**
 *
 */
export function editSavedWallet(root:Compound, identityId:string,cents:number):void{
    amount(cents);
    const entries=list(root.Entries);
    const entry=entries.filter(row=>idTag(row.ScoreboardId)===identityId);
    if(entry.length!==1||entry[0]!.IdentityType?.value!==1||entry[0]!.ScoreboardId?.type!=="long")throw new Error("No unique saved player scoreboard identity.");
    const dollars=Math.floor(cents/100);
    const fraction=cents-dollars*100;
    for(const [name,value] of [["money",dollars],["moneycent",fraction]] as const){
        const objectives=list(root.Objectives).filter(o=>o.Name?.value===name);
        if(objectives.length!==1)throw new Error("Money scoreboard objective is unavailable.");
        const obj=objectives[0]!;
        const scores=list(obj.Scores);
        const rows=scores.filter(row=>idTag(row.ScoreboardId)===identityId);
        if(rows.length>1)throw new Error("Duplicate saved balance component.");
        const row=rows[0];
        if(row){
            if(row.Score?.type!=="int")throw new Error("Unsupported saved score type.");
            row.Score={type:"int",value};
        }else{
            // The score uses the same long scoreboard ID as the existing player identity.
            obj.Scores={type:"list",value:{type:"compound",value:[...scores,{ScoreboardId:entry[0]!.ScoreboardId,Score:{type:"int",value}}]}};
        }
    }
}
function writeAuctionDocument(ns:Compound, doc:Doc):void{
    const base="lilymoney:ah_v1";
    const raw=JSON.stringify(doc);
    if(!ns[`${base}:meta`]&&Buffer.byteLength(raw)<=30000){putString(ns,base,raw);return;}
    const parts:string[]=[];let start=0,bytes=0,offset=0;
    for(const point of raw){
        const size=Buffer.byteLength(point);
        if(bytes+size>30000){parts.push(raw.slice(start,offset));start=offset;bytes=0;}
        bytes+=size;offset+=point.length;
    }
    parts.push(raw.slice(start));
    if(parts.length>=300)throw new Error("Auction store exceeds the addon's chunk limit.");
    for(const [i,part] of parts.entries())putString(ns,`${base}:part_${i}`,part);
    for(const key of Object.keys(ns))if(key.startsWith(`${base}:part_`)&&Number(key.slice((`${base}:part_`).length))>=parts.length)putString(ns,key,"");
    const meta=ns[`${base}:meta`]?.value?json(ns,`${base}:meta`):{};
    putJson(ns,`${base}:meta`,{...meta,v:1,parts:parts.length});
}
const retained=(id:string)=>/(^|:)(potion|splash_potion|lingering_potion|(?:[a-z_]+_)?shulker_box)$/.test(id);
function applyAuction(ns:Compound,admin:WorldAdminData,edit:Extract<EconomyEdit,{kind:"auction"}>):void{
    if(!completeSaved(admin.auctions))throw new Error("The auction database is incomplete.");
    const a=admin.auctions.rows.find(r=>r.id===edit.id);
    const doc=readChunkedDocument(plainNamespace(ns),"lilymoney:ah_v1",1).data;
    if(!a||!doc||doc.v!==1||!Array.isArray(doc.auctions))throw new Error("The saved listing is unavailable.");
    const index=doc.auctions.findIndex(row=>String(record(row).id)===edit.id);
    if(index<0)throw new Error("The listing no longer exists.");
    if(edit.disposition==="destroy")doc.auctions.splice(index,1);
    else {
        if(retained(a.itemId))throw new Error("This old potion/shulker listing cannot be restored by the addon. It has been preserved.");
        const clock=admin.auctionClock;
        if(clock===null||clock<a.createdAt)throw new Error("Auction clock is unavailable or invalid.");
        // The addon returns exact saved templates through My Items -> Expired.
        // Do not synthesize inventory NBT or silently discard another expired listing.
        const recoverable=admin.auctions.rows.filter(r=>r.id!==a.id&&r.sellerId===a.sellerId&&!retained(r.itemId)&&(r.status==="expired"||r.expiresAt<=clock));
        if(recoverable.length>=20)throw new Error("The seller's expired-listing limit is reached. Let them collect existing items first.");
        if(!admin.serverOptions.values)throw new Error("Auction collection settings are unreadable.");
        const days=admin.serverOptions.values.collect??100;
        if(typeof days!=="number"||![7,30,60,100].includes(days))throw new Error("Unsupported auction collection duration.");
        const listing=record(doc.auctions[index]);
        const collectUntil=Math.max(a.collectUntil,clock+days*1728000);
        if(!safeInt(collectUntil))throw new Error("Auction collection clock overflow.");
        Object.assign(listing,{status:"expired",expiresAt:clock,collectUntil});
    }
    writeAuctionDocument(ns,doc);
}
function getLogSetting(ns:Compound):boolean{
    const raw=ns[loggingKey];
    if(!raw)return true;
    if(raw.type!=="byte"||(raw.value!==0&&raw.value!==1))throw new Error("Saved logging setting is invalid.");
    return raw.value===1;
}
function assertDisposition(edit:EconomyEdit):void{
    if((edit.kind==="auction"||edit.kind==="order"||edit.kind==="bounty")&&!["refund","destroy"].includes(edit.disposition))throw new Error("Invalid removal mode.");
}
async function commit(tab:TabManagerTab,db:NonNullable<TabManagerTab["db"]>,writes:PlannedWrite[],checks:Map<string,Buffer>):Promise<void>{
    // Every affected key must be verified before an atomic, synchronous LevelDB batch.
    // Never emulate batch with sequential puts.
    for(const [hex,original] of checks){
        const key=Buffer.from(hex,"hex"), latest=await db.get(key);
        if(!latest?.equals(original))throw new LilyMoneyRescanRequired("A saved record changed. Rescan before editing.");
    }
    const changed=writes.filter(w=>!w.before?.equals(w.after));
    if(!changed.length)return;
    for(const w of changed){
        checkTab(tab,w.key);
        const latest=await db.get(w.key);
        if(w.before? !latest?.equals(w.before): latest!==null)throw new LilyMoneyRescanRequired("A write target changed. Rescan before editing.");
    }
    if(tab.db!==db||tab.isSaving||!db.isOpen())throw new LilyMoneyRescanRequired("The database changed. Reopen this integration.");
    if(typeof db.batch!=="function")throw new Error("This LevelDB build does not expose atomic batches. No changes were written.");
    let failure:unknown;
    try{if(!await db.batch(changed.map(w=>({type:"put" as const,key:w.key,value:w.after})),{sync:true}))failure=new Error("LevelDB batch failed.");}
    catch(e){failure=e;}
    const actual=await Promise.all(changed.map(async w=>await db.get(w.key).catch(()=>undefined)));
    if(actual.every((value,i)=>value?.equals(changed[i]!.after))){
        tab.setLevelDBIsModified();
        return;
    }
    if(failure&&actual.every((value,i)=>changed[i]!.before?value?.equals(changed[i]!.before):value===null))throw failure;
    tab.setLevelDBIsModified();
    throw new LilyMoneyRescanRequired("Atomic write could not be verified. Do not save the world; reopen a backup or inspect the copy.");
}
/**
 *
 */
export async function applyEconomyEdit(tab:TabManagerTab,discovery:LilyMoneyDiscoveryResult,edit:EconomyEdit):Promise<void>{
    assertDisposition(edit);
    if(!knownEditVersion(discovery.adminData))throw new Error("Economy edits require the active v3.5.0 behavior pack.");
    const snapshot=discovery.editSnapshot;
    const db=tab.db;
    if(!db||!snapshot?.world)throw new Error("Rescan before editing.");
    checkTab(tab,worldKey);
    const worldBefore=await db.get(worldKey);
    if(!worldBefore||hash(worldBefore)!==snapshot.world)throw new LilyMoneyRescanRequired("World data changed. Rescan before editing.");
    const worldParsed=await parseExact(worldBefore);
    const worldRoot=compound(worldParsed.parsed);
    const ns=child(worldRoot,LILYMONEY_PACK_UUID);
    const admin=readWorldAdminData(plainNamespace(ns),discovery.packVersion);
    if(ns["lilymoney:order_recovery_required"]||ns["lilymoney:bounty_recovery_required"])throw new Error("The addon has a pending trade recovery flag. Resolve it in Minecraft before editing the economy.");
    const enabled=getLogSetting(ns);
    if(enabled!==discovery.loggingEnabled)throw new LilyMoneyRescanRequired("Logging state changed. Rescan before editing.");
    const events:LogEvent[]=[];
    const checks=new Map<string,Buffer>([[worldKey.toString("hex"),worldBefore]]);
    const writes:PlannedWrite[]=[];
    let scoreboardBefore:Buffer|null=null;
    let scoreboardParsed:Awaited<ReturnType<typeof parseExact>>|null=null;
    let scoreboardRoot:Compound|null=null;
    let balances:Map<string,number>|null=null;
    const loadWallets=async()=>{
        if(balances)return balances;
        if(!snapshot.scoreboard)throw new Error("Saved scoreboard is unavailable.");
        checkTab(tab,scoreboardKey);
        scoreboardBefore=await db.get(scoreboardKey);
        if(!scoreboardBefore||hash(scoreboardBefore)!==snapshot.scoreboard)throw new LilyMoneyRescanRequired("Saved scoreboard changed. Rescan before editing.");
        scoreboardParsed=await parseExact(scoreboardBefore);
        scoreboardRoot=compound(scoreboardParsed.parsed);
        const wallets=readSavedWallets(NBT.simplify(scoreboardParsed.parsed));
        if(!wallets)throw new Error("Saved wallet data is unavailable or ambiguous.");
        balances=new Map(wallets.map(w=>[w.identityId,w.balanceCents]));
        checks.set(scoreboardKey.toString("hex"),scoreboardBefore);
        return balances;
    };
    const setWallet=async(id:string,value:number,delta=false)=>{
        const wallet=await loadWallets();
        const previous=wallet.get(id);
        if(previous===undefined)throw new Error("A recipient has no existing saved wallet. No changes were written.");
        const next=delta?previous+value:value;
        amount(next);
        editSavedWallet(scoreboardRoot!,id,next);
        wallet.set(id,next);
        return next;
    };
    const name=(id:string,fallback?:string)=>clean(resolveLilyMoneyName(discovery.nameDatabase,id,fallback))||"Unknown";
    switch(edit.kind){
        case "balance":{
            const after=await setWallet(edit.identityId,edit.cents);
            events.push({type:"SET_MONEY",payload:["",actorName,edit.identityId,name(edit.identityId),after,after]});
            break;
        }
        case "auction":
            applyAuction(ns,admin,edit);break;
        case "order":{
            if(!completeSaved(admin.orders))throw new Error("Saved order data is incomplete.");
            const order=admin.orders.rows.find(r=>r.id===edit.id);
            if(!order)throw new Error("The order is no longer available.");
            const key=`lilymoney:order_v1:${order.id}`;
            if(edit.disposition==="destroy")delete ns[key];
            else{
                // Refund only unspent escrow. Delivered items remain claimable.
                const saved=json(ns,key);
                if(!order.escrowCents)throw new Error("This order has no money to refund. Delivered items can still be collected.");
                const after=await setWallet(order.ownerId,order.escrowCents,true);
                if(order.delivered===order.collected)delete ns[key];
                else{
                    if(!safeInt(order.revision+1))throw new Error("Order revision overflow.");
                    Object.assign(saved,{status:order.status==="expired"||admin.orderClock!==null&&order.expiresAt<=admin.orderClock?"expired":"cancelled",escrow:0,revision:order.revision+1});
                    putJson(ns,key,saved);
                }
                const owner=name(order.ownerId,order.ownerName);
                events.push({type:"ORDER_REFUND",payload:[order.ownerId,owner,order.ownerId,owner,order.id,order.itemId,order.quantity-order.delivered,order.escrowCents,after,0]});
            }
            break;
        }
        case "bounty":{
            if(!completeSaved(admin.bounties))throw new Error("Saved bounty data is incomplete.");
            const bounty=admin.bounties.rows.find(r=>r.targetId===edit.id);
            if(!bounty)throw new Error("The bounty is no longer available.");
            if(edit.disposition==="refund"){
                let remaining=bounty.totalCents;
                for(const c of bounty.contributions){
                    const after=await setWallet(c.identityId,c.amountCents,true);
                    remaining-=c.amountCents;
                    events.push({type:"BOUNTY_REFUND",payload:[c.identityId,name(c.identityId,c.name),bounty.targetId,name(bounty.targetId,bounty.targetName),c.amountCents,after,remaining]});
                }
            }
            delete ns[`lilymoney:bounty_v1:${bounty.targetId}`];
            break;
        }
        case "logging":{
            if(typeof edit.enabled!=="boolean")throw new Error("Invalid logging setting.");
            if(edit.enabled===enabled)return;
            const issue=historyWriteIssue(discovery,true);
            if(issue)throw new Error(issue);
            if(discovery.nameDatabase.errors.length)throw new Error("Name database is incomplete. Cannot safely create a full checkpoint.");
            const wallet=await loadWallets();
            const balances=[...new Set(discovery.nameDatabase.entries.map(e=>e.identityId))].map(id=>[id,wallet.get(id)??null]);
            const reason=edit.enabled?"logging_enabled":"logging_disabled";
            const marker={type:edit.enabled?"LOGGING_ENABLED":"LOGGING_DISABLED",payload:["",actorName]};
            const checkpoint={type:"FULL_BALANCE_CHECKPOINT",payload:[reason,balances.length,balances]};
            if(edit.enabled)events.push(marker,checkpoint);
            else events.push(checkpoint,marker);
            ns[loggingKey]={type:"byte",value:edit.enabled?1:0};
            break;
        }
    }
    // Validate the edited market document again before committing.
    const current=readWorldAdminData(plainNamespace(ns),discovery.packVersion);
    if(edit.kind==="auction"&&!completeSaved(current.auctions))throw new Error("Edited auction data did not validate.");
    if(edit.kind==="order"&&!["missing","saved","empty"].includes(current.orders.status))throw new Error("Edited order data did not validate.");
    if(edit.kind==="bounty"&&!["missing","saved","empty"].includes(current.bounties.status))throw new Error("Edited bounty data did not validate.");

    if(events.length&&(enabled||edit.kind==="logging")){
        const planned=await planLogAppend(tab,discovery,ns,events,edit.kind==="logging");
        writes.push(planned.write);
        for(const [key,value] of planned.dependencies)checks.set(key,value);
    }
    // Always include changed world metadata and saved wallet bytes in the same batch.
    writes.push({key:worldKey,before:worldBefore,after:NBT.writeUncompressed(worldParsed.parsed,worldParsed.type)});
    if(scoreboardParsed&&scoreboardBefore){
        const parsed=scoreboardParsed as Awaited<ReturnType<typeof parseExact>>;
        const updated=NBT.writeUncompressed(parsed.parsed,parsed.type);
        if(!readSavedWallets(NBT.simplify(parsed.parsed)))throw new Error("Edited scoreboard failed wallet validation.");
        writes.push({key:scoreboardKey,before:scoreboardBefore,after:updated});
    }
    await commit(tab,db,writes,checks);
}
