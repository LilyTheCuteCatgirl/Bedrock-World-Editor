import type { JSX } from "preact";
import _React, { useEffect, useRef, useState } from "preact/compat";
import type { SettingValue } from "./LilyMoneyAdminData";
import { acceptsSetting, moneyInput, parseMoneyInput, type AdminEdit, type EditHandler, type SettingSpec } from "./LilyMoneyEditTypes";

/**
 *
 */
export interface EditField {
    key: string;
    label: string;
    value: SettingValue;
    spec?: SettingSpec;
    multiline?: boolean;
    readOnly?: boolean;
}
/**
 *
 */
export interface EditForm {
    title: string;
    fields: EditField[];
    build: (values: Record<string, SettingValue>) => AdminEdit;
    remove?: AdminEdit;
    detail?: string;
    confirmation?: (edit: AdminEdit) => string;
    applyLabel?: string;
}
/**
 *
 */
export function settingField(key: string,label: string,value: SettingValue,spec: SettingSpec): EditField {
    return {key,label,value,spec};
}
function initial(field: EditField): SettingValue {
    if (field.spec?.type==="money" && typeof field.value==="number") return moneyInput(field.value);
    return field.value;
}
function validate(field: EditField, value: SettingValue): SettingValue {
    const spec=field.spec;
    if (!spec) return value;
    let normalized=value;
    if (spec.type==="money") normalized=parseMoneyInput(String(value),spec.min);
    if (spec.type==="integer") {
        if (!/^\d+$/.test(String(value))) throw new Error(`${field.label}: enter a whole number.`);
        normalized=Number(value);
    }
    if (!acceptsSetting(spec,normalized)) throw new Error(`${field.label}: invalid value.`);
    return normalized;
}
/**
 *
 */
export default function LilyMoneyEditPanel(props: { form: EditForm; onEdit: EditHandler; disabled: boolean; onClose: ()=>void }): JSX.Element {
    const panelRef=useRef<HTMLDialogElement>(null);
    useEffect(()=>{
        const dialog=panelRef.current;
        if(dialog&&!dialog.open) dialog.showModal();
        return ()=>{if(dialog?.open) dialog.close();};
    },[]);
    const [values,setValues]=useState<Record<string,SettingValue>>(()=>Object.fromEntries(props.form.fields.map(f=>[f.key,initial(f)])));
    const [busy,setBusy]=useState(false);
    const [error,setError]=useState<string|null>(null);
    const change=(key:string,value:SettingValue)=>{setValues(prev=>({...prev,[key]:value}));setError(null);};
    const save=async(remove=false)=>{
        if (busy||props.disabled) return;
        try {
            const edit=remove?props.form.remove:props.form.build(Object.fromEntries(props.form.fields.map(f=>[f.key,validate(f,values[f.key]!)])));
            if (!edit) return;
            if (!window.confirm(remove?"Remove this reward rule from the world copy?":props.form.confirmation?.(edit)??"Apply these changes to the world copy? Use BWE's normal Save command to persist them.")) return;
            setBusy(true);setError(null);
            await props.onEdit(edit);
            props.onClose();
        } catch(e) {setError(e instanceof Error?e.message:String(e));}
        finally {setBusy(false);}
    };
    return <dialog ref={panelRef} class="lilymoney-admin-panel lilymoney-edit-panel lilymoney-edit-dialog" aria-label={props.form.title} onCancel={e=>{e.preventDefault();if(!busy)props.onClose();}}>
        <h3>{props.form.title}</h3>
        {props.form.detail?<small class="lilymoney-admin-muted">{props.form.detail}</small>:null}
        <form onSubmit={e=>{e.preventDefault();void save();}}>
            <fieldset disabled={busy||props.disabled}>
                <div class="lilymoney-edit-fields">{props.form.fields.map(field=>{
                    const value=values[field.key]!;
                    const spec=field.spec;
                    return <label key={field.key}>
                        <span>{field.label}</span>
                        {spec?.type==="boolean"?<input type="checkbox" checked={value===true} onChange={e=>void change(field.key,e.currentTarget.checked)} disabled={field.readOnly===true}/>:
                        spec?.type==="choice"?<select class="lilymoney-select" value={String(spec.choices.findIndex(c=>c===value))} onChange={e=>void change(field.key,spec.choices[Number(e.currentTarget.value)]!)} disabled={field.readOnly===true}>
                            {!spec.choices.includes(value)?<option value="-1" disabled>{String(value)} (unsupported)</option>:null}
                            {spec.choices.map((c,i)=><option key={i} value={String(i)}>{String(c)}</option>)}
                        </select>:field.multiline?<textarea class="lilymoney-input" value={String(value)} onInput={e=>void change(field.key,e.currentTarget.value)} readOnly={field.readOnly===true}/>:
                            <input class="lilymoney-input" value={String(value)} inputMode={spec?.type==="money"?"decimal":spec?.type==="integer"?"numeric":"text"} onInput={e=>void change(field.key,e.currentTarget.value)} readOnly={field.readOnly===true}/>}
                    </label>;
                })}</div>
            </fieldset>
            {error?<div class="lilymoney-admin-notice warning" role="alert">{error}</div>:null}
            <div class="lilymoney-edit-actions">
                <button class="lilymoney-mc-button" type="submit" disabled={busy||props.disabled}>{busy?"Applying…":props.form.applyLabel??"Apply changes"}</button>
                {props.form.remove?<button class="lilymoney-mc-button" type="button" disabled={busy||props.disabled} onClick={()=>void save(true)}>Remove rule</button>:null}
                <button class="lilymoney-mc-button" type="button" disabled={busy} onClick={props.onClose}>Cancel</button>
            </div>
        </form>
    </dialog>;
}
