import {useMemo,useState} from 'preact/hooks';
import {csvDownloadUrl} from './workspace.js';

// Native download links work in Remote DOM without Blob/object-URL browser APIs.
// The UTF-8 BOM preserves Bengali and other non-ASCII text in spreadsheet apps.
export function CsvExport({label,csv,name='storeclone-report.csv',downloadLabel='Download CSV'}){
 const [show,setShow]=useState(false);
 const href=useMemo(()=>csvDownloadUrl(csv),[csv]);
 return <s-stack gap="base"><s-stack direction="inline" gap="small"><s-button href={href} download={name}>{downloadLabel}</s-button><s-button onClick={()=>setShow(!show)}>{show?'Hide CSV':'Show CSV'}</s-button></s-stack>{show&&<s-text-area label={label} value={csv} rows={10} readOnly/>}</s-stack>;
}
