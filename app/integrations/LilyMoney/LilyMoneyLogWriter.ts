import NBT from "prismarine-nbt";
import { LILYMONEY_PACK_UUID, LILYMONEY_STORAGE_IDENTIFIER, LILYMONEY_STRUCTURE_PREFIX, type LilyMoneyDiscoveryResult, type LilyMoneyStorageSummary } from "./LilyMoneyData";
import { assembleLilyMoneyDatabase } from "./LilyMoneyDatabase";
import { decodeLilyMoneyRecords, lilyMoneyFNV1a32 } from "./LilyMoneyRecords";
import { child, compound, record, plainNamespace, putString, parseExact, hash, checkTab, LilyMoneyRescanRequired, type Compound, type Tag } from "./LilyMoneyEditNBT";

/**
 *
 */
export interface LogEvent { type: string; payload: unknown[] }
/**
 *
 */
export interface PlannedWrite { key: Buffer; before: Buffer | null; after: Buffer }
const keyOf=(s:LilyMoneyStorageSummary)=>s.source==="active"?Buffer.from(s.sourceKey,"hex"):Buffer.from(s.sourceKey);
const p=(name:string)=>`lilymoney:${name}`;
const setNumber=(ns:Compound,key:string,value:number)=>{ns[p(key)]={type:"double",value};};
const setText=(ns:Compound,key:string,value:string)=>void putString(ns,p(key),value);
const pageKey=(i:number)=>p(`page_${i}`);
const safeInt=(n:unknown):n is number=>typeof n==="number"&&Number.isSafeInteger(n);
function historyError(message:string):never {throw new Error(`Cannot safely write LilyMoney history: ${message}`);}
function pages(ns:Compound,count:number): string[] {
    const result:string[]=[];
    for(let i=0;i<count;i++){
        const v=ns[pageKey(i)]?.value;
        if(typeof v!=="string"||!v.endsWith("\n")||v.length>30000||Buffer.byteLength(v)>32767)historyError("invalid log page.");
        result.push(v);
    }
    return result;
}
function appendPages(previous:string[],firstId:number,events:readonly LogEvent[],timestamp:number):string[]{
    const result=[...previous];
    for(const [index,event] of events.entries()){
        const id=firstId+index;
        if(!safeInt(id)||id<0)historyError("record ID overflow.");
        const line=`${JSON.stringify([id,timestamp,event.type,event.payload])}\n`;
        if(line.length>30000||Buffer.byteLength(line)>30000)historyError("one record exceeds the page limit.");
        const last=result.at(-1)??"";
        if(result.length&&last.length+line.length<=30000&&Buffer.byteLength(last+line)<=30000)result[result.length-1]=last+line;
        else result.push(line);
    }
    return result;
}
function verifyShard(s:LilyMoneyStorageSummary,worldId:string):void{
    if(s.dbFormat!==1||s.recordFormat!==1||s.dbKind!=="money_history"||s.worldId!==worldId||s.recordDecodeErrors.length||s.recordDecodeWarnings.length||
       s.shardIndex===null||s.recordCount===null||s.pageCount===null||s.firstRecordId===null||s.lastRecordId===null||
       s.recordCount!==s.records.length||s.lastRecordId!==s.firstRecordId+s.recordCount-1||
       s.pageCount<0||s.pageCount>100||s.shardIndex<0||s.firstRecordId<0)historyError("a shard has invalid metadata or records.");
    if(s.source==="sealed"&&(s.sealed!==true||s.checksumValid!==true||s.recordCount===0))historyError("a sealed shard failed checksum or metadata verification.");
    if(s.source==="active"&&(s.sealed!==false||s.checksum!==null))historyError("active shard is not in an appendable state.");
    if(s.pendingJobBatchStateRaw){
        try {
            const state=JSON.parse(s.pendingJobBatchStateRaw);
            if(state.version!==1||!Array.isArray(state.players)||state.players.length)historyError("pending job rewards must be flushed in Minecraft first.");
        }catch{historyError("pending job rewards must be flushed in Minecraft first.");}
    }
}
/**
 *
 * @param sealedOnly
 */
export function historyWriteIssue(discovery:LilyMoneyDiscoveryResult, sealedOnly=false):string|null {
    try {
        if(!discovery.editSnapshot?.storages||!discovery.worldId||discovery.errors.length)historyError("rescan a readable world with a valid world ID.");
        if(discovery.recoveryPropertyCount)historyError("world has unresolved log recovery properties.");
        const d=assembleLilyMoneyDatabase(discovery);
        if(d.errors.length||d.duplicateRecordIds.length)historyError("the saved history is inconsistent.");
        const sealed=discovery.sealedStorages.slice().sort((a,b)=>(a.shardIndex??-1)-(b.shardIndex??-1));
        const active=discovery.activeStorages.filter(s=>s.isExpectedActiveShard&&!s.sealed);
        if(discovery.activeStorages.some(s=>!s.sealed&&!s.isExpectedActiveShard))historyError("an unexpected unsealed log entity exists.");
        if(discovery.activeOpen===true){
            if(sealedOnly)historyError("logging switches require the last player to leave and the active shard to seal.");
            if(active.length!==1)historyError("expected active shard is missing or ambiguous.");
        }else if(active.length||discovery.activeShardIndex!==null)historyError("closed-shard metadata is inconsistent.");
        if(discovery.activeOpen===null&&sealed.length)historyError("active-shard state is unavailable.");
        let index=0, next=0;
        for(const s of [...sealed,...(discovery.activeOpen===true?active:[])]){
            verifyShard(s,discovery.worldId);
            if(s.shardIndex!==index++||s.firstRecordId!==next)historyError("history does not start at zero or has a gap.");
            if(s.source==="sealed"&&s.sourceKey!==LILYMONEY_STRUCTURE_PREFIX+String(s.shardIndex).padStart(8,"0"))historyError("sealed structure key does not match its shard index.");
            next=s.lastRecordId!+1;
        }
        const last=sealed.at(-1);
        if(last?discovery.lastSealedRecordId!==last.lastRecordId:discovery.lastSealedRecordId!==null&&discovery.lastSealedRecordId!==-1)historyError("last-sealed record pointer does not match history.");
        if(discovery.activeOpen!==true&&!last)historyError("no previously sealed log structure exists to use as an offline shard template.");
        return null;
    } catch(e){return e instanceof Error?e.message:String(e);}
}
function checkPageSize(ns:Compound):void{
    // Stay below the logger's 256 KiB rotation threshold, with overhead margin.
    const raw=JSON.stringify(plainNamespace(ns));
    if(Buffer.byteLength(raw)>240*1024)historyError("the active shard is nearly full; let Minecraft seal it before editing.");
}
function validateWrittenShard(ns:Compound,source:"active"|"sealed",key:Buffer,index:number,expected:number):void{
    const decoded=decodeLilyMoneyRecords(plainNamespace(ns),{source,sourceKey:source==="active"?key.toString("hex"):key.toString(),shardIndex:index});
    if(decoded.errors.length||decoded.warnings.length||decoded.recordCountDecoded!==expected||(source==="sealed"&&decoded.checksumValid!==true))
        {historyError("generated history failed validation.");}
}
function entityCompound(root:Compound,source:"active"|"sealed"):Compound {
    if(source==="active")return root;
    const structure=child(root,"structure");
    const list=record(structure.entities?.value);
    if(structure.entities?.type!=="list"||list.type!=="compound"||!Array.isArray(list.value))historyError("unrecognized saved structure entity list.");
    const entries=list.value as Compound[];
    const matching=entries.filter(e=>e.identifier?.value===LILYMONEY_STORAGE_IDENTIFIER);
    if(matching.length!==1)historyError("the sealed template must contain exactly one money-storage entity.");
    // The original structure remains unchanged. Do not copy any nearby mobs.
    structure.entities={type:"list",value:{type:"compound",value:[matching[0]!]}};
    // The addon's structure capture explicitly excludes blocks.
    const blockIndices=structure.block_indices;
    if(!blockIndices)historyError("the sealed template lacks block indices.");
    const simplified=NBT.simplify(blockIndices as never);
    if(!Array.isArray(simplified)||simplified.length!==2||!simplified.every(layer=>Array.isArray(layer)&&layer.every(n=>n===-1)))historyError("the sealed template contains block data.");
    return matching[0]!;
}
/**
 *
 * @param sealedOnly
 */
export async function planLogAppend(tab:TabManagerTab, discovery:LilyMoneyDiscoveryResult, worldNS:Compound, events:readonly LogEvent[],sealedOnly=false):Promise<{write:PlannedWrite; dependencies:Map<string,Buffer>}>{
    if(!events.length)throw new Error("No records to append.");
    const issue=historyWriteIssue(discovery,sealedOnly);if(issue)throw new Error(issue);
    const db=tab.db!;
    const dependencies=new Map<string,Buffer>();
    // Verify the exact bytes for all known shards before constructing a revision.
    for(const s of [...discovery.sealedStorages,...discovery.activeStorages]){
        const key=keyOf(s);
        checkTab(tab,key);
        const current=await db.get(key);
        if(!current||hash(current)!==discovery.editSnapshot!.storages!.get(s.sourceKey))throw new LilyMoneyRescanRequired("A log shard changed. Rescan before editing.");
        dependencies.set(key.toString("hex"),current);
    }
    const prefix=Buffer.from(LILYMONEY_STRUCTURE_PREFIX);
    const end=Buffer.from(prefix);end[end.length-1]=end[end.length-1]!+1;
    const actualKeys:string[]=[];
    for await(const [key] of db.getIterator({keys:true,keyAsBuffer:true,values:false,gte:prefix,lt:end})){
        if(key.subarray(0,prefix.length).equals(prefix))actualKeys.push(key.toString());
    }
    const expectedKeys=discovery.sealedStorages.map(s=>s.sourceKey).sort();
    if(JSON.stringify(actualKeys.sort())!==JSON.stringify(expectedKeys))throw new LilyMoneyRescanRequired("Saved history keys changed. Rescan before editing.");
    const active=discovery.activeOpen===true;
    const source=active?discovery.activeStorages.find(s=>s.isExpectedActiveShard&&!s.sealed)!:discovery.sealedStorages.slice().sort((a,b)=>a.shardIndex!-b.shardIndex!).at(-1)!;
    const sourceKey=keyOf(source);
    const sourceBytes=dependencies.get(sourceKey.toString("hex"))!;
    checkTab(tab,sourceKey);
    const parsed=await parseExact(sourceBytes);
    const root=compound(parsed.parsed);
    const entity=entityCompound(root,active?"active":"sealed");
    if(entity.identifier?.value!==LILYMONEY_STORAGE_IDENTIFIER)historyError("wrong storage entity type.");
    const dp=child(entity,"DynamicProperties");
    const ns=child(dp,LILYMONEY_PACK_UUID);
    const timestamp=Math.max(Date.now(),source.lastTime??0,source.records.at(-1)?.timestamp??0);
    const first=source.lastRecordId!+1;
    const index=active?source.shardIndex!:source.shardIndex!+1;
    if(!safeInt(first)||!safeInt(index))historyError("history sequence overflow.");
    const newPages=appendPages(active?pages(ns,source.pageCount!):[],first,events,timestamp);
    const count=(active?source.recordCount!:0)+events.length;
    const newKey=active?sourceKey:Buffer.from(LILYMONEY_STRUCTURE_PREFIX+String(index).padStart(8,"0"));
    if(!active){
        if(await db.get(newKey))throw new LilyMoneyRescanRequired("Next history shard already exists. Rescan.");
        for(const key of Object.keys(ns))if(/^lilymoney:page_\d+$/.test(key))delete ns[key];
        delete ns[p("job_batch_state_v1")];
        // New shard inherits only the existing logging pack's namespace, not properties of other addons.
        entity.DynamicProperties={type:"compound",value:{[LILYMONEY_PACK_UUID]:{type:"compound",value:ns}}};
        setNumber(ns,"shard_index",index);
        setNumber(ns,"first_record_id",first);
        setText(ns,"created_at",String(timestamp));
        setText(ns,"sealed_at",String(timestamp));
        setText(ns,"first_time",String(timestamp));
        ns[p("sealed")]={type:"byte",value:1};
        setText(ns,"checksum_fnv1a32",lilyMoneyFNV1a32(newPages));
        // The addon advances the world pointer after creating each sealed structure.
        worldNS[p("moneylog_last_sealed_record_v1")]={type:"double",value:first+events.length-1};
        worldNS[p("moneylog_active_open_v1")]={type:"byte",value:0};
        delete worldNS[p("moneylog_active_shard_v1")];
    }else if(source.recordCount===0)setText(ns,"first_time",String(timestamp));
    for(const [i,page] of newPages.entries())setText(ns,`page_${i}`,page);
    setNumber(ns,"page_count",newPages.length);
    setNumber(ns,"record_count",count);
    setNumber(ns,"last_record_id",first+events.length-1);
    setText(ns,"last_time",String(timestamp));
    checkPageSize(ns);
    validateWrittenShard(ns,active?"active":"sealed",newKey,index,count);
    const updated=NBT.writeUncompressed(parsed.parsed,parsed.type);
    return {write:{key:newKey,before:active?sourceBytes:null,after:updated},dependencies};
}
