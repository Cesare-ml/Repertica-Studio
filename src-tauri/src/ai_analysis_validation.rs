//! Local validation before automatically saving a new native curatorial analysis.
//! The service produces the Gestionale Opere `analisi_curatoriale_chatgpt_v1` format.
use serde_json::Value;
use std::collections::HashSet;
use uuid::Uuid;

fn fields(value:&Value,required:&[&str],optional:&[&str])->bool {
    value.as_object().is_some_and(|object|required.iter().all(|key|object.contains_key(*key))
        && object.keys().all(|key|required.contains(&key.as_str())||optional.contains(&key.as_str())))
}
fn strings(value:&Value)->bool {value.as_array().is_some_and(|items|items.iter().all(Value::is_string))}
fn nullable_string(value:&Value)->bool {value.is_null()||value.is_string()}
fn nullable_number(value:&Value)->bool {value.is_null()||value.is_number()}
fn confidence(value:&Value)->bool {value.as_f64().is_some_and(|v|(0.0..=1.0).contains(&v))}
fn hash(value:&Value)->bool {value.as_str().is_some_and(|v|v.len()==64&&v.bytes().all(|c|c.is_ascii_hexdigit()))}
fn text(value:&Value)->bool {value.as_str().is_some_and(|v|!v.is_empty())}

fn image(value:&Value)->bool {
    fields(value,&["image_ref","tipo","pagina_dossier","hash_sha256"],&[])
        && text(&value["image_ref"]) && text(&value["tipo"])
        && value["pagina_dossier"].as_u64().is_some_and(|v|v>=1) && hash(&value["hash_sha256"])
}
fn artist_interpretation(value:&Value)->bool {
    if value.is_null(){return true;}
    fields(value,&[],&["titolo","significato_personale","intenzione_opera","contesto_personale","contesto_serie","simboli_spiegati","temi_dichiarati"])
        && ["titolo","significato_personale","intenzione_opera","contesto_personale","contesto_serie"]
            .iter().all(|key|value.get(key).is_none_or(nullable_string))
}
fn snapshot(value:&Value,artwork_id:u64)->bool {
    fields(value,&["id_opera","codice_archivio","titolo","anno","tecnica_dichiarata","supporto","larghezza_cm","altezza_cm",
        "profondita_cm","orientamento","rapporto_lati","descrizione_esistente","immagini","input_hash"],&["interpretazione_artista"])
        && value["id_opera"].as_u64()==Some(artwork_id)
        && ["codice_archivio","titolo","tecnica_dichiarata","supporto","descrizione_esistente"].iter().all(|key|nullable_string(&value[key]))
        && ["anno","larghezza_cm","altezza_cm","profondita_cm","rapporto_lati"].iter().all(|key|nullable_number(&value[key]))
        && (value["orientamento"].is_null()||["ORIZZONTALE","VERTICALE","QUADRATO"].contains(&value["orientamento"].as_str().unwrap_or("")))
        && value["immagini"].as_array().is_some_and(|items|!items.is_empty()&&items.iter().all(image))
        && hash(&value["input_hash"]) && value.get("interpretazione_artista").is_none_or(artist_interpretation)
}
fn request(value:&Value)->bool {
    fields(value,&["profilo","modalita_analisi","lingua","includi_interpretazione_artista"],&[])
        && value["profilo"]=="APPROFONDITA" && value["modalita_analisi"]=="INDIPENDENTE" && value["lingua"]=="it"
        && value["includi_interpretazione_artista"].is_boolean()
}
fn run(value:&Value)->bool {
    fields(value,&["provider","prompt_version","modello_dichiarato","data_completamento"],&[])
        && value["provider"]=="OPENAI_CHATGPT" && value["prompt_version"]=="curatorial_batch_v1"
        && nullable_string(&value["modello_dichiarato"])
        && (value["data_completamento"].is_null()||value["data_completamento"].as_str()
            .is_some_and(|date|chrono::DateTime::parse_from_rfc3339(date).is_ok()))
}
fn claim(value:&Value)->bool {
    fields(value,&["id","livello_epistemico","affermazione","fonti","evidenze","evidenze_contrarie","letture_alternative","confidenza","richiede_revisione_umana"],&[])
        && text(&value["id"]) && value["affermazione"].is_string()
        && ["DATO_DATABASE","OSSERVAZIONE_CERTA","OSSERVAZIONE_PROBABILE","DEDUZIONE_TECNICA","INTERPRETAZIONE","VALUTAZIONE_CURATORIALE","SPECULAZIONE"]
            .contains(&value["livello_epistemico"].as_str().unwrap_or(""))
        && ["fonti","evidenze","evidenze_contrarie","letture_alternative"].iter().all(|key|strings(&value[key]))
        && confidence(&value["confidenza"]) && value["richiede_revisione_umana"].is_boolean()
}
fn review(value:&Value)->bool {
    fields(value,&[],&["sintesi","coerenza_complessiva","contraddizioni","lacune","letture_alternative","priorita_revisione_umana","confidenza_generale"])
        && ["sintesi","coerenza_complessiva"].iter().all(|key|value.get(key).is_none_or(nullable_string))
        && ["contraddizioni","lacune","letture_alternative","priorita_revisione_umana"].iter().all(|key|value.get(key).is_none_or(strings))
        && value.get("confidenza_generale").is_none_or(|v|v.is_null()||confidence(v))
}

pub(super) fn asset_types(result:&Value,job_id:&str,artwork_id:u64,wanted:Option<&Vec<Value>>)->Option<Vec<String>> {
    let record=result.get("record")?;
    if !fields(record,&["record_type","schema_version","batch_id","record_id","source_snapshot","analysis_request","analysis_run","assets","revisione_trasversale"],&[])
        || record["record_type"]!="analisi_curatoriale_opera" || record["schema_version"]!="analisi_curatoriale_chatgpt_v1"
        || record["batch_id"].as_str()!=Some(job_id) || Uuid::parse_str(job_id).is_err()
        || !record["record_id"].as_str().is_some_and(|s|s.chars().count()>=3)
        || !snapshot(&record["source_snapshot"],artwork_id) || !request(&record["analysis_request"])
        || !run(&record["analysis_run"]) || !review(&record["revisione_trasversale"]) {return None;}
    let assets=record["assets"].as_array().filter(|v|!v.is_empty()&&v.len()<=13)?;
    let allowed=["ANALISI_VISIVA","ANALISI_COMPOSITIVA","ANALISI_CROMATICA","ANALISI_TECNICA","ANALISI_EMOTIVA","ANALISI_SIMBOLICA",
        "ANALISI_CONCETTUALE","RIFERIMENTI_ARTISTICI","PRESENZA_FISICA","VALUTAZIONE_CURATORIALE","INDICIZZAZIONE_RICERCA","KNOWLEDGE_DNA_BOZZA","REVISIONE_CRITICA"];
    let mut seen=HashSet::new();let mut result=Vec::new();
    for asset in assets {
        let kind=asset["asset_type"].as_str()?;
        if !allowed.contains(&kind)||!seen.insert(kind)||wanted.is_some_and(|items|!items.iter().any(|v|v.as_str()==Some(kind)))
            || !fields(asset,&["asset_type","asset_schema_version","stato","sintesi","data","affermazioni","confidenza","limiti"],&[])
            || asset["asset_schema_version"]!="1.0"
            || !["COMPLETO","PARZIALE","NON_APPLICABILE","NON_DETERMINABILE"].contains(&asset["stato"].as_str().unwrap_or(""))
            || !nullable_string(&asset["sintesi"]) || !strings(&asset["limiti"])
            || !(asset["data"].is_null()||asset["data"].as_object().is_some_and(|data|
                data.iter().all(|(key,value)|!key.is_empty()&&(value.is_string()||strings(value)))))
            || !fields(&asset["confidenza"],&["generale","note"],&[]) || !confidence(&asset["confidenza"]["generale"]) || !strings(&asset["confidenza"]["note"]) {return None;}
        let claims=asset["affermazioni"].as_array()?;let mut ids=HashSet::new();
        if claims.iter().any(|item|!claim(item)||!ids.insert(item["id"].as_str().unwrap_or(""))){return None;}
        result.push(kind.to_string());
    }
    Some(result)
}
