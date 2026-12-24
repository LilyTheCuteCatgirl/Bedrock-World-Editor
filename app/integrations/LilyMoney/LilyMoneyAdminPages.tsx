import type { JSX } from "preact";
import _React, { useEffect, useMemo, useState } from "preact/compat";
import { formatLilyMoneyCents } from "./LilyMoneyAnalysis";
import { resolveLilyMoneyName, type LilyMoneyNameDatabase } from "./LilyMoneyNames";
import type { WorldAdminData, SavedCollection, SavedAuction, SavedOrder, SavedBounty, ShopOffer, JobDefinition, PlayerAdminData } from "./LilyMoneyAdminData";
import { serverSettingRows, playerSettingRows, settingText, type SettingRow } from "./LilyMoneyAdminSettings";
import { canEditJobs, canEditShop, knownEditVersion, MAX_CENTS, settingSpec, type EditHandler } from "./LilyMoneyEditTypes";
import LilyMoneyEditPanel, { settingField, type EditForm } from "./LilyMoneyEditPanel";
import "./LilyMoneyAdminPages.css";

export type AdminPageId = "auctions" | "orders" | "bounties" | "shop" | "jobConfig" | "settings";
interface AdminProps {
    admin: WorldAdminData;
    names: LilyMoneyNameDatabase;
    selectedIdentityId: string;
    loggingEnabled: boolean | null;
    onEdit?: EditHandler | undefined;
    editDisabled?: boolean | undefined;
}
type Cell = JSX.Element | string | number | null;
interface Column<T> {
    label: string;
    cell: (row: T) => Cell;
    align?: "left" | "right";
    tone?: (row: T) => "gain" | "loss" | "neutral";
}
interface TableProps<T> {
    rows: readonly T[];
    columns: readonly Column<T>[];
    keyFor: (row: T) => string;
    searchText: (row: T) => string;
    placeholder: string;
    empty: string;
    filterLabel?: string;
    filters?: readonly { value: string; label: string }[];
    filterRow?: (row: T, filter: string) => boolean;
    minWidth?: number;
}
const PAGE_SIZE = 30;
const money = formatLilyMoneyCents;
const number = (value: number): string => value.toLocaleString();
const clean = (value: string): string => value.replace(/§[0-9a-z]/gi, "").trim();
const nice = (id: string): string => id.replace(/^minecraft:/, "").replaceAll("_", " ").replace(/\b\w/g, c => c.toUpperCase());
const itemName = (id: string, template?: Record<string, unknown> | null): string =>
    typeof template?.nameTag === "string" && clean(template.nameTag) ? clean(template.nameTag) : nice(id);

function Heading(props: { title: string; detail: string }): JSX.Element {
    return <div class="lilymoney-admin-heading"><h2>{props.title}</h2><p>{props.detail}</p></div>;
}
function Notice(props: { children: JSX.Element | string; warning?: boolean }): JSX.Element {
    return <div class={`lilymoney-admin-notice${props.warning ? " warning" : ""}`}>{props.children}</div>;
}
function Summary(props: { items: readonly { label: string; value: string; detail?: string }[] }): JSX.Element {
    return <div class="lilymoney-admin-summary">{props.items.map(item => <section key={item.label}>
        <span>{item.label}</span><strong>{item.value}</strong>{item.detail ? <small>{item.detail}</small> : null}
    </section>)}</div>;
}
function SourceStatus<T>(props: { source: SavedCollection<T>; missing: string }): JSX.Element {
    const { source } = props;
    return <div class="lilymoney-admin-source">
        <small>Saved source: {source.source}</small>
        {source.status === "missing" ? <Notice>{props.missing}</Notice> : null}
        {source.status === "partial" || source.status === "unavailable" ?
            <Notice warning><div>
                {source.status === "partial" ? "Some saved records could not be decoded. Only readable records are shown; totals may be incomplete." : "This saved data could not be read. An empty table does not mean there are no records."}
                <details><summary>{number(source.issues.length)} issue(s)</summary>
                    <ul>{source.issues.slice(0, 100).map((issue, i) => <li key={i}>{issue}</li>)}</ul>
                    {source.issues.length > 100 ? <p>Additional issues omitted from this view.</p> : null}
                </details>
            </div></Notice> : null}
    </div>;
}
function SearchableTable<T>(props: TableProps<T>): JSX.Element {
    const [query, setQuery] = useState("");
    const [filter, setFilter] = useState("all");
    const [page, setPage] = useState(0);
    const effectiveFilter = filter === "all" || props.filters?.some(f => f.value === filter) ? filter : "all";
    useEffect(() => { if (effectiveFilter !== filter) setFilter(effectiveFilter); }, [effectiveFilter, filter]);
    const rows = useMemo(() => {
        const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
        return props.rows.filter(row => {
            if (effectiveFilter !== "all" && props.filterRow && !props.filterRow(row, effectiveFilter)) return false;
            const haystack = words.length ? props.searchText(row).toLocaleLowerCase() : "";
            return words.every(word => haystack.includes(word));
        });
    }, [props.rows, props.filterRow, props.searchText, query, effectiveFilter]);
    const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    const safePage = Math.min(page, pages - 1);
    useEffect(() => { if (safePage !== page) setPage(safePage); }, [safePage, page]);
    const visible = rows.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
    return (
        <div class="lilymoney-admin-list">
            <div class="lilymoney-admin-panel lilymoney-admin-controls">
                <input
                    aria-label={props.placeholder}
                    class="search-text-input lilymoney-input"
                    type="search"
                    value={query}
                    placeholder={props.placeholder}
                    onInput={e => { setQuery(e.currentTarget.value); setPage(0); }}
                />
                {props.filters?.length ?
                    <select aria-label={props.filterLabel ?? "Filter"} class="search-mode-dropdown lilymoney-select" value={effectiveFilter}
                        onChange={e => { setFilter(e.currentTarget.value); setPage(0); }}>
                        <option value="all">{props.filterLabel ?? "All"}</option>
                        {props.filters.map(f => <option value={f.value} key={f.value}>{f.label}</option>)}
                    </select>
                : null}
                {query || effectiveFilter !== "all" ?
                    <button class="lilymoney-mc-button lilymoney-admin-list-button" type="button" onClick={() => {
                        setQuery(""); setFilter("all"); setPage(0);
                    }}>Reset filters</button>
                : null}
                <span class="lilymoney-admin-result-count">{number(rows.length)} result{rows.length === 1 ? "" : "s"}</span>
            </div>
            {visible.length ?
                <div class="lilymoney-admin-panel lilymoney-admin-table-scroll">
                    <table class="lilymoney-admin-table" style={{ minWidth: `${props.minWidth ?? 600}px` }}>
                        <thead>
                            <tr>{props.columns.map((column, i) => <th key={i} scope="col" style={{ textAlign: column.align ?? "left" }}>{column.label}</th>)}</tr>
                        </thead>
                        <tbody>
                            {visible.map(row => (
                                <tr key={props.keyFor(row)}>
                                    {props.columns.map((column, i) => (
                                        <td key={i} class={column.tone ? `lilymoney-admin-price-${column.tone(row)}` : ""}
                                            style={{ textAlign: column.align ?? "left", ...(column.align === "right" ? { whiteSpace: "nowrap" } : {}) }}>
                                            {column.cell(row)}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            : <div class="lilymoney-admin-panel lilymoney-admin-empty">
                <strong>{props.rows.length ? "No matching records" : props.empty}</strong>
                {props.rows.length ? <div>Try clearing the search or changing the filter.</div> : null}
            </div>}
            {pages > 1 ?
                <div class="lilymoney-admin-pagination">
                    <button type="button" class="lilymoney-mc-button lilymoney-admin-list-button" disabled={safePage === 0} onClick={() => setPage(Math.max(0, safePage - 1))}>Previous</button>
                    <span>Page {number(safePage + 1)} of {number(pages)}</span>
                    <button type="button" class="lilymoney-mc-button lilymoney-admin-list-button" disabled={safePage >= pages - 1} onClick={() => setPage(Math.min(pages - 1, safePage + 1))}>Next</button>
                </div>
            : null}
        </div>
    );
}
function Person(props: { identityId: string; savedName: string; names: LilyMoneyNameDatabase }): JSX.Element {
    const display = resolveLilyMoneyName(props.names, props.identityId, props.savedName);
    return (
        <div class="lilymoney-admin-cell">
            <strong>{display}</strong>
        </div>
    );
}
function Item(props: { itemId: string; template?: Record<string, unknown> | null; showIdentifier?: boolean }): JSX.Element {
    const plainName = nice(props.itemId.replace(/^[^:]+:/, ""));
    const title = props.showIdentifier === false && !(typeof props.template?.nameTag === "string" && clean(props.template.nameTag))
        ? plainName : itemName(props.itemId, props.template);
    return <div class="lilymoney-admin-cell"><strong>{title}</strong>
        {props.template ? <details><summary>Item details</summary>
            {Array.isArray(props.template.lore) && props.template.lore.length ? <div>{props.template.lore.map((v, i) => <div key={i}>{clean(String(v))}</div>)}</div> : null}
            {Array.isArray(props.template.enchantments) && props.template.enchantments.length ? <div>{props.template.enchantments.map((v, i) => {
                const e = v as { id?: unknown; level?: unknown };
                return <div key={i}>{nice(String(e?.id ?? "Unknown enchantment"))} {String(e?.level ?? "")}</div>;
            })}</div> : null}
            <pre class="lilymoney-admin-template">{JSON.stringify(props.template, null, 2)}</pre>
        </details> : null}
    </div>;
}
function stateLabel(status: string): JSX.Element {
    return <span class={`lilymoney-admin-status ${status === "active" ? "active" : status === "completed" ? "completed" : status === "due" || status === "expired" ? "expired" : ""}`}>
        {status === "due" ? "Expiry due" : status[0]!.toUpperCase() + status.slice(1)}
    </span>;
}
function runtime(ticks: number): string {
    const minutes = Math.max(0, Math.ceil(ticks / 1200));
    const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60);
    return days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}
function due(status: string, expiresAt: number, clock: number | null): string {
    return status === "active" && clock !== null && clock >= expiresAt ? "due" : status;
}
function remaining(deadline: number, clock: number | null): string {
    return clock === null ? "Clock unavailable" : deadline <= clock ? "Deadline reached" : runtime(deadline - clock);
}
function scope(props: AdminProps): string {
    return props.selectedIdentityId === "all" ? "All Players" : resolveLilyMoneyName(props.names, props.selectedIdentityId);
}
function nameSearch(props: AdminProps, id: string, name: string): string {
    return id + " " + name + " " + resolveLilyMoneyName(props.names, id, name);
}
function isComplete<T>(source: SavedCollection<T>): boolean {
    return source.status === "saved" || source.status === "empty";
}
function sumMoney<T>(rows: readonly T[], get: (row: T) => number): string {
    const total = rows.reduce((sum, row) => sum + get(row), 0);
    return Number.isSafeInteger(total) ? money(total) : "Too large to total exactly";
}

function AuctionsPage(props: AdminProps): JSX.Element {
    const { auctions, auctionClock } = props.admin;
    const rows = useMemo(() => auctions.rows.filter(a => props.selectedIdentityId === "all" || a.sellerId === props.selectedIdentityId)
        .sort((a, b) => b.createdAt - a.createdAt), [auctions, props.selectedIdentityId]);
    const active = rows.filter(a => due(a.status, a.expiresAt, auctionClock) === "active");
    return <div class="lilymoney-admin-page">
        <Heading title="Auction House" detail={`Saved listings for ${scope(props)}. Prices are for the entire listed stack; expiry uses saved world-runtime ticks.`} />
        <SourceStatus source={auctions} missing="No auction database has been saved. Older or newly initialized worlds may have no listings." />
        <Summary items={[
            {label:"Readable listings",value:number(rows.length)},
            {label:auctionClock === null ? "Stored active listings" : "Active listings",value:number(active.length)},
            {label:"Active asking price total",value:isComplete(auctions) ? sumMoney(active, a => a.priceCents) : "Unavailable"},
        ]} />
        {auctionClock === null ? <Notice warning>Auction clock could not be read. Status shows the saved value, not inferred expiration.</Notice> : null}
        <SearchableTable<SavedAuction> minWidth={900} rows={rows} keyFor={a => a.id} searchText={a => `${a.id} ${a.itemId} ${itemName(a.itemId,a.template)} ${nameSearch(props,a.sellerId,a.sellerName)}`}
            placeholder="Search item, seller or listing ID" filterLabel="All statuses" filters={[{value:"active",label:"Active"},{value:"due",label:"Expiry due"},{value:"expired",label:"Expired"}]}
            filterRow={(a, f) => due(a.status,a.expiresAt,auctionClock) === f} empty="No readable saved auctions for this selection."
            columns={[
                {label:"Listing",cell:a => <code>#{a.id}</code>},
                {label:"Item",cell:a => <Item itemId={a.itemId} template={a.template} />},
                {label:"Seller",cell:a => <Person identityId={a.sellerId} savedName={a.sellerName} names={props.names} />},
                {label:"Quantity",align:"right",cell:a => number(a.amount)}, {label:"Stack price",align:"right",cell:a => <strong>{money(a.priceCents)}</strong>},
                {label:"Status",cell:a => stateLabel(due(a.status,a.expiresAt,auctionClock))},
                {label:"Saved time remaining",cell:a => <div class="lilymoney-admin-cell">{remaining(a.status === "expired" ? a.collectUntil : a.expiresAt,auctionClock)}
                    <small>{a.status === "expired" ? "Collection window" : "Listing window"}</small></div>},
            ]} />
        <Notice>Read-only snapshot. Expired listings, including retained special items, remain visible until the addon removes them.</Notice>
    </div>;
}
function OrdersPage(props: AdminProps): JSX.Element {
    const {orders,orderClock} = props.admin;
    const rows = useMemo(() => orders.rows.filter(o => props.selectedIdentityId === "all" || o.ownerId === props.selectedIdentityId)
        .sort((a,b) => b.createdAt-a.createdAt),[orders,props.selectedIdentityId]);
    return <div class="lilymoney-admin-page">
        <Heading title="Orders" detail={`Saved orders for ${scope(props)}. Delivered items, uncollected items and reserved money are shown separately.`} />
        <SourceStatus source={orders} missing="No saved order records." />
        <Summary items={[
            {label:"Readable orders",value:number(rows.length)},
            {label:"Awaiting collection",value:number(rows.reduce((sum,o)=>sum+o.delivered-o.collected,0)),detail:"Delivered items not yet collected"},
            {label:"Reserved funds",value:isComplete(orders)?sumMoney(rows,o=>o.escrowCents):"Unavailable"},
        ]} />
        {orderClock === null ? <Notice warning>Order clock unavailable. Saved statuses are shown without estimating expiry.</Notice> : null}
        <SearchableTable<SavedOrder> minWidth={900} rows={rows} keyFor={o=>o.id} searchText={o=>`${o.id} ${o.itemId} ${nice(o.itemId)} ${nameSearch(props,o.ownerId,o.ownerName)}`}
            placeholder="Search order, item or owner" filterLabel="All statuses"
            filters={["active","due","completed","cancelled","expired"].map(value=>({value,label:value==="due"?"Expiry due":nice(value)}))}
            filterRow={(o,f)=>due(o.status,o.expiresAt,orderClock)===f} empty="No readable saved orders for this selection."
            columns={[
                {label:"Order",cell:o=><code>#{o.id}</code>},
                {label:"Item",cell:o=><Item itemId={o.itemId} />},
                {label:"Owner",cell:o=><Person identityId={o.ownerId} savedName={o.ownerName} names={props.names}/>},
                {label:"Delivered / requested",cell:o=><div class="lilymoney-admin-cell"><strong>{number(o.delivered)} / {number(o.quantity)}</strong>
                    <progress max={o.quantity} value={o.delivered} aria-label="Order fulfillment" /></div>},
                {label:"Collected",cell:o=><div class="lilymoney-admin-cell">{number(o.collected)}<small>{number(o.delivered-o.collected)} awaiting collection</small></div>},
                {label:"Price / item",align:"right",cell:o=> <strong>{money(o.priceCents)}</strong>},
                {label:"Escrow",align:"right",cell:o=> <strong>{money(o.escrowCents)}</strong>},
                {label:"Status",cell:o=><div class="lilymoney-admin-cell">{stateLabel(due(o.status,o.expiresAt,orderClock))}
                    {o.status==="active"?<small>{remaining(o.expiresAt,orderClock)}</small>:null}</div>},
            ]} />
        <Notice>Read-only snapshot. Completed, cancelled or expired records can still hold delivered items awaiting collection or refundable escrow; they are not discarded here.</Notice>
    </div>;
}
function BountiesPage(props: AdminProps): JSX.Element {
    const bounties=props.admin.bounties;
    const rows=useMemo(()=>bounties.rows.filter(b=>props.selectedIdentityId==="all"||b.targetId===props.selectedIdentityId||b.contributions.some(c=>c.identityId===props.selectedIdentityId))
        .sort((a,b)=>b.totalCents-a.totalCents),[bounties,props.selectedIdentityId]);
    return <div class="lilymoney-admin-page">
        <Heading title="Bounties" detail={`Saved bounties for ${scope(props)}. Player selection shows bounties on that player and bounties they contributed to.`} />
        <SourceStatus source={bounties} missing="No saved bounty records." />
        <Summary items={[{label:"Matching bounties",value:number(rows.length)},{label:"Total matching escrow",value:isComplete(bounties)?sumMoney(rows,b=>b.totalCents):"Unavailable"},
            ...(props.selectedIdentityId==="all"?[]:[{label:"Selected player's contributions",value:isComplete(bounties)?sumMoney(rows,b=>b.contributions.filter(c=>c.identityId===props.selectedIdentityId).reduce((s,c)=>s+c.amountCents,0)):"Unavailable"}])]} />
        <SearchableTable<SavedBounty> minWidth={750} rows={rows} keyFor={b=>b.targetId} placeholder="Search target or contributor" empty="No readable saved bounties for this selection."
            searchText={b=>nameSearch(props,b.targetId,b.targetName)+" "+b.contributions.map(c=>nameSearch(props,c.identityId,c.name)).join(" ")}
            columns={[
                {label:"Target",cell:b=><Person identityId={b.targetId} savedName={b.targetName} names={props.names}/>},
                {label:"Contributors",cell:b=><div class="lilymoney-admin-cell">
                    <small>{number(b.contributions.length)} contribution{b.contributions.length === 1 ? "" : "s"}</small>
                    <ul class="lilymoney-admin-contributions">
                        {b.contributions.map(c=><li key={c.identityId}><Person identityId={c.identityId} savedName={c.name} names={props.names}/><strong>{money(c.amountCents)}</strong></li>)}
                    </ul>
                </div>},
                {label:"Reserved bounty",align:"right",cell:b=><strong>{money(b.totalCents)}</strong>},
            ]}/>
    </div>;
}
const priceSpec = {type:"money",min:0,max:MAX_CENTS} as const;
const rewardSpec = {type:"money",min:1,max:MAX_CENTS} as const;
const boolSpec = {type:"boolean"} as const;
function useConfigEditor(props: Pick<AdminProps,"admin"|"onEdit"|"editDisabled">) {
    const [active,setActive]=useState<{form:EditForm; admin:WorldAdminData; serial:number}|null>(null);
    const open=(form:EditForm)=>setActive(prev=>({form,admin:props.admin,serial:(prev?.serial??0)+1}));
    const panel=active&&active.admin===props.admin&&props.onEdit?<LilyMoneyEditPanel key={active.serial} form={active.form} onEdit={props.onEdit} disabled={props.editDisabled===true} onClose={()=>setActive(null)}/>:null;
    return {open,panel};
}
function shopForm(row: ShopOffer): EditForm {
    return {title:"Edit "+itemName(row.itemId,row.template),detail:clean(row.category)||row.category,fields:[
        settingField("buy","Buy price",row.buyCents,priceSpec),settingField("allowBuy","Allow buying",row.allowBuy,boolSpec),
        settingField("sell","Sell price",row.sellCents,priceSpec),settingField("allowSell","Allow selling",row.allowSell,boolSpec),
    ],build:v=>({kind:"shop",key:row.key,buy:Number(v.buy),sell:Number(v.sell),allowBuy:v.allowBuy===true,allowSell:v.allowSell===true})};
}
function jobForm(job: JobDefinition): EditForm {
    return {title:"Edit "+clean(job.name),fields:[
        {key:"name",label:"Job name",value:job.name},{key:"description",label:"Description",value:job.description,multiline:true},
        settingField("enabled","Enabled",job.enabled,boolSpec),settingField("allowPlacedBreak","Reward placed-block breaks",job.allowPlacedBreak,boolSpec),
    ],build:v=>({kind:"job",id:job.id,name:String(v.name),description:String(v.description),enabled:v.enabled===true,allowPlacedBreak:v.allowPlacedBreak===true})};
}
function ruleForm(job: JobDefinition,rule?:JobDefinition["rules"][number]): EditForm {
    const actionSpec = {type:"choice",choices:["Break","Place","Kill"]} as const;
    return {title:(rule?"Edit reward · ":"Add reward · ")+clean(job.name),fields:[
        {...settingField("action","Action",rule?.action??"Break",actionSpec),readOnly:!!rule},
        {key:"itemId",label:"Item or entity ID (namespace:name)",value:rule?.itemId??"minecraft:",readOnly:!!rule},
        settingField("reward","Reward per action",rule?.rewardCents??100,rewardSpec),
    ],build:v=>({kind:"rule",id:job.id,action:String(v.action) as "Break"|"Place"|"Kill",itemId:String(v.itemId).trim(),reward:Number(v.reward),create:!rule}),
    ...(rule?{remove:{kind:"rule" as const,id:job.id,action:rule.action,itemId:rule.itemId,reward:null,create:false}}:{})};
}
function editNotice(props:AdminProps, supported:boolean): JSX.Element|null {
    if (!props.onEdit) return <Notice>Editing requires a world opened in Copy until save mode and a readable saved LilyMoney namespace.</Notice>;
    if (!supported) return <Notice>Editing is unavailable for reference, incomplete or unsupported saved formats. Save the configuration in the supported addon first.</Notice>;
    return null;
}
function ShopPage(props: AdminProps): JSX.Element {
    const editor=useConfigEditor(props);
    const editable=canEditShop(props.admin)&&!!props.onEdit;
    const saved=props.admin.shop;
    const [preview,setPreview]=useState(props.admin.packVersion?.version==="3.5.0" && props.admin.packVersion.source!=="local manifest");
    const reference=preview && saved.status==="missing";
    const shop=reference?props.admin.referenceShop:saved;
    const categories=useMemo(()=>[...new Set(shop.rows.map(r=>r.category))].map(value=>({value,label:clean(value)||value})),[shop]);
    return <div class="lilymoney-admin-page">
        <Heading title="Server Shop" detail="Current saved shop catalog, with per-item buy and sell prices. This catalog is world-wide." />
        <SourceStatus source={saved} missing="No catalog is saved yet. The addon may use its bundled default catalog."/>
        {saved.status==="missing"?<label class="lilymoney-admin-reference"><input type="checkbox" checked={preview} onChange={e=>setPreview(e.currentTarget.checked)}/> View v3.5.0 bundled catalog (reference)</label>:null}
        {reference?<Notice warning>Reference catalog only — these are the v3.5.0 bundled prices, not prices read from this world. The addon can filter unavailable item types at runtime.</Notice>:null}
        <Summary items={[{label:reference?"Reference offers":"Readable offers",value:number(shop.rows.length)},{label:"Categories",value:number(categories.length)},{label:"Sell-enabled offers",value:number(shop.rows.filter(r=>r.allowSell).length)}]}/>
        {editNotice(props,canEditShop(props.admin))}
        {editor.panel}
        <SearchableTable<ShopOffer> minWidth={760} rows={shop.rows} keyFor={r=>r.key} placeholder="Search item or category" empty="No readable saved shop offers."
            searchText={r=>`${clean(r.category)} ${r.itemId} ${itemName(r.itemId,r.template)}`}
            filterLabel="All categories" filters={categories} filterRow={(r,f)=>r.category===f}
            columns={[
                {label:"Category",cell:r=>clean(r.category)||r.category},
                {label:"Item",cell:r=><Item itemId={r.itemId} template={r.template} showIdentifier={false}/>},
                {label:"Type",cell:r=>r.template?"Custom / exact item":"Standard item"},
                {label:"Buy / item",align:"right",tone:r=>r.allowBuy?"loss":"neutral",cell:r=>r.allowBuy?<strong>{money(r.buyCents)}</strong>:<span class="lilymoney-admin-muted">Disabled · {money(r.buyCents)}</span>},
                {label:"Sell / item",align:"right",tone:r=>r.allowSell?"gain":"neutral",cell:r=>r.allowSell?<strong>{money(r.sellCents)}</strong>:<span class="lilymoney-admin-muted">Disabled · {money(r.sellCents)}</span>},
                ...(editable?[{label:"Edit",cell:(r:ShopOffer)=><button type="button" class="lilymoney-mc-button" disabled={props.editDisabled===true} onClick={()=>editor.open(shopForm(r))}>Edit</button>}]:[]),
            ]}/>
        <Notice>{reference?"These reference prices are not saved to the world.":"Prices are the configured values, not transaction averages. Apply changes to the world copy, then use BWE Save."}</Notice>
    </div>;
}
type JobRule = JobDefinition["rules"][number] & { jobId: string; jobName: string };
function JobConfigPage(props: AdminProps): JSX.Element {
    const editor=useConfigEditor(props);
    const editable=canEditJobs(props.admin)&&!!props.onEdit;
    const saved=props.admin.jobs;
    const [preview,setPreview]=useState(props.admin.packVersion?.version==="3.5.0" && props.admin.packVersion.source!=="local manifest");
    const reference=preview && saved.status==="missing";
    const jobs=reference?props.admin.referenceJobs:saved;
    const [jobFilter,setJobFilter]=useState("all");
    const effectiveJobFilter=jobFilter==="all"||jobs.rows.some(j=>j.id===jobFilter)?jobFilter:"all";
    useEffect(()=>{if(effectiveJobFilter!==jobFilter)setJobFilter(effectiveJobFilter);},[effectiveJobFilter,jobFilter]);
    const player=props.admin.players.get(props.selectedIdentityId);
    const rules=useMemo(()=>jobs.rows.filter(j=>effectiveJobFilter==="all"||j.id===effectiveJobFilter).flatMap(j=>j.rules.map(r=>({...r,jobId:j.id,jobName:j.name}))),[jobs,effectiveJobFilter]);
    const selectedJob = player?.tags === null || !player ? "Unavailable" : player.jobIds.length ? player.jobIds.map(id=>jobs.rows.find(j=>j.id===id)?.name??id).join(", ") : "No assigned job";
    return <div class="lilymoney-admin-page">
        <Heading title="Job Configuration" detail="Saved job definitions and configured rewards. Historical job earnings remain in the Jobs page." />
        <SourceStatus source={saved} missing="No job definitions are saved yet. The addon may use bundled defaults." />
        {saved.status==="missing"?<label class="lilymoney-admin-reference"><input type="checkbox" checked={preview} onChange={e=>{setPreview(e.currentTarget.checked);setJobFilter("all");}}/> View v3.5.0 bundled jobs (reference)</label>:null}
        {reference?<Notice warning>Reference jobs only — these definitions come from the v3.5.0 addon, not a saved world document.</Notice>:null}
        <Summary items={[{label:reference?"Reference jobs":"Readable jobs",value:number(jobs.rows.length)},{label:"Enabled jobs",value:number(jobs.rows.filter(j=>j.enabled).length)},
            {label:"Configured reward rules",value:number(jobs.rows.reduce((sum,j)=>sum+j.rules.length,0))},
            ...(props.selectedIdentityId==="all"?[]:[{label:`${scope(props)}'s assigned job`,value:selectedJob}])]} />
        {editNotice(props,canEditJobs(props.admin))}
        {editor.panel}
        <SearchableTable<JobDefinition> rows={jobs.rows} keyFor={j=>j.id} placeholder="Search job definitions" empty="No readable saved jobs." searchText={j=>`${j.name} ${j.id} ${j.description}`}
            columns={[
                {label:"Job",cell:j=><div class="lilymoney-admin-cell"><strong>{clean(j.name)}</strong><small>{j.id}{player?.jobIds.includes(j.id)?" · Assigned":""}</small></div>},
                {label:"Description",cell:j=>clean(j.description)||"—"},
                {label:"Enabled",cell:j=>j.enabled?"Yes":"No"},
                {label:"Reward placed-block breaks",cell:j=>j.allowPlacedBreak?"Allowed":"Disallowed"},
                {label:"Reward rules",cell:j=><button class="lilymoney-mc-button" type="button" onClick={()=>setJobFilter(j.id)}>{number(j.rules.length)} · View rewards</button>},
                ...(editable?[{label:"Edit",cell:(j:JobDefinition)=><div class="lilymoney-edit-actions"><button type="button" class="lilymoney-mc-button" disabled={props.editDisabled===true} onClick={()=>editor.open(jobForm(j))}>Edit job</button><button type="button" class="lilymoney-mc-button" disabled={props.editDisabled===true} onClick={()=>editor.open(ruleForm(j))}>Add reward</button></div>}]:[]),
            ]}/>
        <div class="lilymoney-admin-section-title"><h3>Configured reward rules</h3>
            <select aria-label="Filter rules by job" class="lilymoney-select" value={effectiveJobFilter} onChange={e=>setJobFilter(e.currentTarget.value)}>
                <option value="all">All jobs</option>{jobs.rows.map(j=><option key={j.id} value={j.id}>{clean(j.name)}</option>)}
            </select>
        </div>
        <SearchableTable<JobRule> key={effectiveJobFilter} rows={rules} keyFor={r=>JSON.stringify([r.jobId,r.action,r.itemId])} placeholder="Search reward item or mob" empty="No readable reward rules."
            searchText={r=>`${r.jobName} ${r.jobId} ${r.itemId} ${nice(r.itemId)} ${r.action}`}
            filterLabel="All actions" filters={["Break","Place","Kill"].map(value=>({value,label:value}))} filterRow={(r,f)=>r.action===f}
            columns={[{label:"Job",cell:r=>clean(r.jobName)},{label:"Action",cell:r=>r.action},{label:"Item / mob",cell:r=><Item itemId={r.itemId}/>},{label:"Reward / action",cell:r=>money(r.rewardCents)},
                ...(editable?[{label:"Edit",cell:(r:JobRule)=><button type="button" class="lilymoney-mc-button" disabled={props.editDisabled===true} onClick={()=>{const job=jobs.rows.find(j=>j.id===r.jobId);if(job)editor.open(ruleForm(job,r));}}>Edit</button>}]:[])]}/>
    </div>;
}
function SettingsGroups(props: Pick<AdminProps,"admin"|"onEdit"|"editDisabled"|"selectedIdentityId"> & { rows: SettingRow[] }): JSX.Element {
    const editor=useConfigEditor(props);
    const editable=!!props.onEdit&&knownEditVersion(props.admin);
    const [query,setQuery]=useState("");
    const filtered=props.rows.filter(row=>`${row.group} ${row.label} ${row.key} ${settingText(row.value)} ${row.source}`.toLowerCase().includes(query.trim().toLowerCase()));
    const groups=[...new Set(filtered.map(r=>r.group))];
    return <div class="lilymoney-admin-settings">
        <input aria-label="Search settings" type="search" class="lilymoney-input" placeholder="Search settings" value={query} onInput={e=>setQuery(e.currentTarget.value)}/>
        {editor.panel}
        {groups.length? <div class="lilymoney-admin-setting-grid">{groups.map(group=><section class="lilymoney-admin-panel" key={group}>
            <h3>{group}</h3>
            <dl>{filtered.filter(r=>r.group===group).map((r,i)=><div key={r.key+":"+i}>
                <dt>{r.label}<small>{r.source}</small></dt>
                <dd class={`lilymoney-setting-value${r.value===true?" on":r.value===false?" off":""}`}><span class="lilymoney-setting-edit">
                    {r.money&&typeof r.value==="number"?money(r.value):settingText(r.value)}
                    {editable&&r.target&&r.value!==null&&settingSpec(r.target,r.key)?<button class="lilymoney-mc-button" type="button" disabled={props.editDisabled===true} onClick={()=>{
                        const target=r.target!, spec=settingSpec(target,r.key)!;
                        editor.open({title:"Edit "+r.label,fields:[settingField(r.key,r.label,r.value!,spec)],build:v=>({kind:"setting",target,identityId:props.selectedIdentityId,key:r.key,value:v[r.key]!})});
                    }}>Edit</button>:null}
                </span></dd>
            </div>)}</dl>
        </section>)}</div>:<div class="lilymoney-admin-empty">No settings match your search.</div>}
    </div>;
}
function AutoSellSettings(props: Pick<AdminProps,"admin"|"onEdit"|"editDisabled"> & {player: PlayerAdminData}): JSX.Element {
    const editor=useConfigEditor(props);
    const {admin,player}=props;
    if (!player.autoSell) return <Notice warning>{player.autoSellIssue??"Auto-sell preferences are unavailable."}</Notice>;
    const offers=new Map<string,number|null>();
    for (const offer of admin.shop.rows) if (!offer.template&&offer.allowSell&&offer.sellCents>0) {
        const prev=offers.get(offer.itemId);
        if (!offers.has(offer.itemId)) offers.set(offer.itemId,offer.sellCents);
        else if (prev!==offer.sellCents) offers.set(offer.itemId,null);
    }
    const items=player.autoSell.items.map(id=>({id,price:offers.get(id)}));
    return <section class="lilymoney-admin-page">
        <div class="lilymoney-admin-section-title"><h3>Auto-sell preferences</h3><span>{player.autoSellStored?(player.autoSell.paused?"Paused":"Not paused"):"No saved preferences"}</span></div>
        {props.onEdit&&knownEditVersion(admin)?<div><button type="button" class="lilymoney-mc-button" disabled={props.editDisabled===true} onClick={()=>editor.open({title:"Edit auto-sell pause",fields:[settingField("paused","Paused",player.autoSell!.paused,boolSpec)],build:v=>({kind:"autoSellPause",identityId:player.identityId,paused:v.paused===true})})}>Edit pause</button></div>:null}
        {editor.panel}
        <SearchableTable rows={items} keyFor={r=>r.id} searchText={r=>r.id+" "+nice(r.id)} placeholder="Search auto-sell items" empty="No items configured for auto-sell."
            columns={[
                {label:"Item",cell:r=><Item itemId={r.id}/>},
                {label:"Current saved sell price",cell:r=>!isComplete(admin.shop)?"Catalog unavailable/incomplete":
                    r.price===null?"Ambiguous price":r.price===undefined?"No eligible saved offer":money(r.price)},
            ]}/>
        <small class="lilymoney-admin-muted">Actual auto-sell activity also depends on the server setting, pickup API and item eligibility.</small>
    </section>;
}
function SettingsPage(props: AdminProps): JSX.Element {
    const [mode,setMode]=useState<"server"|"player">(props.selectedIdentityId==="all"?"server":"player");
    useEffect(()=>setMode(props.selectedIdentityId==="all"?"server":"player"),[props.selectedIdentityId]);
    const player=props.admin.players.get(props.selectedIdentityId);
    const effective=props.selectedIdentityId==="all"?"server":mode;
    const version=props.admin.packVersion;
    return <div class="lilymoney-admin-page">
        <Heading title="Money Settings" detail="Saved server options and individual player preferences, including where each displayed value comes from." />
        <div class="lilymoney-admin-tabs">
            <button type="button" class={`lilymoney-mc-button ${effective==="server"?" selected":""}`} onClick={()=>setMode("server")}>Server Settings</button>
            <button type="button" class={`lilymoney-mc-button ${effective==="player"?" selected":""}`} disabled={props.selectedIdentityId==="all"} onClick={()=>setMode("player")}>Player Settings</button>
        </div>
        <small class="lilymoney-admin-muted">{version?`Detected addon ${version.version} · ${version.source}`:"Addon version unavailable"}. Only confirmed v3.5.0 defaults are filled in; otherwise absent values remain unavailable.</small>
        {effective==="server"?
            <>
                {props.admin.serverOptions.issue?<Notice warning>{`Server options: ${props.admin.serverOptions.issue}`}</Notice>:null}
                {props.admin.personalDefaults.issue?<Notice warning>{`Default player settings: ${props.admin.personalDefaults.issue}`}</Notice>:null}
                <SettingsGroups key="server" {...props} rows={serverSettingRows(props.admin,props.loggingEnabled)}/>
                {props.selectedIdentityId==="all"?<Notice>Select a player in the workspace selector to inspect their personal settings.</Notice>:null}
            </>:
            <>
                <h3>{scope(props)} · personal settings</h3>
                {player?
                    <>
                        {player.displayOptions.issue?<Notice warning>{player.displayOptions.issue}</Notice>:null}
                        <SettingsGroups key={player.identityId} {...props} rows={playerSettingRows(props.admin,player)}/>
                        <AutoSellSettings key={player.identityId} {...props} player={player}/>
                    </>:
                    <Notice warning>No unambiguous saved player NBT record matches this scoreboard identity. Personal values are not guessed from the player's name.</Notice>}
                <small class="lilymoney-admin-muted">{number(props.admin.players.size)} matched player settings records / {number(props.admin.playerRecordsScanned)} scanned.</small>
                {props.admin.playerScanIssues.length?<details class="lilymoney-admin-notice"><summary>Player settings scan notes</summary><ul>{props.admin.playerScanIssues.map((issue,i)=><li key={i}>{issue}</li>)}</ul></details>:null}
                <Notice>Pending payment requests are session-only and are not saved to the world; accepted requests appear as ordinary PAY transactions.</Notice>
            </>}
        {editNotice(props,knownEditVersion(props.admin))}
        <Notice>Logging controls remain read-only until logging transitions are supported. Settings changes apply to the world copy; use BWE Save to persist them.</Notice>
    </div>;
}

export default function LilyMoneyAdminPage(props: AdminProps & {page: AdminPageId}): JSX.Element {
    switch(props.page){
        case "auctions":return <AuctionsPage {...props}/>;
        case "orders":return <OrdersPage {...props}/>;
        case "bounties":return <BountiesPage {...props}/>;
        case "shop":return <ShopPage {...props}/>;
        case "jobConfig":return <JobConfigPage {...props}/>;
        case "settings":return <SettingsPage {...props}/>;
    }
}

