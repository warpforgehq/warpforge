use std::collections::HashSet;
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use ring::signature::{RsaPublicKeyComponents, RSA_PKCS1_2048_8192_SHA256};
use serde::Deserialize;
use tokio::sync::Mutex;

use super::config::Config;

#[derive(Deserialize)]
struct Header {
    alg: String,
    kid: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Audience {
    One(String),
    Many(Vec<String>),
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    sub: String,
    aud: Audience,
    exp: i64,
    nbf: Option<i64>,
    #[serde(default)]
    scope: String,
    azp: String,
}

#[derive(Deserialize)]
struct KeySet {
    keys: Vec<Key>,
}

#[derive(Deserialize)]
struct Key {
    kid: String,
    kty: String,
    alg: Option<String>,
    #[serde(rename = "use")]
    purpose: Option<String>,
    n: Option<String>,
    e: Option<String>,
}

pub struct Auth {
    client: reqwest::Client,
    keys: Mutex<Option<(Instant, KeySet)>>,
}

impl Auth {
    pub fn new() -> anyhow::Result<Self> {
        Ok(Self {
            client: reqwest::Client::builder()
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(8))
                .build()?,
            keys: Mutex::new(None),
        })
    }

    pub async fn verify(&self, config: &Config, bearer: &str) -> Option<HashSet<String>> {
        let (header, claims, signing_input, signature) = parse(bearer)?;
        let mut cached = self.keys.lock().await;
        let refresh = cached.as_ref().is_none_or(|(at, set)| {
            at.elapsed() >= Duration::from_secs(300)
                || (at.elapsed() >= Duration::from_secs(30)
                    && !set.keys.iter().any(|key| key.kid == header.kid))
        });
        if refresh {
            let mut response = self
                .client
                .get(config.jwks.clone())
                .send()
                .await
                .ok()?
                .error_for_status()
                .ok()?;
            let mut data = Vec::new();
            while let Some(chunk) = response.chunk().await.ok()? {
                if data.len() + chunk.len() > 128 * 1024 {
                    return None;
                }
                data.extend_from_slice(&chunk);
            }
            *cached = Some((Instant::now(), serde_json::from_slice(&data).ok()?));
        }
        let (_, set) = cached.as_ref()?;
        let key = set.keys.iter().find(|key| {
            key.kid == header.kid
                && key.kty == "RSA"
                && key.alg.as_deref().is_none_or(|alg| alg == "RS256")
                && key
                    .purpose
                    .as_deref()
                    .is_none_or(|purpose| purpose == "sig")
        })?;
        let modulus = URL_SAFE_NO_PAD.decode(key.n.as_ref()?).ok()?;
        let exponent = URL_SAFE_NO_PAD.decode(key.e.as_ref()?).ok()?;
        RsaPublicKeyComponents {
            n: &modulus,
            e: &exponent,
        }
        .verify(
            &RSA_PKCS1_2048_8192_SHA256,
            signing_input.as_bytes(),
            &signature,
        )
        .ok()?;
        authorize(config, claims, chrono::Utc::now().timestamp())
    }
}

fn parse(token: &str) -> Option<(Header, Claims, &str, Vec<u8>)> {
    if token.len() > 8192 {
        return None;
    }
    let (input, sig) = token.rsplit_once('.')?;
    let (header, claims) = input.split_once('.')?;
    let header: Header = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(header).ok()?).ok()?;
    if header.alg != "RS256" || header.kid.is_empty() || header.kid.len() > 128 {
        return None;
    }
    let claims = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(claims).ok()?).ok()?;
    Some((header, claims, input, URL_SAFE_NO_PAD.decode(sig).ok()?))
}

fn authorize(config: &Config, claims: Claims, now: i64) -> Option<HashSet<String>> {
    let audience = config
        .audience
        .as_deref()
        .unwrap_or(config.resource.as_str());
    let matches_audience = match claims.aud {
        Audience::One(value) => value == audience,
        Audience::Many(values) => values.iter().any(|value| value == audience),
    };
    if claims.iss != config.issuer.as_str()
        || claims.sub != config.owner_subject
        || claims.azp != config.oauth_client_id
        || !matches_audience
        || claims.exp <= now
        || claims.nbf.is_some_and(|date| date > now)
    {
        return None;
    }
    Some(
        claims
            .scope
            .split_ascii_whitespace()
            .map(str::to_string)
            .collect(),
    )
}

#[cfg(test)]
impl Auth {
    pub(super) fn with_test_keys() -> Self {
        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/external-mcp-test-key.json"
        ))
        .unwrap();
        let mut auth = Self::new().unwrap();
        *auth.keys.get_mut() = Some((
            Instant::now(),
            serde_json::from_value(fixture["jwks"].clone()).unwrap(),
        ));
        auth
    }

    pub(super) fn test_token(claims: serde_json::Value) -> String {
        use ring::{
            rand::SystemRandom,
            signature::{RsaKeyPair, RSA_PKCS1_SHA256},
        };

        let fixture: serde_json::Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/external-mcp-test-key.json"
        ))
        .unwrap();
        let key = RsaKeyPair::from_pkcs8(
            &URL_SAFE_NO_PAD
                .decode(fixture["private_der"].as_str().unwrap())
                .unwrap(),
        )
        .unwrap();
        let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"RS256","kid":"local-fixture"}"#);
        let claims = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&claims).unwrap());
        let signed = format!("{header}.{claims}");
        let mut signature = vec![0; key.public().modulus_len()];
        key.sign(
            &RSA_PKCS1_SHA256,
            &SystemRandom::new(),
            signed.as_bytes(),
            &mut signature,
        )
        .unwrap();
        format!("{signed}.{}", URL_SAFE_NO_PAD.encode(signature))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn checks_owner_expiration_and_resource_audience() {
        let config = serde_json::from_value(json!({
            "port": 8789, "resource": "https://wf.example/mcp",
            "issuer": "https://tenant.example/", "jwks": "https://tenant.example/jwks",
            "owner_subject": "auth0|owner", "oauth_client_id": "pilot", "repository": "test/repo",
            "project": "test", "project_path": "/tmp/repo", "base": "main"
        }))
        .unwrap();
        let claims = json!({
            "iss": "https://tenant.example/", "sub": "auth0|owner", "azp": "pilot",
            "aud": ["https://wf.example/mcp", "https://tenant.example/userinfo"],
            "exp": 10, "scope": "warpforge:read warpforge:run"
        });
        let check = |value| authorize(&config, serde_json::from_value(value).unwrap(), 9);
        assert!(check(claims.clone()).unwrap().contains("warpforge:run"));
        for (field, invalid) in [
            ("iss", json!("https://other.example/")),
            ("sub", json!("auth0|other")),
            ("azp", json!("different-client")),
            ("aud", json!("https://other.example/mcp")),
            ("exp", json!(9)),
            ("nbf", json!(10)),
        ] {
            let mut modified = claims.clone();
            modified[field] = invalid;
            assert!(check(modified).is_none(), "{field}");
        }
        assert!(parse("e30.e30.e30").is_none());
    }
}
