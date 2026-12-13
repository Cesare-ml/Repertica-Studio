//! A sender-constrained refresh credential: its Ed25519 private key and token remain in the OS vault.
use base64::{engine::general_purpose::URL_SAFE_NO_PAD,Engine as _};
use ring::{rand::SystemRandom,signature::{Ed25519KeyPair,KeyPair}};
use serde::{Deserialize,Serialize};
use sha2::{Digest,Sha256};
use std::time::{SystemTime,UNIX_EPOCH};

const SERVICE:&str="repertica-studio-auctions-session-v1";

#[derive(Serialize,Deserialize)]
struct Stored { version:u8, private_key:String, refresh_token:String }
pub(crate) struct DeviceKey { private_key:Vec<u8> }
pub(crate) struct Credential { pub(crate) key:DeviceKey, pub(crate) refresh_token:String }

impl DeviceKey {
    pub(crate) fn generate()->Result<Self,String> {
        let bytes=Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).map_err(|_|"oauth_unavailable".to_string())?;
        Ok(Self { private_key:bytes.as_ref().to_vec() })
    }
    pub(crate) fn proof(&self,endpoint:&str)->Result<String,String> {
        let key=Ed25519KeyPair::from_pkcs8(&self.private_key).map_err(|_|"oauth_secure_storage_unavailable".to_string())?;
        let now=SystemTime::now().duration_since(UNIX_EPOCH).map_err(|_|"oauth_unavailable".to_string())?.as_secs();
        let mut nonce=[0u8;24];ring::rand::SecureRandom::fill(&SystemRandom::new(),&mut nonce).map_err(|_|"oauth_unavailable".to_string())?;
        let header=serde_json::json!({"typ":"dpop+jwt","alg":"EdDSA","jwk":{"kty":"OKP","crv":"Ed25519","x":URL_SAFE_NO_PAD.encode(key.public_key().as_ref())}});
        let body=serde_json::json!({"htm":"POST","htu":endpoint,"iat":now,"jti":URL_SAFE_NO_PAD.encode(nonce)});
        let unsigned=format!("{}.{}",URL_SAFE_NO_PAD.encode(serde_json::to_vec(&header).map_err(crate::util::friendly)?),
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&body).map_err(crate::util::friendly)?));
        Ok(format!("{unsigned}.{}",URL_SAFE_NO_PAD.encode(key.sign(unsigned.as_bytes()).as_ref())))
    }
}
/// Each further artist account keeps its own sign-in; the first one keeps the label it always had.
static ACCOUNT:std::sync::OnceLock<String>=std::sync::OnceLock::new();
pub(crate) fn bind_account(id:&str) { let _=ACCOUNT.set(id.to_owned()); }
fn label(origin:&str,account:Option<&str>)->String {
    let mut digest=Sha256::new();
    digest.update(origin.as_bytes());
    if let Some(id)=account { digest.update(b"\0account:"); digest.update(id.as_bytes()); }
    format!("{:x}",digest.finalize())
}
fn vault(origin:&str)->Result<keyring::Entry,String> {
    vault_for(origin,ACCOUNT.get().map(String::as_str))
}
fn vault_for(origin:&str,account:Option<&str>)->Result<keyring::Entry,String> {
    // Separate debug servers from the real account; no URL or credential is exposed in the label.
    keyring::Entry::new(SERVICE,&label(origin,account)).map_err(|_|"oauth_secure_storage_unavailable".into())
}
pub(crate) fn save(origin:&str,key:&DeviceKey,refresh_token:&str)->Result<(),String> {
    if !crate::auction_online::jwt_shaped(refresh_token) { return Err("oauth_exchange_failed".into()); }
    let raw=serde_json::to_string(&Stored {version:1,private_key:URL_SAFE_NO_PAD.encode(&key.private_key),refresh_token:refresh_token.into()}).map_err(crate::util::friendly)?;
    vault(origin)?.set_password(&raw).map_err(|_|"oauth_secure_storage_unavailable".into())
}
pub(crate) fn load(origin:&str)->Result<Option<Credential>,String> {
    load_from(&vault(origin)?)
}
/// The stored sign-in of any artist on this computer, to tell whose online account is whose.
pub(crate) fn load_for(origin:&str,account:Option<&str>)->Result<Option<Credential>,String> {
    load_from(&vault_for(origin,account)?)
}
fn load_from(entry:&keyring::Entry)->Result<Option<Credential>,String> {
    let raw=match entry.get_password(){Ok(v)=>v,Err(keyring::Error::NoEntry)=>return Ok(None),Err(_)=>return Err("oauth_secure_storage_unavailable".into())};
    if raw.len()>16_384{return Err("oauth_secure_storage_unavailable".into());}
    let value:Stored=serde_json::from_str(&raw).map_err(|_|"oauth_secure_storage_unavailable".to_string())?;
    let private_key=URL_SAFE_NO_PAD.decode(&value.private_key).map_err(|_|"oauth_secure_storage_unavailable".to_string())?;
    if value.version!=1 || !crate::auction_online::jwt_shaped(&value.refresh_token) || Ed25519KeyPair::from_pkcs8(&private_key).is_err() {
        return Err("oauth_secure_storage_unavailable".into());
    }
    Ok(Some(Credential{key:DeviceKey{private_key},refresh_token:value.refresh_token}))
}
pub(crate) fn clear(origin:&str)->Result<(),String> {
    match vault(origin)?.delete_credential(){Ok(())|Err(keyring::Error::NoEntry)=>Ok(()),Err(_)=>Err("oauth_secure_storage_unavailable".into())}
}

#[cfg(test)] mod tests {
    use super::*;
    #[test] fn the_first_account_keeps_its_stored_sign_in_and_others_get_their_own() {
        let origin="https://studio.example.test";
        assert_eq!(label(origin,None),format!("{:x}",Sha256::digest(origin.as_bytes())));
        assert_ne!(label(origin,Some("a")),label(origin,None));
        assert_ne!(label(origin,Some("a")),label(origin,Some("b")));
    }
    #[test] fn proof_contains_only_public_key_and_binds_endpoint_and_verb() {
        let key=DeviceKey::generate().unwrap();let proof=key.proof("https://studio.example.test/api/identity/token").unwrap();
        let pieces:Vec<&str>=proof.split('.').collect();assert_eq!(pieces.len(),3);
        let h:serde_json::Value=serde_json::from_slice(&URL_SAFE_NO_PAD.decode(pieces[0]).unwrap()).unwrap();
        let p:serde_json::Value=serde_json::from_slice(&URL_SAFE_NO_PAD.decode(pieces[1]).unwrap()).unwrap();
        assert_eq!(h["jwk"]["crv"],"Ed25519");assert!(h["jwk"].get("d").is_none());
        assert_eq!(p["htm"],"POST");assert_eq!(p["htu"],"https://studio.example.test/api/identity/token");
        assert_ne!(proof,key.proof("https://studio.example.test/api/identity/token").unwrap());
    }
    #[test]
    #[ignore = "explicit OS credential vault check"]
    fn isolated_system_vault_roundtrip() {
        let origin=format!("http://127.0.0.1:49152/{}",uuid::Uuid::new_v4());
        let key=DeviceKey::generate().unwrap();
        save(&origin,&key,"ref.resh.jwt").unwrap();
        let saved=load(&origin).unwrap().unwrap();assert_eq!(saved.refresh_token,"ref.resh.jwt");
        assert!(saved.key.proof("http://127.0.0.1:49152/api/identity/token").is_ok());
        clear(&origin).unwrap();assert!(load(&origin).unwrap().is_none());
    }
    #[test]
    #[ignore = "explicit isolated OS vault and child-process check"]
    fn vault_survives_process_restart() {
        if let Ok(origin)=std::env::var("REPERTICA_SYNTHETIC_VAULT_ORIGIN") {
            let saved=load(&origin).unwrap().unwrap();assert_eq!(saved.refresh_token,"ref.resh.jwt");
            assert!(saved.key.proof("http://127.0.0.1:49152/api/identity/token").is_ok());clear(&origin).unwrap();return;
        }
        let origin=format!("http://127.0.0.1:49152/{}",uuid::Uuid::new_v4());
        let key=DeviceKey::generate().unwrap();save(&origin,&key,"ref.resh.jwt").unwrap();
        let result=std::process::Command::new(std::env::current_exe().unwrap())
            .args(["auction_device_session::tests::vault_survives_process_restart","--ignored","--exact"])
            .env("REPERTICA_SYNTHETIC_VAULT_ORIGIN",&origin).status().unwrap();
        let removed=load(&origin).unwrap().is_none();if !removed{clear(&origin).unwrap();}
        assert!(result.success());assert!(removed);
    }
    #[test]
    #[ignore = "explicit cross-language proof verification"]
    fn proof_is_accepted_by_identity_provider() {
        let path=std::env::var("REPERTICA_DPOP_VERIFIER_PATH").unwrap();
        let key=DeviceKey::generate().unwrap();let endpoint="https://studio.example.test/api/identity/token";
        let proof=key.proof(endpoint).unwrap();
        let result=std::process::Command::new("node").args(["-e",
          "const {verifyDpop}=require(process.env.REPERTICA_TEST_VERIFIER);if(!verifyDpop(process.env.REPERTICA_TEST_PROOF,'https://studio.example.test/api/identity/token'))process.exit(1)"])
          .env("REPERTICA_TEST_VERIFIER",path).env("REPERTICA_TEST_PROOF",proof).status().unwrap();
        assert!(result.success());
    }
}
