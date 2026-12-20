use hmac::{Hmac, Mac};
use serde_json::Value;
use sha2::Sha256;
use url::Url;
use worker::*;

fn target(url: &Url) -> Option<String> {
    let mut params = url.query_pairs();
    let (key, value) = params.next()?;
    if key != "target" || params.next().is_some() {
        return None;
    }
    let path = value
        .strip_prefix("https://discord.com/api/webhooks/")?
        .trim_end_matches('/');
    let path = path.strip_suffix("/github").unwrap_or(path);
    let (id, token) = path.split_once('/')?;
    if id.parse::<u64>().ok()? == 0
        || !id.bytes().all(|b| b.is_ascii_digit())
        || token.is_empty()
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return None;
    }
    Some(format!(
        "https://discord.com/api/webhooks/{id}/{token}/github"
    ))
}

fn verified(secret: &[u8], body: &[u8], signature: &str) -> bool {
    let Some(digest) = signature.strip_prefix("sha256=") else {
        return false;
    };
    let mut bytes = [0; 32];
    if hex::decode_to_slice(digest, &mut bytes).is_err() {
        return false;
    }
    let Ok(mut mac) = Hmac::<Sha256>::new_from_slice(secret) else {
        return false;
    };
    mac.update(body);
    mac.verify_slice(&bytes).is_ok()
}

fn forward(event: &str, data: &Value) -> bool {
    let renovate = data["sender"]["login"] == "renovate[bot]";
    let branch = data["ref"]
        .as_str()
        .and_then(|r| r.strip_prefix("refs/heads/"));
    match event {
        "ping" => false,
        "check_run" | "check_suite" => {
            data["action"] == "completed"
                && !matches!(
                    data[event]["conclusion"].as_str(),
                    Some("success" | "neutral" | "cancelled" | "skipped")
                )
        }
        "push" if renovate && branch.is_some() => {
            !branch.is_some_and(|name| name.starts_with("renovate/"))
                && !["forced", "created", "deleted"]
                    .iter()
                    .any(|key| data[*key] == true)
        }
        "create" | "delete" if renovate => data["ref_type"] != "branch",
        _ => true,
    }
}

#[event(fetch)]
pub async fn main(mut req: Request, env: Env, _: Context) -> Result<Response> {
    if req.path() != "/github" {
        return Response::error("Not found", 404);
    }
    if req.method() != Method::Post {
        return Response::error("POST required", 405);
    }
    let Some(destination) = target(&req.url()?) else {
        return Response::error("Invalid target", 400);
    };
    let Ok(secret) = env.secret("GITHUB_WEBHOOK_SECRET") else {
        return Response::error("Missing secret", 503);
    };
    let secret = secret.to_string();
    if secret.is_empty() {
        return Response::error("Missing secret", 503);
    }
    let signature = req
        .headers()
        .get("X-Hub-Signature-256")?
        .unwrap_or_default();
    let body = req.bytes().await?;
    if !verified(secret.as_bytes(), &body, &signature) {
        return Response::error("Invalid signature", 401);
    }
    let Some(event) = req.headers().get("X-GitHub-Event")? else {
        return Response::error("Missing event", 400);
    };
    let Ok(data @ Value::Object(_)) = serde_json::from_slice(&body) else {
        return Response::error("Expected JSON object", 400);
    };
    if !forward(&event, &data) {
        return Ok(Response::empty()?.with_status(204));
    }

    let headers = Headers::new();
    headers.set("Content-Type", "application/json")?;
    headers.set("X-GitHub-Event", &event)?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_headers(headers)
        .with_redirect(RequestRedirect::Manual)
        .with_body(Some(js_sys::Uint8Array::from(body.as_slice()).into()));
    let request = Request::new_with_init(&destination, &init)?;
    match Fetch::Request(request).send().await {
        Ok(response) if (200..300).contains(&response.status_code()) => {
            Ok(Response::empty()?.with_status(204))
        }
        _ => Response::error("Discord delivery failed", 502),
    }
}
