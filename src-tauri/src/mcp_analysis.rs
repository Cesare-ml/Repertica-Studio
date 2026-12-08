//! Curatorial MCP proposals are applied only by Studio, under its permissions.
use crate::{db::Database, mcp_bridge::{self, McpRequest}};
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, fs, path::Path};

const FIELDS:&str="id,artwork_id,artwork_revision,payload_json,submitted_mode,status,result_json,error,created_at,updated_at";
const ARTWORK_STATE:&str="SELECT CAST(a.id AS TEXT),CAST(a.code AS TEXT),CAST(a.title AS TEXT),
    CAST(a.year AS TEXT),CAST(a.technique AS TEXT),CAST(a.support AS TEXT),
    CAST(a.width_cm AS TEXT),CAST(a.height_cm AS TEXT),CAST(a.depth_cm AS TEXT),
    CAST(a.description AS TEXT),CAST(a.image_path AS TEXT),CAST(a.updated_at AS TEXT),
    CAST(d.source AS TEXT),CAST(d.source_id AS TEXT)
    FROM artworks a LEFT JOIN imported_artwork_details d ON d.artwork_id=a.id WHERE a.id=?1";

fn digest(value:&Value)->String { format!("{:x}",Sha256::digest(value.to_string().as_bytes())) }
fn row(r:&rusqlite::Row<'_>)->rusqlite::Result<McpRequest> {
    let id:String=r.get(0)?; let artwork_id:String=r.get(1)?; let revision:String=r.get(2)?;
    let raw:String=r.get(3)?; let mode:String=r.get(4)?; let status:String=r.get(5)?;
    let result:Option<String>=r.get(6)?; let error:Option<String>=r.get(7)?;
    let created:String=r.get(8)?; let updated:String=r.get(9)?;
    let parse=|s:String,col|serde_json::from_str::<Value>(&s).map_err(|e|
        rusqlite::Error::FromSqlConversionFailure(col,rusqlite::types::Type::Text,Box::new(e)));
    let payload=parse(raw,3)?;
    let mut changes=if status=="pending" {json!({"sections":payload.pointer("/record/assets"),
        "cross_review":payload.pointer("/record/revisione_trasversale")})} else {json!({})};
    if status=="pending" {
        if let Some(first)=payload.pointer("/workflow/primaLetturaIndipendente") {changes["independent_review"]=first.clone();}
    }
    let preview_hash=digest(&json!({"id":id,"artwork_id":artwork_id,"artwork_revision":revision,
        "payload":payload,"submitted_mode":mode,"created_at":created}));
    Ok(McpRequest{id,operation:"analysis_save".into(),target_id:Some(artwork_id),expected_revision:Some(revision),
        changes,submitted_mode:mode,status,result:result.map(|v|parse(v,6)).transpose()?,error,
        created_at:created,updated_at:updated,before:None,conflict:false,target_label:None,related_label:None,
        outstanding_cents:None,preview_hash})
}
pub(crate) fn list_requests(conn:&Connection)->Result<Vec<McpRequest>,String>{
    if !crate::mcp_mail::table_exists(conn,"analysis_requests")? {return Ok(Vec::new());}
    let mut stmt=conn.prepare(&format!("SELECT {FIELDS} FROM analysis_requests ORDER BY CASE WHEN status='pending' THEN 0 ELSE 1 END,created_at DESC,id DESC LIMIT 200"))
        .map_err(|e|e.to_string())?;
    let rows=stmt.query_map([],row).map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    Ok(rows)
}
pub(crate) fn request_status(conn:&Connection,id:&str)->Result<Option<Value>,String>{
    if !crate::mcp_mail::table_exists(conn,"analysis_requests")? {return Ok(None);}
    let item=conn.query_row(&format!("SELECT {FIELDS} FROM analysis_requests WHERE id=?1"),[id],row)
        .optional().map_err(|e|e.to_string())?;
    Ok(item.map(|r|json!({"request_id":r.id,"status":r.status,"result":r.result,"error":r.error,"updated_at":r.updated_at})))
}
pub(crate) fn is_analysis_request(directory:&Path,id:&str)->Result<bool,String>{
    let Some(conn)=mcp_bridge::control(directory,false,false)? else {return Ok(false)};
    if !crate::mcp_mail::table_exists(&conn,"analysis_requests")? {return Ok(false);}
    conn.query_row("SELECT EXISTS(SELECT 1 FROM analysis_requests WHERE id=?1)",[id],|r|r.get(0)).map_err(|e|e.to_string())
}

fn archive_state(conn:&Connection,id:&str)->Result<Value,String>{
    let hash_field=|value:Option<String>|value.map(|s|format!("{:x}",Sha256::digest(s.as_bytes())));
    let artwork=conn.query_row(ARTWORK_STATE,[id],|r| (0..14).map(|i|r.get::<_,Option<String>>(i)).collect::<rusqlite::Result<Vec<_>>>())
        .optional().map_err(|e|e.to_string())?.ok_or("Opera non trovata")?;
    let imported:Option<String>=conn.query_row("SELECT payload_json FROM imported_artwork_details WHERE artwork_id=?1",[id],|r|r.get(0))
        .optional().map_err(|e|e.to_string())?.flatten();
    let mut stmt=conn.prepare("SELECT id,model,result_json,applied_json,created_at FROM artwork_ai_runs WHERE artwork_id=?1 AND operation='analysis' AND status='completed' AND review='applied' ORDER BY created_at DESC LIMIT 25").map_err(|e|e.to_string())?;
    let local=stmt.query_map([id],|r| (0..5).map(|i|r.get::<_,Option<String>>(i)).collect::<rusqlite::Result<Vec<_>>>())
        .map_err(|e|e.to_string())?.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?;
    let artwork=artwork.into_iter().map(hash_field).collect::<Vec<_>>();
    let local=local.into_iter().map(|row|row.into_iter().map(hash_field).collect::<Vec<_>>()).collect::<Vec<_>>();
    Ok(json!({"artwork":artwork,"imported":hash_field(imported),"local":local}))
}

fn check_photo(directory:&Path,conn:&Connection,artwork:&str,item:&Value)->Result<(),String>{
    let relative=item.get("relative").and_then(Value::as_str).ok_or("Fotografia non valida")?;
    let filename=relative.strip_prefix("media/").filter(|s|!s.is_empty()&&!s.contains(['/', '\\'])&&*s!="."&&*s!="..")
        .ok_or("Percorso fotografia non valido")?;
    let ext=Path::new(filename).extension().and_then(|s|s.to_str()).unwrap_or("").to_ascii_lowercase();
    if !["jpg","jpeg","png","webp"].contains(&ext.as_str()) {return Err("Fotografia non valida".into());}
    let media=directory.join("media");
    let media_meta=fs::symlink_metadata(&media).map_err(|_|"Cartella fotografie non disponibile")?;
    if !media_meta.is_dir() || media_meta.file_type().is_symlink(){return Err("Cartella fotografie non valida".into());}
    let path=media.join(filename); let meta=fs::symlink_metadata(&path).map_err(|_|"Fotografia non disponibile")?;
    if !meta.is_file() || meta.file_type().is_symlink() || meta.len()>80*1024*1024{return Err("Fotografia non valida".into());}
    let root=fs::canonicalize(&media).map_err(|_|"Cartella fotografie non valida")?;
    let canonical=fs::canonicalize(&path).map_err(|_|"Fotografia non valida")?;
    if canonical.parent()!=Some(root.as_path()){return Err("Fotografia fuori archivio".into());}
    let linked:Option<String>=match item.get("kind").and_then(Value::as_str) {
        Some("PRINCIPALE")=>conn.query_row("SELECT image_path FROM artworks WHERE id=?1",[artwork],|r|r.get(0)).optional().map_err(|e|e.to_string())?.flatten(),
        Some("DETTAGLIO")=>{
            let id=item.get("galleryId").and_then(Value::as_str).ok_or("Dettaglio non valido")?;
            conn.query_row("SELECT image_path FROM artwork_images WHERE id=?1 AND artwork_id=?2",params![id,artwork],|r|r.get(0)).optional().map_err(|e|e.to_string())?
        },
        _=>return Err("Tipo fotografia non valido".into()),
    };
    let expected=item.get("originalHash").and_then(Value::as_str).ok_or("Impronta fotografia mancante")?;
    let bytes=fs::read(path).map_err(|_|"Fotografia non disponibile")?;
    if linked.as_deref()!=Some(relative) || format!("{:x}",Sha256::digest(&bytes))!=expected {
        return Err("La fotografia è cambiata: prepara di nuovo l’analisi".into());
    }
    Ok(())
}

fn validated_record<'a>(payload:&'a Value,id:&str,artwork:&str)->Result<(&'a Value,Vec<String>),String>{
    let record=payload.get("record").and_then(Value::as_object).ok_or("Analisi non valida")?;
    if record.get("record_type").and_then(Value::as_str)!=Some("analisi_curatoriale_opera")
        || record.get("schema_version").and_then(Value::as_str)!=Some("analisi_curatoriale_studio_mcp_v1")
        || record.get("batch_id").and_then(Value::as_str)!=Some(id)
        || record.get("source_snapshot").and_then(|v|v.get("id_studio")).and_then(Value::as_str)!=Some(artwork)
        || !record.get("revisione_trasversale").is_some_and(Value::is_object) {return Err("Analisi non valida".into());}
    let assets=record.get("assets").and_then(Value::as_array).filter(|a|!a.is_empty()&&a.len()<=13).ok_or("Sezioni analisi non valide")?;
    let originals=payload.get("originals").and_then(Value::as_array).filter(|v|!v.is_empty()&&v.len()<=6).ok_or("Fotografie non valide")?;
    let mut image_refs=HashSet::new(); let mut covers=0;
    for image in originals {
        let reference=match image.get("kind").and_then(Value::as_str){
            Some("PRINCIPALE")=>{covers+=1;format!("opera:{artwork}:principale")},
            Some("DETTAGLIO")=>format!("opera:{artwork}:dettaglio:{}",image.get("galleryId").and_then(Value::as_str).ok_or("Dettaglio non valido")?),
            _=>return Err("Tipo fotografia non valido".into()),
        };
        if !image_refs.insert(format!("IMAGE:{reference}")){return Err("Fotografia ripetuta".into());}
    }
    let snapshots=record.get("source_snapshot").and_then(|v|v.get("immagini")).and_then(Value::as_array).ok_or("Fotografie della scheda mancanti")?;
    let described=snapshots.iter().map(|item|item.get("image_ref").and_then(Value::as_str).map(|s|format!("IMAGE:{s}")))
        .collect::<Option<HashSet<_>>>().ok_or("Riferimento fotografia non valido")?;
    if covers!=1 || snapshots.len()!=image_refs.len() || described!=image_refs{return Err("Fotografie della scheda non coerenti".into());}
    let allowed=["ANALISI_VISIVA","ANALISI_COMPOSITIVA","ANALISI_CROMATICA","ANALISI_TECNICA","ANALISI_EMOTIVA",
        "ANALISI_SIMBOLICA","ANALISI_CONCETTUALE","RIFERIMENTI_ARTISTICI","PRESENZA_FISICA","VALUTAZIONE_CURATORIALE",
        "INDICIZZAZIONE_RICERCA","KNOWLEDGE_DNA_BOZZA","REVISIONE_CRITICA"];
    let mut types=Vec::new(); let mut seen=HashSet::new();
    let strict=payload.get("autoApply").and_then(Value::as_bool)==Some(true);
    let strings=|value:&Value|value.as_array().is_some_and(|items|items.iter().all(Value::is_string));
    let review=record.get("revisione_trasversale").unwrap();
    if strict {
        let review=review.as_object().ok_or("Revisione non valida")?;
        for (key,value) in review {
            let valid=match key.as_str() {
                "sintesi"|"coerenza_complessiva"=>value.is_null()||value.is_string(),
                "contraddizioni"|"lacune"|"letture_alternative"|"priorita_revisione_umana"=>strings(value),
                "confidenza_generale"=>value.is_null()||value.as_f64().is_some_and(|n|(0.0..=1.0).contains(&n)),
                _=>false,
            };
            if !valid{return Err("Revisione non valida".into());}
        }
    }
    for asset in assets {
        let kind=asset.get("asset_type").and_then(Value::as_str).filter(|s|allowed.contains(s)&&seen.insert((*s).to_string())).ok_or("Sezione analisi non valida")?;
        if asset.get("asset_schema_version").and_then(Value::as_str)!=Some("1.0")
            || !["COMPLETO","PARZIALE","NON_APPLICABILE","NON_DETERMINABILE"].contains(&asset.get("stato").and_then(Value::as_str).unwrap_or(""))
            || !asset.get("limiti").is_some_and(Value::is_array)
            || !asset.get("data").is_some_and(|v|v.is_null()||v.is_object())
            || !asset.get("sintesi").is_some_and(|v|v.is_null()||v.is_string()) {return Err("Sezione analisi non valida".into());}
        if strict {
            let obj=asset.as_object().ok_or("Sezione analisi non valida")?;
            if obj.len()!=8 || !obj.keys().all(|key|["asset_type","asset_schema_version","stato","sintesi","data","affermazioni","confidenza","limiti"].contains(&key.as_str()))
                || !strings(&asset["limiti"]) || !strings(&asset["confidenza"]["note"])
                || !asset["confidenza"].as_object().is_some_and(|v|v.len()==2&&v.contains_key("generale")&&v.contains_key("note"))
                || asset["data"].as_object().is_some_and(|fields|fields.iter().any(|(key,value)|key.is_empty()||!(value.is_string()||strings(value))))
                {return Err("Formato sezione analisi non valido".into());}
        }
        let confidence=asset.pointer("/confidenza/generale").and_then(Value::as_f64).filter(|n|(0.0..=1.0).contains(n)).ok_or("Confidenza non valida")?;
        let _=confidence;
        let mut claim_ids=HashSet::new();
        for claim in asset.get("affermazioni").and_then(Value::as_array).ok_or("Dichiarazioni non valide")? {
            let level=claim.get("livello_epistemico").and_then(Value::as_str).ok_or("Livello non valido")?;
            if !["DATO_DATABASE","OSSERVAZIONE_CERTA","OSSERVAZIONE_PROBABILE","DEDUZIONE_TECNICA","INTERPRETAZIONE","VALUTAZIONE_CURATORIALE","SPECULAZIONE"].contains(&level)
                || !claim.get("id").and_then(Value::as_str).is_some_and(|s|!s.is_empty())
                || !claim.get("affermazione").is_some_and(Value::is_string) {return Err("Dichiarazione non valida".into());}
            let conf=claim.get("confidenza").and_then(Value::as_f64).filter(|n|(0.0..=1.0).contains(n)).ok_or("Confidenza non valida")?;
            if strict {
                let id=claim.get("id").and_then(Value::as_str).ok_or("Dichiarazione non valida")?;
                if !claim_ids.insert(id) || !claim.as_object().is_some_and(|v|v.len()==9&&v.keys().all(|key|
                    ["id","livello_epistemico","affermazione","fonti","evidenze","evidenze_contrarie","letture_alternative","confidenza","richiede_revisione_umana"].contains(&key.as_str())))
                    || !claim.get("richiede_revisione_umana").is_some_and(Value::is_boolean)
                    || !["evidenze","evidenze_contrarie","letture_alternative"].iter().all(|key|claim.get(key).is_some_and(&strings))
                    {return Err("Formato dichiarazione non valido".into());}
            }
            let refs=claim.get("fonti").and_then(Value::as_array).filter(|v|!v.is_empty()&&v.iter().all(Value::is_string)).ok_or("Fonte mancante")?;
            if refs.iter().filter_map(Value::as_str).any(|s|s.starts_with("IMAGE:")&&!image_refs.contains(s)) {return Err("Fonte immagine non presente".into());}
            if level.starts_with("OSSERVAZIONE_") && !refs.iter().filter_map(Value::as_str).any(|s|image_refs.contains(s)) {return Err("Fonte immagine mancante".into());}
            if level=="DATO_DATABASE" && !refs.iter().any(|v|v.as_str()==Some("DATABASE:artwork")){return Err("Fonte della scheda mancante".into());}
            if (conf<0.75 || ["DEDUZIONE_TECNICA","INTERPRETAZIONE","VALUTAZIONE_CURATORIALE","SPECULAZIONE"].contains(&level))
                && claim.get("richiede_revisione_umana").and_then(Value::as_bool)!=Some(true) {return Err("Contrassegno di revisione mancante".into());}
        }
        types.push(kind.to_string());
    }
    Ok((payload.get("record").unwrap(),types))
}

fn apply(db:&Database,request:&McpRequest,payload:&Value,automatic:bool)->Result<Value,String>{
    if payload.to_string().len()>1_200_000{return Err("Analisi troppo grande".into());}
    let artwork=request.target_id.as_deref().ok_or("Opera mancante")?;
    let (record,types)=validated_record(payload,&request.id,artwork)?;
    let originals=payload.get("originals").and_then(Value::as_array).filter(|v|!v.is_empty()&&v.len()<=6).ok_or("Fotografie non valide")?;
    let mut conn=db.conn.lock().map_err(|e|e.to_string())?;
    let tx=conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
    if archive_state(&tx,artwork)?!=*payload.get("archiveState").ok_or("Revisione archivio mancante")? {
        return Err("La scheda o le analisi precedenti sono cambiate: prepara di nuovo l’analisi".into());
    }
    for image in originals {check_photo(&db.directory,&tx,artwork,image)?;}
    let model=payload.get("model").and_then(Value::as_str).filter(|s|!s.is_empty()&&s.len()<=100).ok_or("Modello non valido")?;
    let result=json!({"record":record,"rubricVersion":payload.get("rubricVersion"),"missingAssetTypes":payload.get("missingAssetTypes"),"workflow":payload.get("workflow")});
    let now=Utc::now().to_rfc3339();
    let applied=json!({"assetTypes":types,"automatic":automatic,"origin":"mcp","approvedAt":now});
    tx.execute("INSERT INTO artwork_ai_runs(id,artwork_id,operation,model,effort,status,result_json,review,applied_json,created_at,updated_at)
        VALUES(?1,?2,'analysis',?3,'mcp','completed',?4,'applied',?5,?6,?6)",
        params![request.id,artwork,model,result.to_string(),applied.to_string(),now]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e|e.to_string())?;
    Ok(json!({"analysisId":request.id,"artworkId":artwork,"approval":if automatic {"automatic"} else {"human"},"assetTypes":types}))
}

pub(crate) fn decide(db:&Database,id:&str,approve:bool,automatic:bool,preview:Option<&str>)->Result<(),String>{
    let mut conn=mcp_bridge::control(&db.directory,true,false)?.ok_or("Richiesta non trovata")?;
    let tx=conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
    let request=tx.query_row(&format!("SELECT {FIELDS} FROM analysis_requests WHERE id=?1"),[id],row)
        .optional().map_err(|e|e.to_string())?.ok_or("Richiesta non trovata")?;
    if request.status!="pending"{return Ok(());}
    if preview.is_some_and(|v|v!=request.preview_hash){return Err("La richiesta è cambiata: aggiorna l'anteprima".into());}
    let payload_text:String=tx.query_row("SELECT payload_json FROM analysis_requests WHERE id=?1",[id],|r|r.get(0)).map_err(|e|e.to_string())?;
    let payload:Value=serde_json::from_str(&payload_text).map_err(|e|e.to_string())?;
    // Recover a commit if Studio stopped before acknowledging its queue.
    if let Some(result)=already_applied(db,id,&payload)? {
        tx.execute("UPDATE analysis_requests SET status='applied',payload_json='{}',result_json=?2,error=NULL,updated_at=?3 WHERE id=?1",
            params![id,result.to_string(),Utc::now().to_rfc3339()]).map_err(|e|e.to_string())?;
        tx.commit().map_err(|e|e.to_string())?; return Ok(());
    }
    let p=mcp_bridge::read_permissions(&tx)?; let now=Utc::now();
    let auto_requested=payload.get("autoApply").and_then(Value::as_bool)==Some(true);
    let ttl=if auto_requested||request.submitted_mode=="direct"{30}else{7*24*60};
    let expired=DateTime::parse_from_rfc3339(&request.created_at).map_or(true,|v|now.signed_duration_since(v.with_timezone(&Utc)).num_minutes()>=ttl);
    let (status,result,error)=if !approve {("rejected",None,Some("Richiesta rifiutata".to_string()))}
        else if expired {("rejected",None,Some("Richiesta scaduta: prepara di nuovo l’analisi".into()))}
        else if p.mode=="read_only"||!p.allow_photos||!p.allow_analysis_save {("rejected",None,Some("Autorizzazione alle analisi revocata".into()))}
        else if automatic && !auto_requested && (p.mode!="direct"||request.submitted_mode!="direct"){return Ok(());}
        else {match apply(db,&request,&payload,automatic){Ok(v)=>("applied",Some(v.to_string()),None),Err(e)=>("failed",None,Some(e))}};
    tx.execute("UPDATE analysis_requests SET status=?2,payload_json='{}',result_json=?3,error=?4,updated_at=?5 WHERE id=?1 AND status='pending'",
        params![id,status,result,error,now.to_rfc3339()]).map_err(|e|e.to_string())?;
    tx.commit().map_err(|e|e.to_string())?; Ok(())
}

fn already_applied(db:&Database,id:&str,payload:&Value)->Result<Option<Value>,String>{
    let conn=db.conn.lock().map_err(|e|e.to_string())?;
    let saved:Option<(String,String)>=conn.query_row("SELECT result_json,applied_json FROM artwork_ai_runs WHERE id=?1 AND operation='analysis'",[id],|r|Ok((r.get(0)?,r.get(1)?)))
        .optional().map_err(|e|e.to_string())?;
    let Some((result,applied))=saved else{return Ok(None)};
    let result:Value=serde_json::from_str(&result).map_err(|e|e.to_string())?;
    if result.get("record")!=payload.get("record"){return Err("Identificativo analisi già utilizzato".into());}
    let applied:Value=serde_json::from_str(&applied).map_err(|e|e.to_string())?;
    Ok(Some(json!({"analysisId":id,"artworkId":result.pointer("/record/source_snapshot/id_studio"),
        "approval":if applied.get("automatic").and_then(Value::as_bool)==Some(true){"automatic"}else{"human"},"assetTypes":applied.get("assetTypes")})))
}
pub(crate) fn reconcile(db:&Database)->Result<(),String>{
    let Some(mut conn)=mcp_bridge::control(&db.directory,true,false)? else {return Ok(())};
    if !crate::mcp_mail::table_exists(&conn,"analysis_requests")? {return Ok(());}
    let tx=conn.transaction_with_behavior(TransactionBehavior::Immediate).map_err(|e|e.to_string())?;
    let pending={let mut stmt=tx.prepare("SELECT id,payload_json FROM analysis_requests WHERE status='pending'").map_err(|e|e.to_string())?;
        let rows=stmt.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?))).map_err(|e|e.to_string())?;
        rows.collect::<Result<Vec<_>,_>>().map_err(|e|e.to_string())?};
    for (id,raw) in pending {
        let payload:Value=serde_json::from_str(&raw).map_err(|e|e.to_string())?;
        if let Some(result)=already_applied(db,&id,&payload)? {
            tx.execute("UPDATE analysis_requests SET status='applied',payload_json='{}',result_json=?2,error=NULL,updated_at=?3 WHERE id=?1 AND status='pending'",
                params![id,result.to_string(),Utc::now().to_rfc3339()]).map_err(|e|e.to_string())?;
        }
    }
    tx.commit().map_err(|e|e.to_string())?; Ok(())
}
pub(crate) fn has_automatic_pending(directory:&Path)->Result<bool,String>{
    let Some(conn)=mcp_bridge::control(directory,false,false)? else{return Ok(false)};
    if !crate::mcp_mail::table_exists(&conn,"analysis_requests")?{return Ok(false);}
    let p=mcp_bridge::read_permissions(&conn)?;
    if p.mode=="read_only"||!p.allow_photos||!p.allow_analysis_save{return Ok(false);}
    conn.query_row("SELECT EXISTS(SELECT 1 FROM analysis_requests WHERE status='pending' AND ((json_valid(payload_json) AND json_type(payload_json,'$.autoApply')='true') OR (?1='direct' AND submitted_mode='direct')))",[&p.mode],|r|r.get(0)).map_err(|e|e.to_string())
}
pub(crate) fn process_automatic(db:&Database)->Result<(),String>{
    let Some(conn)=mcp_bridge::control(&db.directory,false,false)? else{return Ok(())};
    if !crate::mcp_mail::table_exists(&conn,"analysis_requests")?{return Ok(());}
    let p=mcp_bridge::read_permissions(&conn)?;
    if p.mode=="read_only"||!p.allow_photos||!p.allow_analysis_save{return Ok(());}
    let id:Option<String>=conn.query_row("SELECT id FROM analysis_requests WHERE status='pending' AND ((json_valid(payload_json) AND json_type(payload_json,'$.autoApply')='true') OR (?1='direct' AND submitted_mode='direct')) ORDER BY created_at,id LIMIT 1",[&p.mode],|r|r.get(0)).optional().map_err(|e|e.to_string())?;
    drop(conn); if let Some(id)=id {decide(db,&id,true,true,None)?;} Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp_bridge::{save_permissions,McpPermissions};

    fn setup(mode:&str)->(tempfile::TempDir,Database){
        let dir=tempfile::tempdir().unwrap();
        let db=crate::db::open(dir.path().into()).unwrap();
        image::RgbImage::from_pixel(24,18,image::Rgb([180,90,30])).save(dir.path().join("media/test.jpg")).unwrap();
        db.conn.lock().unwrap().execute("INSERT INTO artworks(id,code,title,year,technique,support,width_cm,height_cm,image_path,created_at,updated_at)
            VALUES('a1','ML-1','Opera','2024','Grafite','Carta',21,30,'media/test.jpg','t','version-1')",[]).unwrap();
        save_permissions(dir.path(),&McpPermissions{mode:mode.into(),allow_photos:true,allow_analysis_save:true,..Default::default()}).unwrap();
        (dir,db)
    }
    fn payload(db:&Database,id:&str)->Value {
        let state=archive_state(&db.conn.lock().unwrap(),"a1").unwrap();
        let image_hash=format!("{:x}",Sha256::digest(fs::read(db.directory.join("media/test.jpg")).unwrap()));
        json!({"record":{"record_type":"analisi_curatoriale_opera","schema_version":"analisi_curatoriale_studio_mcp_v1",
            "batch_id":id,"source_snapshot":{"id_studio":"a1","immagini":[{"image_ref":"opera:a1:principale"}]},"assets":[{
              "asset_type":"ANALISI_VISIVA","asset_schema_version":"1.0","stato":"PARZIALE","sintesi":"Una forma",
              "data":{},"affermazioni":[{"id":"v1","livello_epistemico":"OSSERVAZIONE_CERTA","affermazione":"Forma",
                "fonti":["IMAGE:opera:a1:principale"],"evidenze":[],"evidenze_contrarie":[],"letture_alternative":[],"confidenza":0.9,"richiede_revisione_umana":false}],
              "confidenza":{"generale":0.9,"note":[]},"limiti":[]}],"revisione_trasversale":{}},
            "model":"modello di prova","rubricVersion":"v1","missingAssetTypes":[],"archiveState":state,
            "originals":[{"relative":"media/test.jpg","originalHash":image_hash,"kind":"PRINCIPALE"}],"workflow":null})
    }
    fn queue(db:&Database,id:&str,mode:&str,payload:&Value){
        let conn=mcp_bridge::control(&db.directory,true,false).unwrap().unwrap();
        let now=Utc::now().to_rfc3339();
        conn.execute("INSERT INTO analysis_requests(id,artwork_id,artwork_revision,input_hash,payload_json,submitted_mode,status,created_at,updated_at)
            VALUES(?1,'a1','version-1','hash',?2,?3,'pending',?4,?4)",params![id,payload.to_string(),mode,now]).unwrap();
    }
    fn count(db:&Database)->i64 {db.conn.lock().unwrap().query_row("SELECT count(*) FROM artwork_ai_runs",[],|r|r.get(0)).unwrap()}

    #[test]
    fn manual_review_applies_the_exact_preview_once(){
        let (_dir,db)=setup("review"); let id="44444444-4444-4444-8444-444444444444"; let body=payload(&db,id);
        queue(&db,id,"review",&body);
        let conn=mcp_bridge::control(&db.directory,false,false).unwrap().unwrap();
        let request=list_requests(&conn).unwrap().remove(0); drop(conn);
        assert!(decide(&db,id,true,false,Some("wrong")).is_err());
        assert_eq!(count(&db),0);
        let mut changed=body.clone(); changed["record"]["assets"][0]["sintesi"]=json!("Sintesi aggiornata");
        let conn=mcp_bridge::control(&db.directory,true,false).unwrap().unwrap();
        conn.execute("UPDATE analysis_requests SET payload_json=?2 WHERE id=?1",params![id,changed.to_string()]).unwrap(); drop(conn);
        assert!(decide(&db,id,true,false,Some(&request.preview_hash)).is_err());
        let conn=mcp_bridge::control(&db.directory,false,false).unwrap().unwrap();
        let updated=list_requests(&conn).unwrap().remove(0); drop(conn);
        decide(&db,id,true,false,Some(&updated.preview_hash)).unwrap();
        decide(&db,id,true,false,Some(&updated.preview_hash)).unwrap();
        assert_eq!(count(&db),1);
        let conn=db.conn.lock().unwrap();
        let (result,applied):(String,String)=conn.query_row("SELECT result_json,applied_json FROM artwork_ai_runs WHERE id=?1",[id],|r|Ok((r.get(0)?,r.get(1)?))).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&result).unwrap()["record"],changed["record"]);
        assert_eq!(serde_json::from_str::<Value>(&applied).unwrap()["automatic"],false);
    }

    #[test]
    fn revocation_and_changed_photos_never_apply_pending_analysis(){
        let (_dir,db)=setup("direct"); let id="55555555-5555-4555-8555-555555555555"; let body=payload(&db,id);
        queue(&db,id,"direct",&body);
        save_permissions(&db.directory,&McpPermissions{mode:"review".into(),allow_photos:true,allow_analysis_save:true,..Default::default()}).unwrap();
        assert!(!has_automatic_pending(&db.directory).unwrap());
        let conn=mcp_bridge::control(&db.directory,false,false).unwrap().unwrap();
        assert_eq!(request_status(&conn,id).unwrap().unwrap()["status"],"rejected"); drop(conn);
        assert_eq!(count(&db),0);
        let id2="66666666-6666-4666-8666-666666666666"; let body=payload(&db,id2); queue(&db,id2,"review",&body);
        fs::write(db.directory.join("media/test.jpg"),b"changed").unwrap();
        let conn=mcp_bridge::control(&db.directory,false,false).unwrap().unwrap();
        let request=list_requests(&conn).unwrap().into_iter().find(|r|r.id==id2).unwrap(); drop(conn);
        decide(&db,id2,true,false,Some(&request.preview_hash)).unwrap();
        assert_eq!(count(&db),0);
        let conn=mcp_bridge::control(&db.directory,false,false).unwrap().unwrap();
        assert_eq!(request_status(&conn,id2).unwrap().unwrap()["status"],"failed");
    }

    #[test]
    fn direct_mode_records_automatic_approval_and_rechecks_review_flags(){
        let (_dir,db)=setup("direct"); let id="77777777-7777-4777-8777-777777777777"; let body=payload(&db,id);
        queue(&db,id,"direct",&body); assert!(has_automatic_pending(&db.directory).unwrap());
        process_automatic(&db).unwrap(); assert_eq!(count(&db),1);
        let applied:String=db.conn.lock().unwrap().query_row("SELECT applied_json FROM artwork_ai_runs WHERE id=?1",[id],|r|r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&applied).unwrap()["automatic"],true);
        let id2="88888888-8888-4888-8888-888888888888"; let mut bad=payload(&db,id2);
        bad["record"]["assets"][0]["affermazioni"][0]["livello_epistemico"]=json!("INTERPRETAZIONE");
        queue(&db,id2,"direct",&bad); process_automatic(&db).unwrap(); assert_eq!(count(&db),1);
        let conn=mcp_bridge::control(&db.directory,false,false).unwrap().unwrap();
        assert_eq!(request_status(&conn,id2).unwrap().unwrap()["status"],"failed");
    }

    #[test]
    fn new_analysis_is_automatic_in_review_mode_but_old_proposals_remain_pending(){
        let (_dir,db)=setup("review");
        let old="11111111-1111-4111-8111-111111111111";
        queue(&db,old,"review",&payload(&db,old));
        assert!(!has_automatic_pending(&db.directory).unwrap());
        let id="22222222-2222-4222-8222-222222222222";
        let mut body=payload(&db,id); body["autoApply"]=json!(true);
        queue(&db,id,"review",&body); assert!(has_automatic_pending(&db.directory).unwrap());
        process_automatic(&db).unwrap();
        assert_eq!(count(&db),1);
        let conn=mcp_bridge::control(&db.directory,false,false).unwrap().unwrap();
        assert_eq!(request_status(&conn,old).unwrap().unwrap()["status"],"pending");
        let applied=request_status(&conn,id).unwrap().unwrap();
        assert_eq!(applied["status"],"applied");
        assert_eq!(applied["result"]["approval"],"automatic");
    }

    #[test]
    fn automatic_analysis_rejects_wrong_structured_data_and_list_items(){
        let (_dir,db)=setup("review");
        for (index,broken) in [json!(123),json!(["ok",17]),json!({"nested":"value"})].into_iter().enumerate(){
            let id=format!("33333333-3333-4333-8333-{:012}",index);
            let mut body=payload(&db,&id); body["autoApply"]=json!(true);
            body["record"]["assets"][0]["data"]["forme"]=broken;
            queue(&db,&id,"review",&body); process_automatic(&db).unwrap();
            let conn=mcp_bridge::control(&db.directory,false,false).unwrap().unwrap();
            assert_eq!(request_status(&conn,&id).unwrap().unwrap()["status"],"failed");
        }
        assert_eq!(count(&db),0);
    }

    #[test]
    fn node_server_to_desktop_automatic_end_to_end_when_configured(){
        use std::{io::{BufRead,BufReader,Write},process::{Command,Stdio}};
        let Ok(server)=std::env::var("REPERTICA_CURATORIAL_TEST_SERVER") else{return};
        let (_dir,db)=setup("review");
        let mut child=Command::new("node").arg(server).arg("--archive").arg(&db.directory).arg("--allow-write")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().unwrap();
        let mut input=child.stdin.take().unwrap(); let mut output=BufReader::new(child.stdout.take().unwrap());
        fn call(input:&mut impl Write,output:&mut impl BufRead,id:u32,name:&str,args:Value)->Value{
            writeln!(input,"{}",json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":name,"arguments":args}})).unwrap();
            input.flush().unwrap(); let mut line=String::new(); output.read_line(&mut line).unwrap();
            let reply:Value=serde_json::from_str(&line).unwrap(); assert_eq!(reply["result"]["isError"],false,"{reply}");
            serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap()
        }
        let prepared=call(&mut input,&mut output,1,"prepara_analisi",json!({"artworkId":"a1"}));
        let id=prepared["analysisId"].as_str().unwrap(); let reference=prepared["immagini"][0]["imageRef"].as_str().unwrap();
        let body=json!({"analysisId":id,"assets":[{"asset_type":"ANALISI_VISIVA","asset_schema_version":"1.0","stato":"PARZIALE",
            "sintesi":"Forma","data":{"forme":["rettangolo"]},"affermazioni":[{"id":"c1","livello_epistemico":"OSSERVAZIONE_CERTA",
            "affermazione":"Forma visibile","fonti":[format!("IMAGE:{reference}")],"evidenze":["contorno"],"evidenze_contrarie":[],"letture_alternative":[],
            "confidenza":0.9,"richiede_revisione_umana":false}],"confidenza":{"generale":0.9,"note":[]},"limiti":[]}],"revisione_trasversale":{}});
        call(&mut input,&mut output,2,"confronta_analisi",body.clone());
        let queued=call(&mut input,&mut output,3,"salva_analisi",body);
        assert_eq!(queued["status"],"pending"); assert_eq!(count(&db),0);
        assert!(has_automatic_pending(&db.directory).unwrap());
        process_automatic(&db).unwrap();
        let state=call(&mut input,&mut output,4,"stato_analisi",json!({"analysisId":id}));
        assert_eq!(state["status"],"applied"); assert_eq!(state["result"]["approval"],"automatic"); assert_eq!(count(&db),1);
        let saved:String=db.conn.lock().unwrap().query_row("SELECT result_json FROM artwork_ai_runs WHERE id=?1",[id],|r|r.get(0)).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&saved).unwrap()["workflow"]["confrontoPrecedenti"],true);
        drop(input); assert!(child.wait().unwrap().success());
    }
}
